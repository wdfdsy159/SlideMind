/**
 * 全本分析 React hook(模块 C):
 *  - 订阅全局 analysisManager,与 ReaderView 挂载周期解耦;
 *  - 不再打开 PDF 自动触发分析,由用户自主决定是否点击「生成全本解读」;
 *  - 退出或切换其他 PDF 时,后台任务持续静默解析并自动落库。
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getAnalysis, getDocument } from '../db/documentRepo';
import type { AnalysisRecord, DocumentRecord, StreamUsageStats } from '../types/database';
import {
  getDocAnalysisState,
  resetAndRestartDocAnalysis,
  startDocAnalysis,
  stopDocAnalysis,
  subscribeAnalysis,
  type AnalysisRunPhase,
} from '../lib/ai/analysisManager';

export type { AnalysisRunPhase };

export interface UseFullBookAnalysisReturn {
  doc: DocumentRecord | undefined;
  analysis: AnalysisRecord | undefined;
  streamedMd: string;
  streamedReasoning: string;
  runPhase: AnalysisRunPhase;
  thinking: boolean;
  error: string;
  fallbackNotice: string;
  stats: StreamUsageStats | null;
  stale: boolean;
  start: () => void;
  stop: () => void;
  resetAndRestart: () => void;
}

export function useFullBookAnalysis(docId: string): UseFullBookAnalysisReturn {
  const doc = useLiveQuery(() => getDocument(docId), [docId]);
  const analysis = useLiveQuery(() => getAnalysis(docId), [docId]);

  const live = useSyncExternalStore(
    subscribeAnalysis,
    () => getDocAnalysisState(docId),
    () => getDocAnalysisState(docId),
  );

  const start = useCallback(() => {
    void startDocAnalysis(docId);
  }, [docId]);

  const stop = useCallback(() => {
    stopDocAnalysis(docId);
  }, [docId]);

  const resetAndRestart = useCallback(() => {
    resetAndRestartDocAnalysis(docId);
  }, [docId]);

  // 仅当数据库中状态为 running 且当前内存无后台任务(如上次强杀应用)时才视为 stale
  const stale = doc?.analysisStatus === 'running' && live.runPhase === 'idle';

  return {
    doc,
    analysis,
    streamedMd: live.streamedMd,
    streamedReasoning: live.streamedReasoning,
    runPhase: live.runPhase,
    thinking: live.thinking,
    error: live.error,
    fallbackNotice: live.fallbackNotice,
    stats: live.stats,
    stale,
    start,
    stop,
    resetAndRestart,
  };
}
