import { useEffect, useRef, useState } from 'react';
import type { UseFullBookAnalysisReturn } from '../../hooks/useFullBookAnalysis';
import { useSmartAutoScroll } from '../../hooks/useSmartAutoScroll';
import { formatDateTime } from '../../lib/format';
import { formatStreamStats } from '../../lib/api/client';
import { stripThinkingContent } from '../../lib/markdown';
import Markdown from './Markdown';
import {
  IconAlert,
  IconCheck,
  IconCopy,
  IconRefresh,
  IconSliders,
  IconSparkles,
  IconStop,
} from '../common/Icons';

interface AnalysisTabProps {
  analysis: UseFullBookAnalysisReturn;
  apiConfigured: boolean;
  onOpenSettings: () => void;
}

export default function AnalysisTab({
  analysis,
  apiConfigured,
  onOpenSettings,
}: AnalysisTabProps) {
  const {
    doc,
    analysis: savedAnalysis,
    streamedMd,
    streamedReasoning,
    runPhase,
    error,
    fallbackNotice,
    stale,
  } = analysis;
  const [copied, setCopied] = useState(false);

  const { containerRef, handleScroll, scrollIfPinned, pinToBottom } = useSmartAutoScroll();
  const prevPhaseRef = useRef(runPhase);

  useEffect(() => {
    if (prevPhaseRef.current === 'idle' && runPhase !== 'idle') {
      pinToBottom();
    }
    prevPhaseRef.current = runPhase;
  }, [runPhase, pinToBottom]);

  useEffect(() => {
    if (runPhase === 'extracting' || runPhase === 'calling') {
      scrollIfPinned();
    }
  }, [streamedMd, streamedReasoning, runPhase, scrollIfPinned]);

  const running = runPhase !== 'idle';
  const showStreaming = running && (streamedMd.length > 0 || streamedReasoning.length > 0);
  const hasCachedReport = !running && Boolean(savedAnalysis?.markdown);
  const statsLabel = formatStreamStats(running ? analysis.stats : (savedAnalysis?.stats ?? analysis.stats));

  const handleCopy = async () => {
    if (!savedAnalysis?.markdown) return;
    await navigator.clipboard
      .writeText(stripThinkingContent(savedAnalysis.markdown))
      .catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 轻量元信息与操作条 */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100/80 px-4 py-2 dark:border-white/[0.05]">
        <div className="min-w-0 truncate text-[11px] text-slate-400 dark:text-slate-500">
          {running ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
              {runPhase === 'extracting'
                ? '正在提取全书文本…'
                : analysis.thinking
                  ? '推理模型深度思考中…'
                  : '正在流式生成解读…'}
            </span>
          ) : hasCachedReport && savedAnalysis ? (
            <span title={statsLabel || undefined}>
              {savedAnalysis.model} · {formatDateTime(savedAnalysis.finishedAt)}
              {statsLabel ? ` · ${statsLabel}` : ''}
            </span>
          ) : (
            <span>自主选择是否生成全本解读 · 退出页面后台持续运行</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasCachedReport && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              title="复制解读全文"
              className="flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
            >
              {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          )}

          {running ? (
            <button
              type="button"
              onClick={analysis.stop}
              className="flex h-7 items-center gap-1 rounded-full bg-slate-100 px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-200 dark:bg-white/10 dark:text-slate-200 dark:hover:bg-white/15"
            >
              <IconStop size={11} />
              <span>停止</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stale ? analysis.resetAndRestart : analysis.start}
              title="重新生成全书结构化解读"
              className="flex h-7 items-center gap-1 rounded-full border border-slate-200/80 px-2.5 text-[11px] font-medium text-slate-600 transition-all hover:bg-slate-50 hover:text-slate-900 active:scale-95 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white"
            >
              <IconRefresh size={12} />
              <span>{hasCachedReport ? '重读' : '开始解读'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 主体阅读流 */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
      >
        {stale && !running && (
          <div className="mb-4 flex items-start gap-2 rounded-2xl bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            <IconAlert size={14} className="mt-0.5" />
            <span>上次解读中途中断，点击右上角「开始解读」即可继续。</span>
          </div>
        )}

        {(error || (!hasCachedReport && doc?.analysisStatus === 'error')) && !running && (
          <div className="mb-4 flex items-start gap-2 rounded-2xl bg-rose-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
            <IconAlert size={14} className="mt-0.5" />
            <span>{error || '上次全本解读未成功，请检查模型配置后点击右上角重试。'}</span>
          </div>
        )}

        {fallbackNotice && (
          <div className="mb-4 flex items-start gap-2 rounded-2xl bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            <IconAlert size={14} className="mt-0.5" />
            <span>{fallbackNotice}</span>
          </div>
        )}

        {/* 提取或思考骨架态 */}
        {(runPhase === 'extracting' || (runPhase === 'calling' && !showStreaming)) && (
          <div className="space-y-3 py-6">
            <div className="h-4 w-2/5 rounded-full sm-shimmer" />
            <div className="h-3.5 w-full rounded-full sm-shimmer" />
            <div className="h-3.5 w-11/12 rounded-full sm-shimmer" />
            <div className="h-3.5 w-4/5 rounded-full sm-shimmer" />
            <div className="pt-3">
              <div className="h-4 w-1/3 rounded-full sm-shimmer" />
              <div className="mt-3 h-20 w-full rounded-2xl sm-shimmer" />
            </div>
            <p className="pt-2 text-center text-xs text-slate-400 dark:text-slate-500">
              {runPhase === 'extracting'
                ? '正在逐页提取文档内容…'
                : analysis.thinking
                  ? '模型正在组织全书脉络（思考阶段暂无文字输出）…'
                  : 'AI 正在通读全书并提炼重点…'}
            </p>
          </div>
        )}

        {/* 流式输出正文 */}
        {runPhase === 'calling' && showStreaming && (
          <div>
            <Markdown reasoning={streamedReasoning} isThinking={analysis.thinking}>
              {streamedMd}
            </Markdown>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
              <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
              <span>{analysis.thinking && !streamedMd ? '深度思考中…' : '持续输出中…'}</span>
              {statsLabel && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] tabular-nums text-slate-500 dark:bg-white/[0.06] dark:text-slate-400">
                  {statsLabel}
                </span>
              )}
            </div>
          </div>
        )}

        {/* 已缓存的完成结果(即使本次重读报错,旧报告依然保留可读) */}
        {hasCachedReport && savedAnalysis && <Markdown>{savedAnalysis.markdown}</Markdown>}

        {/* 空状态引导 */}
        {!running && !hasCachedReport && doc?.analysisStatus === 'none' && !error && (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center px-4 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-600 dark:bg-white/[0.05] dark:text-slate-300">
              <IconSparkles size={20} />
            </span>
            <h3 className="mt-3.5 text-sm font-medium text-slate-800 dark:text-slate-100">
              全书结构化导读
            </h3>
            <p className="mt-1.5 max-w-[240px] text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              自动提炼核心摘要、章节大纲与重难点公式，完成后永久缓存在本机。
            </p>
            {apiConfigured ? (
              <button
                type="button"
                onClick={analysis.start}
                className="mt-4 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-95 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
              >
                生成全本解读
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                className="mt-4 flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-all hover:bg-slate-50 active:scale-95 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200"
              >
                <IconSliders size={14} />
                <span>先配置模型接口</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
