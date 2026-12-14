import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { appendMessage, listMultiDocMessages } from '../../db/documentRepo';
import { generateId } from '../../lib/id';
import type { DocumentRecord, MessageRecord } from '../../types/database';
import { isApiConfigComplete, loadApiConfig } from '../../lib/api/config';
import { classifyApiError, streamChatCompletion } from '../../lib/api/client';
import {
  buildMultiDocMessages,
  gatherMultiDocContext,
  type MultiDocContextItem,
} from '../../lib/ai/multiDoc';
import { formatDateTime } from '../../lib/format';
import { stripThinkingContent } from '../../lib/markdown';
import { createStreamThrottler } from '../../lib/streamThrottle';
import { useSmartAutoScroll } from '../../hooks/useSmartAutoScroll';
import Modal from '../common/Modal';
import Markdown from '../ai/Markdown';
import { IconCheck, IconCopy, IconSend, IconSparkles, IconStop, IconX } from '../common/Icons';

const QUICK_TASKS = ['总结核心要点', '对比核心异同', '生成综合复习提纲'] as const;

interface MultiDocTaskDialogProps {
  open: boolean;
  docs: DocumentRecord[];
  onClose: () => void;
}

export default function MultiDocTaskDialog({ open, docs, onClose }: MultiDocTaskDialogProps) {
  const lastDocsRef = useRef<DocumentRecord[]>(docs);
  if (open && docs.length > 0) {
    lastDocsRef.current = docs;
  }
  const activeDocs = open ? docs : lastDocsRef.current;

  const history = useLiveQuery(() => listMultiDocMessages(), []);

  const [instruction, setInstruction] = useState('');
  const [streaming, setStreaming] = useState('');
  const [streamingReasoning, setStreamingReasoning] = useState('');
  const [thinking, setThinking] = useState(false);
  const [running, setRunning] = useState(false);
  const [contextNote, setContextNote] = useState('');
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const { containerRef, handleScroll, scrollIfPinned, pinToBottom } = useSmartAutoScroll();
  const contextNoteRef = useRef('');

  const updateNote = (text: string) => {
    contextNoteRef.current = text;
    setContextNote(text);
  };

  useEffect(() => {
    scrollIfPinned();
  }, [history?.length, streaming, streamingReasoning, scrollIfPinned]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const handleClose = () => {
    abortRef.current?.abort();
    onCloseRef.current();
  };

  const stop = () => abortRef.current?.abort();

  useEffect(() => {
    if (open) return;
    abortRef.current?.abort();
    abortRef.current = null;
    runningRef.current = false;
  }, [open]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      runningRef.current = false;
    };
  }, []);

  const run = async (task: string) => {
    const trimmed = task.trim();
    if (!trimmed || runningRef.current || activeDocs.length === 0) return;
    const config = loadApiConfig();
    if (!isApiConfigComplete(config)) {
      updateNote('请先在顶部「设置 → 模型与接口」中完成配置');
      return;
    }

    runningRef.current = true;
    const sessionId = generateId();
    setInstruction('');
    setRunning(true);
    setStreaming('');
    setStreamingReasoning('');
    setThinking(false);
    pinToBottom();
    updateNote('正在聚合所选文档上下文…');
    const controller = new AbortController();
    abortRef.current = controller;
    let userMsgSaved = false;

    try {
      const items = await gatherMultiDocContext(
        activeDocs.map((d) => d.id),
        { signal: controller.signal },
      );
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

      const names = items
        .map(
          (it) =>
            `《${it.name}》(${it.source === 'analysis' ? '解读缓存' : it.source === 'text' ? '原文节选' : '未读取'})`,
        )
        .join('、');
      await appendMessage({
        docId: '',
        sessionId,
        kind: 'multi',
        role: 'user',
        content: `${trimmed}\n[关联文档：${names}]`,
      });
      userMsgSaved = true;

      const isCurrent = () => abortRef.current === controller && !controller.signal.aborted;
      const throttler = createStreamThrottler((patch) => {
        if (!isCurrent()) return;
        if (patch.thinking !== undefined) setThinking(patch.thinking);
        if (patch.content !== undefined) {
          if (contextNoteRef.current.includes('思考中')) {
            updateNote('正在输出综合分析…');
          }
          setStreaming(patch.content);
        }
        if (patch.reasoning !== undefined) {
          setStreamingReasoning(patch.reasoning);
          updateNote('推理模型深度思考中…');
        }
      }, 60);

      updateNote(`已汇总 ${items.length} 份文档，正在生成回答…`);
      let full: string;
      try {
        full = await streamChatCompletion({
          config,
          messages: buildMultiDocMessages(trimmed, items as MultiDocContextItem[]),
          signal: controller.signal,
          onDelta: (_d, f) => {
            if (!isCurrent()) return;
            throttler.pushContent(f);
          },
          onReasoningDelta: (_d, fullReasoning) => {
            if (!isCurrent()) return;
            throttler.pushReasoning(fullReasoning);
          },
        });
        throttler.flush();
      } finally {
        throttler.cancel();
      }
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await appendMessage({
        docId: '',
        sessionId,
        kind: 'multi',
        role: 'assistant',
        content: full,
      });
    } catch (e) {
      const isAbort = controller.signal.aborted || (e instanceof Error && e.name === 'AbortError');
      if (userMsgSaved || !isAbort) {
        const note = isAbort ? '已手动停止本次任务。' : `任务中断：${classifyApiError(e)}`;
        await appendMessage({
          docId: '',
          sessionId,
          kind: 'multi',
          role: 'assistant',
          content: note,
        }).catch(() => undefined);
      }
    } finally {
      if (abortRef.current === controller) {
        runningRef.current = false;
        setRunning(false);
        setStreaming('');
        setStreamingReasoning('');
        setThinking(false);
        updateNote('');
        abortRef.current = null;
      }
    }
  };

  const copyLast = async () => {
    const lastAssistant = history?.filter((m) => m.role === 'assistant').at(-1);
    if (!lastAssistant) return;
    await navigator.clipboard
      .writeText(stripThinkingContent(lastAssistant.content))
      .catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      ariaLabel="多文档 AI 综合任务"
      panelClassName="flex h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl dark:border-white/10 dark:bg-[#14171f]"
    >
        {/* 头部 */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-white/[0.06]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <IconSparkles size={16} className="text-indigo-500" />
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                跨文档智能研读
              </h2>
            </div>
            <p
              className="mt-0.5 truncate text-xs text-slate-400 dark:text-slate-500"
              title={activeDocs.map((d) => d.name).join('、')}
            >
              已关联 {activeDocs.length} 份文档：
              {activeDocs.map((d) => d.name.replace(/\.(pdf|docx|pptx)$/i, '')).join(' · ')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {running && (
              <button
                type="button"
                onClick={stop}
                className="flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200 dark:bg-white/10 dark:text-slate-200 dark:hover:bg-white/15"
              >
                <IconStop size={12} />
                <span>停止</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void copyLast()}
              disabled={running || !history?.some((m) => m.role === 'assistant')}
              title="复制最新回答"
              className="flex h-8 items-center gap-1 rounded-full border border-slate-200 px-3 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-35 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
            >
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="关闭"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
            >
              <IconX size={16} />
            </button>
          </div>
        </div>

        {/* 对话流 */}
        <div
          ref={containerRef}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto px-6 py-5"
        >
          {history === undefined ? (
            <div className="space-y-3 py-6">
              <div className="h-16 rounded-2xl sm-shimmer" />
              <div className="h-24 rounded-2xl sm-shimmer" />
            </div>
          ) : history.length === 0 && !running ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-500 dark:bg-white/[0.05] dark:text-slate-400">
                <IconSparkles size={20} />
              </span>
              <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-200">
                对比、归纳或串联多份材料
              </p>
              <p className="mt-1 max-w-xs text-xs text-slate-400 dark:text-slate-500">
                优先读取已缓存的全本解读报告以节省 Token，未解读文档自动提取原文。
              </p>
            </div>
          ) : (
            history.map((msg) => <HistoryBubble key={msg.id} msg={msg} />)
          )}

          {contextNote && (
            <div className="my-2 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
              <span>{contextNote}</span>
            </div>
          )}

          {running && (streaming || streamingReasoning) && (
            <div className="mt-2 rounded-2xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-white/[0.07] dark:bg-white/[0.03]">
              <Markdown reasoning={streamingReasoning} isThinking={thinking}>
                {streaming}
              </Markdown>
            </div>
          )}
        </div>

        {/* 底部输入舱 */}
        <div className="shrink-0 border-t border-slate-100 bg-slate-50/50 px-6 pb-5 pt-3 dark:border-white/[0.06] dark:bg-white/[0.015]">
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {QUICK_TASKS.map((task) => (
              <button
                key={task}
                type="button"
                disabled={running}
                onClick={() => void run(task)}
                className="rounded-full border border-slate-200/90 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition-all hover:border-slate-300 hover:text-slate-900 active:scale-[0.97] disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                {task}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 rounded-2xl border border-slate-200/90 bg-white p-1.5 pl-4 shadow-2xs focus-within:border-slate-400 dark:border-white/10 dark:bg-[#1b1f2a] dark:focus-within:border-white/25">
            <input
              type="text"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void run(instruction);
              }}
              placeholder={`向这 ${activeDocs.length} 份文档提问或下达指令…`}
              disabled={running}
              className="min-w-0 flex-1 bg-transparent py-1.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none disabled:opacity-50 dark:text-slate-100 dark:placeholder:text-slate-500"
            />
            <button
              type="button"
              onClick={() => void run(instruction)}
              disabled={running || instruction.trim().length === 0}
              aria-label="发送指令"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white transition-all hover:bg-slate-800 active:scale-95 disabled:opacity-30 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
            >
              <IconSend size={15} />
            </button>
          </div>
        </div>
    </Modal>
  );
}

function HistoryBubble({ msg }: { msg: MessageRecord }) {
  if (msg.role === 'user') {
    const [mainLine, metaLine] = msg.content.split('\n[关联文档：');
    return (
      <div className="mb-4 flex flex-col items-end">
        <div className="max-w-[82%] rounded-2xl rounded-br-md bg-slate-900 px-4 py-2.5 text-xs leading-relaxed text-white dark:bg-white dark:text-slate-950">
          <p className="font-medium text-[13px]">{mainLine}</p>
          {metaLine && (
            <p className="mt-1 text-[11px] opacity-65">关联：{metaLine.replace(/\]$/, '')}</p>
          )}
        </div>
        <span className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
          {formatDateTime(msg.createdAt)}
        </span>
      </div>
    );
  }
  return (
    <div className="mb-5 rounded-2xl border border-slate-200/75 bg-slate-50/40 p-4 dark:border-white/[0.06] dark:bg-white/[0.025]">
      <Markdown>{msg.content}</Markdown>
      <p className="mt-2 text-[11px] text-slate-400 dark:text-slate-500">
        {formatDateTime(msg.createdAt)}
      </p>
    </div>
  );
}
