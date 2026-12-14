/**
 * 全局后台全本分析任务管理器(模块级单例):
 *  - 生命周期与 ReaderView 完全解耦:退出阅读器或切换打开另一份 PDF 时,
 *    正在后台解析的 PDF 会继续静默流式生成并自动落库(只要应用未杀后台);
 *  - 支持多份 PDF 同时在后台解析,通过 useSyncExternalStore 实时驱动任意视图更新;
 *  - 自主触发:不再打开 PDF 即强制自动解析,由用户自主决定是否启动。
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  getAnalysis,
  getDocument,
  getPageTexts,
  getPdfBlob,
  putPageTexts,
  saveAnalysis,
  setAnalysisStatus,
} from '../../db/documentRepo';
import type { StreamUsageStats } from '../../types/database';
import { isApiConfigComplete, loadApiConfig } from '../api/config';
import { ApiError, classifyApiError, streamChatCompletion } from '../api/client';
import { buildFullBookContext, extractAllPageTexts } from '../pdf/extract';
import { openPdfFromBlob, renderPageThumbnail } from '../pdf/render';
import { isDocxFile, parseDocxBlob } from '../docx/docx';
import { isPptxFile } from '../pptx/isPptx';
import { createStreamThrottler } from '../streamThrottle';
import { buildAnalysisMessages, MAX_SCANNED_PAGE_IMAGES } from './prompt';

export type AnalysisRunPhase = 'idle' | 'extracting' | 'calling';

export interface DocAnalysisState {
  runPhase: AnalysisRunPhase;
  streamedMd: string;
  streamedReasoning: string;
  thinking: boolean;
  error: string;
  fallbackNotice: string;
  stats: StreamUsageStats | null;
}

const IDLE_STATE: DocAnalysisState = Object.freeze({
  runPhase: 'idle',
  streamedMd: '',
  streamedReasoning: '',
  thinking: false,
  error: '',
  fallbackNotice: '',
  stats: null,
});

const states = new Map<string, DocAnalysisState>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function updateState(docId: string, patch: Partial<DocAnalysisState>) {
  const prev = states.get(docId) ?? IDLE_STATE;
  states.set(docId, { ...prev, ...patch });
  notify();
}

export function subscribeAnalysis(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDocAnalysisState(docId: string): DocAnalysisState {
  return states.get(docId) ?? IDLE_STATE;
}

export function isDocAnalysisRunning(docId: string): boolean {
  return controllers.has(docId);
}

export function stopDocAnalysis(docId: string): void {
  controllers.get(docId)?.abort();
}

/** 删除文档时中止正在进行的后台解读并回收内存状态，避免继续消耗 Token 与 states Map 泄漏 */
export function cleanupDocAnalysis(docId: string): void {
  const controller = controllers.get(docId);
  if (controller) {
    controllers.delete(docId);
    controller.abort();
  }
  if (states.delete(docId)) {
    notify();
  }
}

export function resetAndRestartDocAnalysis(docId: string): void {
  void startDocAnalysis(docId, { resetStatus: true });
}

export async function startDocAnalysis(
  docId: string,
  options?: { resetStatus?: boolean },
): Promise<void> {
  // 同步加锁：在任何 await 之前占住 controllers，彻底杜绝连点重读触发并发任务
  if (controllers.has(docId)) return;

  const config = loadApiConfig();
  if (!isApiConfigComplete(config)) {
    updateState(docId, {
      error: '请先在「设置 → 模型与接口」中完成配置（Base URL / API Key / 模型名）',
    });
    return;
  }

  const controller = new AbortController();
  controllers.set(docId, controller);
  updateState(docId, {
    runPhase: 'extracting',
    streamedMd: '',
    streamedReasoning: '',
    thinking: false,
    error: '',
    fallbackNotice: '',
    stats: null,
  });

  // 后台任务独立持有 PDF 实例(按需打开),与阅读器视图生命周期彻底解耦
  const pdfBox: { current: PDFDocumentProxy | null } = { current: null };
  const destroyOwnedPdf = async () => {
    const inst = pdfBox.current;
    pdfBox.current = null;
    if (inst) {
      await inst.loadingTask.destroy().catch(() => undefined);
    }
  };
  let lastStats: StreamUsageStats | null = null;

  try {
    if (options?.resetStatus) {
      await setAnalysisStatus(docId, 'none');
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    }
    const doc = await getDocument(docId);
    if (!doc) throw new Error('未找到文档记录');
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const ensurePdf = async (): Promise<PDFDocumentProxy> => {
      if (pdfBox.current) return pdfBox.current;
      const blobRecord = await getPdfBlob(docId);
      if (!blobRecord?.blob) throw new Error('未找到 PDF 文件内容');
      pdfBox.current = await openPdfFromBlob(blobRecord.blob, doc.password);
      return pdfBox.current;
    };

    const isDocx = doc.fileType === 'docx' || isDocxFile({ name: doc.name });
    const isPptx = doc.fileType === 'pptx' || isPptxFile({ name: doc.name });

    let records = await getPageTexts(docId);
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    if (records.length < doc.pageCount) {
      if (isDocx) {
        const blobRecord = await getPdfBlob(docId);
        if (!blobRecord?.blob) throw new Error('未找到 DOCX 文件内容');
        const parsed = await parseDocxBlob(blobRecord.blob);
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        await putPageTexts(docId, parsed.pages);
        records = await getPageTexts(docId);
      } else if (isPptx) {
        const blobRecord = await getPdfBlob(docId);
        if (!blobRecord?.blob) throw new Error('未找到 PPTX 文件内容');
        const { parsePptxBlob } = await import('../pptx/pptx');
        const parsed = await parsePptxBlob(blobRecord.blob);
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        await putPageTexts(docId, parsed.pages);
        records = await getPageTexts(docId);
      } else {
        const pdf = await ensurePdf();
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        records = await extractAllPageTexts(docId, pdf, controller.signal);
      }
    }
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    await setAnalysisStatus(docId, 'running');
    updateState(docId, {
      runPhase: 'calling',
      streamedMd: '',
      streamedReasoning: '',
      thinking: false,
      stats: null,
    });

    const scannedPages =
      isDocx || isPptx
        ? []
        : records.filter((r) => r.needsImage === 1).slice(0, MAX_SCANNED_PAGE_IMAGES);
    const images = [];
    if (scannedPages.length > 0) {
      const pdf = await ensurePdf();
      for (const record of scannedPages) {
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        images.push({
          page: record.page,
          dataUrl: await renderPageThumbnail(pdf, record.page, 320),
        });
      }
    }

    // 文本与截图提取完毕即可释放后台 PDF Worker,后续纯流式请求零内存占用
    await destroyOwnedPdf();

    const context = buildFullBookContext(records);
    const messages = buildAnalysisMessages(context, images);
    const withImages = images.length > 0;
    const isCurrent = () => controllers.get(docId) === controller && !controller.signal.aborted;

    const handleStats = (s: StreamUsageStats) => {
      if (!isCurrent()) return;
      lastStats = s;
      updateState(docId, { stats: s });
    };

    const throttler = createStreamThrottler((patch) => {
      if (!isCurrent()) return;
      const next: Partial<DocAnalysisState> = {};
      if (patch.thinking !== undefined) next.thinking = patch.thinking;
      if (patch.content !== undefined) next.streamedMd = patch.content;
      if (patch.reasoning !== undefined) next.streamedReasoning = patch.reasoning;
      updateState(docId, next);
    }, 60);

    let full: string;
    try {
      full = await streamChatCompletion({
        config,
        messages,
        signal: controller.signal,
        onDelta: (_delta, fullSoFar) => {
          if (!isCurrent()) return;
          throttler.pushContent(fullSoFar);
        },
        onReasoningDelta: (_delta, fullReasoningSoFar) => {
          if (!isCurrent()) return;
          throttler.pushReasoning(fullReasoningSoFar);
        },
        onStats: handleStats,
      });
      throttler.flush();
    } catch (e) {
      throttler.flush();
      if (withImages && !controller.signal.aborted && e instanceof ApiError && e.status === 400) {
        if (isCurrent()) {
          lastStats = null;
          updateState(docId, {
            fallbackNotice: '当前模型不支持图像输入，已自动降级为纯文本解读（扫描页截图已略过）',
            streamedMd: '',
            streamedReasoning: '',
            thinking: false,
            stats: null,
          });
        }
        full = await streamChatCompletion({
          config,
          messages: buildAnalysisMessages(context, []),
          signal: controller.signal,
          onDelta: (_delta, fullSoFar) => {
            if (!isCurrent()) return;
            throttler.pushContent(fullSoFar);
          },
          onReasoningDelta: (_delta, fullReasoningSoFar) => {
            if (!isCurrent()) return;
            throttler.pushReasoning(fullReasoningSoFar);
          },
          onStats: handleStats,
        });
        throttler.flush();
      } else {
        throw e;
      }
    } finally {
      throttler.cancel();
    }

    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    // 若后台解析期间该文档已被用户在书库删除,避免写入孤儿报告
    if (!(await getDocument(docId))) return;
    await saveAnalysis(docId, full, config.model, lastStats ?? undefined);
    if (controllers.get(docId) === controller) {
      updateState(docId, {
        streamedMd: '',
        streamedReasoning: '',
        thinking: false,
        stats: lastStats,
      });
    }
  } catch (e) {
    const existing = await getAnalysis(docId).catch(() => undefined);
    const hasOldReport = Boolean(existing?.markdown);
    const isAbort = controller.signal.aborted || (e instanceof Error && e.name === 'AbortError');
    if (isAbort) {
      await setAnalysisStatus(docId, hasOldReport ? 'done' : 'none').catch(() => undefined);
      if (controllers.get(docId) === controller) {
        updateState(docId, {
          streamedMd: '',
          streamedReasoning: '',
          thinking: false,
        });
      }
    } else {
      if (controllers.get(docId) === controller) {
        updateState(docId, { error: classifyApiError(e) });
      }
      await setAnalysisStatus(docId, hasOldReport ? 'done' : 'error').catch(() => undefined);
    }
  } finally {
    await destroyOwnedPdf();
    if (controllers.get(docId) === controller) {
      controllers.delete(docId);
      updateState(docId, {
        runPhase: 'idle',
        thinking: false,
        streamedReasoning: '',
      });
    }
  }
}
