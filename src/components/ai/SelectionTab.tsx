import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { appendMessage, getPageTexts, listSelectionMessages } from '../../db/documentRepo';
import { generateId } from '../../lib/id';
import type { MessageRecord, StreamUsageStats } from '../../types/database';
import { isApiConfigComplete, loadApiConfig } from '../../lib/api/config';
import {
  classifyApiError,
  formatStreamStats,
  isVisionUnsupportedError,
  streamChatCompletion,
} from '../../lib/api/client';
import { buildSelectionMessages } from '../../lib/ai/prompt';
import { extractSinglePageText } from '../../lib/pdf/extract';
import { formatDateTime } from '../../lib/format';
import { stripThinkingContent } from '../../lib/markdown';
import { createStreamThrottler } from '../../lib/streamThrottle';
import { useSmartAutoScroll } from '../../hooks/useSmartAutoScroll';
import Markdown from './Markdown';
import {
  IconCheck,
  IconCopy,
  IconCropRect,
  IconSend,
  IconSliders,
  IconStop,
  IconX,
} from '../common/Icons';

export interface PendingSelection {
  image: string;
  thumb: string;
  page: number;
}

const SELECTION_QUICK_PROMPTS = ['解释这部分', '逐步推导公式', '提炼核心要点'] as const;
const PAGE_QUICK_PROMPTS = ['总结本页核心内容', '解释本页公式', '提炼考点与难点'] as const;

interface SelectionTabProps {
  docId: string;
  pdf: PDFDocumentProxy | null;
  currentPage: number;
  apiConfigured: boolean;
  selection: PendingSelection | null;
  onClearSelection: () => void;
  onOpenSettings: () => void;
  onJumpToPage: (page: number) => void;
}

export default function SelectionTab({
  docId,
  pdf,
  currentPage,
  apiConfigured,
  selection,
  onClearSelection,
  onOpenSettings,
  onJumpToPage,
}: SelectionTabProps) {
  const messages = useLiveQuery(() => listSelectionMessages(docId), [docId]);

  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [liveStats, setLiveStats] = useState<StreamUsageStats | null>(null);
  const [sending, setSending] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [localHint, setLocalHint] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const latestSelectionRef = useRef<PendingSelection | null>(selection);
  latestSelectionRef.current = selection;
  const { containerRef, handleScroll, scrollIfPinned, pinToBottom } = useSmartAutoScroll();

  useEffect(() => {
    scrollIfPinned();
  }, [messages?.length, streaming, streamingReasoning, scrollIfPinned]);

  useEffect(() => {
    setInput('');
    setLocalHint('');
    setStreaming('');
    setStreamingReasoning('');
    setLiveStats(null);
    setThinking(false);
    setSending(false);
    sendingRef.current = false;
    pinToBottom();
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      sendingRef.current = false;
    };
  }, [docId, pinToBottom]);

  const send = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || sendingRef.current) return;
    const config = loadApiConfig();
    if (!isApiConfigComplete(config)) {
      setInput(trimmed);
      setLocalHint('请先配置模型 API 后再提问');
      onOpenSettings();
      return;
    }

    // 同步加锁并快照本次选区与历史消息:支持带图圈选提问与免圈选直接打字提问
    sendingRef.current = true;
    const submittedSelection = selection;
    const targetPage = submittedSelection?.page ?? currentPage;
    const hasImage = Boolean(submittedSelection?.image);
    const priorHistory = messages ?? [];
    setSending(true);
    setLocalHint('');
    setInput('');
    setStreaming('');
    setStreamingReasoning('');
    setLiveStats(null);
    // 发送新消息时恢复底部自动跟随
    pinToBottom();

    const sessionId = generateId();
    const controller = new AbortController();
    abortRef.current = controller;
    let finalStats: StreamUsageStats | null = null;

    try {
      await appendMessage({
        docId,
        sessionId,
        kind: 'selection',
        page: targetPage,
        role: 'user',
        content: trimmed,
        ...(submittedSelection?.thumb ? { imageThumb: submittedSelection.thumb } : {}),
      });

      const texts = await getPageTexts(docId);
      let pageText = texts.find((t) => t.page === targetPage)?.text ?? '';
      if (!pageText && pdf) {
        pageText = await extractSinglePageText(pdf, targetPage);
      }
      const isCurrent = () => abortRef.current === controller && !controller.signal.aborted;
      const throttler = createStreamThrottler((patch) => {
        if (!isCurrent()) return;
        if (patch.thinking !== undefined) setThinking(patch.thinking);
        if (patch.content !== undefined) setStreaming(patch.content);
        if (patch.reasoning !== undefined) setStreamingReasoning(patch.reasoning);
      }, 60);

      let full: string;
      try {
        full = await streamChatCompletion({
          config,
          messages: buildSelectionMessages(
            targetPage,
            pageText,
            submittedSelection?.image ?? null,
            trimmed,
            priorHistory,
          ),
          signal: controller.signal,
          onDelta: (_delta, fullSoFar) => {
            if (!isCurrent()) return;
            throttler.pushContent(fullSoFar);
          },
          onReasoningDelta: (_delta, fullReasoningSoFar) => {
            if (!isCurrent()) return;
            throttler.pushReasoning(fullReasoningSoFar);
          },
          onStats: (s) => {
            if (!isCurrent()) return;
            finalStats = s;
            setLiveStats(s);
          },
        });
        throttler.flush();
      } finally {
        throttler.cancel();
      }
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await appendMessage({
        docId,
        sessionId,
        kind: 'selection',
        page: targetPage,
        role: 'assistant',
        content: full,
        ...(finalStats ? { stats: finalStats } : {}),
      });
    } catch (e) {
      const isAbort = controller.signal.aborted || (e instanceof Error && e.name === 'AbortError');
      const errorText = classifyApiError(e, { hasImage });
      if (!isAbort && hasImage && isVisionUnsupportedError(e) && abortRef.current === controller) {
        setLocalHint('当前所选模型可能不支持识图，请在 API 设置中切换多模态模型');
      }
      const note = isAbort ? '已停止本次回答。' : `回答中断：${errorText}`;
      await appendMessage({
        docId,
        sessionId,
        kind: 'selection',
        page: targetPage,
        role: 'assistant',
        content: note,
      }).catch(() => undefined);
    } finally {
      // 归属校验:防止切文档后旧请求的 finally 清空新请求的锁与 AbortController
      if (abortRef.current === controller) {
        sendingRef.current = false;
        setSending(false);
        setStreaming('');
        setStreamingReasoning('');
        setLiveStats(null);
        setThinking(false);
        abortRef.current = null;
        if (submittedSelection && latestSelectionRef.current === submittedSelection) {
          onClearSelection();
        }
      }
    }
  };

  const stop = () => abortRef.current?.abort();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 对话历史流 */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {messages === undefined ? (
          <div className="space-y-3 py-6">
            <div className="ml-auto h-12 w-2/3 rounded-2xl sm-shimmer" />
            <div className="h-24 w-full rounded-2xl sm-shimmer" />
          </div>
        ) : messages.length === 0 && !sending ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-4 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-600 dark:bg-white/[0.05] dark:text-slate-300">
              <IconCropRect size={20} />
            </span>
            <h3 className="mt-3.5 text-sm font-medium text-slate-800 dark:text-slate-100">
              圈选或直接打字提问
            </h3>
            <p className="mt-1.5 max-w-[240px] text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              可直接在下方输入问题围绕第 {currentPage} 页提问，或从底部切换「框选 / 套索」截取任意公式与图表精准提问。
            </p>
            {!apiConfigured && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="mt-4 flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200"
              >
                <IconSliders size={14} />
                <span>配置视觉模型</span>
              </button>
            )}
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble key={msg.id} msg={msg} onJumpToPage={onJumpToPage} />
          ))
        )}

        {/* 实时流式回答卡片 */}
        {sending && (
          <div className="mt-2">
            {streaming || streamingReasoning ? (
              <div className="rounded-2xl border border-slate-200/75 bg-slate-50/60 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
                <Markdown reasoning={streamingReasoning} isThinking={thinking}>
                  {streaming}
                </Markdown>
              </div>
            ) : (
              <div className="flex items-center gap-2 py-2 text-xs text-slate-400 dark:text-slate-500">
                <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
                <span>{thinking ? '推理模型深度思考中…' : '正在识别选区内容…'}</span>
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={stop}
                className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-200 dark:bg-white/10 dark:text-slate-300 dark:hover:bg-white/15"
              >
                <IconStop size={11} />
                <span>停止生成</span>
              </button>
              {liveStats && (
                <span className="rounded-full bg-slate-100/90 px-2.5 py-0.5 text-[11px] tabular-nums text-slate-500 dark:bg-white/[0.06] dark:text-slate-400">
                  {formatStreamStats(liveStats)}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 底部输入工作台:选区附件卡片紧贴输入框上方,无论历史多长都清晰可见 */}
      <div className="shrink-0 border-t border-slate-100 bg-slate-50/50 px-3.5 pb-3.5 pt-2.5 dark:border-white/[0.06] dark:bg-white/[0.015]">
        {localHint && (
          <p className="mb-2 text-xs text-amber-600 dark:text-amber-400">{localHint}</p>
        )}

        {/* 待提问选区缩略图附件卡 */}
        {selection && (
          <div className="sm-float-enter mb-2.5 flex items-center gap-3 rounded-2xl border border-slate-200/85 bg-white p-2 pr-2.5 shadow-2xs dark:border-white/10 dark:bg-[#181c26]">
            <img
              src={selection.thumb}
              alt="当前圈选截图"
              className="h-12 w-16 shrink-0 rounded-lg border border-slate-200/70 bg-white object-contain dark:border-white/10"
              draggable={false}
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-slate-800 dark:text-slate-100">
                第 {selection.page} 页选区已就绪
              </p>
              <p className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                点击下方快捷标签或直接输入问题
              </p>
            </div>
            <button
              type="button"
              onClick={onClearSelection}
              disabled={sending}
              aria-label="移除选区"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-slate-200"
            >
              <IconX size={14} />
            </button>
          </div>
        )}

        {/* 快捷提问胶囊 */}
        <div className="mb-2 flex flex-wrap gap-1.5">
          {(selection ? SELECTION_QUICK_PROMPTS : PAGE_QUICK_PROMPTS).map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={sending}
              onClick={() => void send(prompt)}
              title={prompt}
              className="rounded-full border border-slate-200/85 bg-white px-3 py-1 text-[11.5px] font-medium text-slate-600 transition-all hover:border-slate-300 hover:text-slate-900 active:scale-[0.97] disabled:opacity-35 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* 一体化输入框 */}
        <div className="flex items-center gap-2 rounded-2xl border border-slate-200/90 bg-white p-1.5 pl-3.5 shadow-2xs transition-colors focus-within:border-slate-400 dark:border-white/10 dark:bg-[#191d28] dark:focus-within:border-white/25">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(input);
            }}
            placeholder={selection ? '针对选区提问…' : `针对第 ${currentPage} 页打字提问，或先框选区域…`}
            disabled={sending}
            className="min-w-0 flex-1 bg-transparent py-1 text-[13px] text-slate-900 placeholder:text-slate-400 outline-none disabled:opacity-50 dark:text-slate-100 dark:placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={() => void send(input)}
            disabled={sending || input.trim().length === 0}
            aria-label="发送问题"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white transition-all hover:bg-slate-800 active:scale-95 disabled:opacity-25 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <IconSend size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

function MessageBubble({
  msg,
  onJumpToPage,
}: {
  msg: MessageRecord;
  onJumpToPage: (page: number) => void;
}) {
  const [copied, setCopied] = useState(false);

  if (msg.role === 'user') {
    return (
      <div className="mb-4 flex flex-col items-end">
        <div className="mb-1 flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
          {msg.page !== undefined && (
            <button
              type="button"
              onClick={() => onJumpToPage(msg.page!)}
              title={`跳转到第 ${msg.page} 页`}
              className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-200 hover:text-slate-900 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/12"
            >
              第 {msg.page} 页 ↗
            </button>
          )}
          <span>{formatDateTime(msg.createdAt)}</span>
        </div>
        {msg.imageThumb && (
          <img
            src={msg.imageThumb}
            alt="选区截图"
            className="mb-1.5 max-h-32 rounded-xl border border-slate-200/80 bg-white object-contain shadow-2xs dark:border-white/10"
            draggable={false}
          />
        )}
        <p className="max-w-[86%] rounded-2xl rounded-br-md bg-slate-900 px-3.5 py-2 text-[13px] leading-relaxed text-white dark:bg-white dark:text-slate-950">
          {msg.content}
        </p>
      </div>
    );
  }

  const copyAnswer = async () => {
    await navigator.clipboard
      .writeText(stripThinkingContent(msg.content))
      .catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const statsText = formatStreamStats(msg.stats);

  return (
    <div className="group mb-5 rounded-2xl border border-slate-200/75 bg-slate-50/45 p-3.5 dark:border-white/[0.06] dark:bg-white/[0.025]">
      <Markdown>{msg.content}</Markdown>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 dark:text-slate-500">
        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
          <span>{formatDateTime(msg.createdAt)}</span>
          {statsText && (
            <>
              <span>·</span>
              <span>{statsText}</span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={() => void copyAnswer()}
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-slate-400 transition-colors hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
        >
          {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
    </div>
  );
}
