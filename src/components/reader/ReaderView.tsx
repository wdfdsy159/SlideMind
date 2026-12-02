import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  getCachedPageSnapshot,
  getDocument,
  getPageSnapshot,
  getPdfBlob,
  saveDocumentPassword,
  savePageSnapshot,
} from '../../db/documentRepo';
import type { SnapshotRecord } from '../../types/database';
import { classifyPdfOpenError, openPdfFromBlob, PdfPasswordError } from '../../lib/pdf/render';
import { cropCanvasRegion, cropDomElementRegion } from '../../lib/pdf/crop';
import { isDocxFile } from '../../lib/docx/isDocx';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useTheme } from '../../hooks/useTheme';
import { useFullBookAnalysis } from '../../hooks/useFullBookAnalysis';
import type { LiveResizeController } from '../../hooks/useZoomableViewport';
import PdfCanvas, { type JumpRequest } from './PdfCanvas';
import ReaderToolbar from './ReaderToolbar';
import type { CropRectCss, SelectionTool } from './SelectionLayer';
import FloatingToolbar from './FloatingToolbar';
import PasswordDialog from '../common/PasswordDialog';
import AiSidebar from '../ai/AiSidebar';
import type { PendingSelection } from '../ai/SelectionTab';
import { IconAlert, IconLock } from '../common/Icons';

const DocxViewer = lazy(() => import('./DocxViewer'));
const PageThumbnailSidebar = lazy(() => import('./PageThumbnailSidebar'));

const LAST_PAGE_KEY_PREFIX = 'slidemind.page.';
const LAST_POS_KEY_PREFIX = 'slidemind.pos.';
const PAPER_INVERT_KEY = 'slidemind.paperInvert';

interface SavedReadingPos {
  page: number;
  scrollRatio: number;
}

function loadSavedReadingPos(docId: string): SavedReadingPos | null {
  try {
    const raw = localStorage.getItem(`${LAST_POS_KEY_PREFIX}${docId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedReadingPos>;
      const page = typeof parsed.page === 'number' && parsed.page >= 1 ? parsed.page : 1;
      const scrollRatio =
        typeof parsed.scrollRatio === 'number' && parsed.scrollRatio >= 0 && parsed.scrollRatio <= 1
          ? parsed.scrollRatio
          : 0;
      return { page, scrollRatio };
    }
    const legacy = localStorage.getItem(`${LAST_PAGE_KEY_PREFIX}${docId}`);
    if (legacy) {
      const p = Number.parseInt(legacy, 10);
      if (!Number.isNaN(p) && p >= 1) return { page: p, scrollRatio: 0 };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveReadingPos(docId: string, pos: SavedReadingPos) {
  try {
    localStorage.setItem(`${LAST_POS_KEY_PREFIX}${docId}`, JSON.stringify(pos));
    localStorage.setItem(`${LAST_PAGE_KEY_PREFIX}${docId}`, String(pos.page));
  } catch {
    /* ignore quota */
  }
}

interface ReaderViewProps {
  docId: string;
  /** FLIP 进场动画落地后置为 true,延迟启动重负载 PDF 解析与首屏渲染 */
  canLoad?: boolean;
  apiConfigured: boolean;
  onBack: () => void;
  onOpenSettings: () => void;
}

export default function ReaderView({
  docId,
  canLoad = true,
  apiConfigured,
  onBack,
  onOpenSettings,
}: ReaderViewProps) {
  const doc = useLiveQuery(() => getDocument(docId), [docId]);

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [docxBlob, setDocxBlob] = useState<Blob | null>(null);
  const [docxPageCount, setDocxPageCount] = useState<number | null>(null);
  const [openError, setOpenError] = useState('');
  const [passwordNeeded, setPasswordNeeded] = useState<{ wrong: boolean; attempts: number } | null>(
    null,
  );
  const [pageNumber, setPageNumber] = useState(() => loadSavedReadingPos(docId)?.page ?? 1);
  const [initialScrollRatio, setInitialScrollRatio] = useState<number | null>(
    () => loadSavedReadingPos(docId)?.scrollRatio ?? null,
  );
  const [entrySnapshot, setEntrySnapshot] = useState<SnapshotRecord | null>(() => {
    const targetPage = loadSavedReadingPos(docId)?.page ?? 1;
    const cached = getCachedPageSnapshot(docId);
    return cached && cached.page === targetPage ? cached : null;
  });
  const [pdfFirstPagePainted, setPdfFirstPagePainted] = useState(false);
  const [snapshotLayout, setSnapshotLayout] = useState<{
    width: number;
    height: number;
    top: number;
  } | null>(null);
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | null>(null);
  const [scale, setScale] = useState(1.2);
  const [scaleReady, setScaleReady] = useState(false);
  const [tool, setTool] = useState<SelectionTool>('browse');
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);
  const [cropError, setCropError] = useState('');
  const [paperInverted, setPaperInverted] = useState(() => {
    try {
      return localStorage.getItem(PAPER_INVERT_KEY) === '1';
    } catch {
      return false;
    }
  });

  const { theme, toggle: toggleTheme } = useTheme();
  const isWide = useMediaQuery('(min-width: 768px)');
  const [thumbnailsOpen, setThumbnailsOpen] = useState(false);
  const [thumbnailsMounted, setThumbnailsMounted] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => window.matchMedia('(min-width: 768px)').matches,
  );

  useEffect(() => {
    if (thumbnailsOpen) setThumbnailsMounted(true);
  }, [thumbnailsOpen]);

  const pdfPaneRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const toolbarLeftClipRef = useRef<HTMLDivElement>(null);
  const toolbarBgRef = useRef<HTMLDivElement>(null);
  const toolbarCenterRef = useRef<HTMLDivElement>(null);
  const toolbarRightRef = useRef<HTMLDivElement>(null);
  const floatingToolbarRef = useRef<HTMLDivElement>(null);
  const basePageWidthRef = useRef<number | null>(null);
  const fitDoneForRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const resizeControllerRef = useRef<LiveResizeController | null>(null);
  const sidebarResizeOriginRef = useRef<{ isFitMode: boolean; ratioToFit: number } | null>(null);
  const sidebarTimerRef = useRef<number | null>(null);
  const [sidebarAnimPhase, setSidebarAnimPhase] = useState<'idle' | 'opening' | 'closing'>('idle');
  const jumpSeqRef = useRef(0);
  const pdfInstanceRef = useRef<PDFDocumentProxy | null>(null);
  const blobRef = useRef<Blob | null>(null);
  /** 递增序号守卫:隔离 StrictMode 双调用、快速切文档及并发密码重试,过期的异步结果一律立即销毁 */
  const openSeqRef = useRef(0);
  const resetForDocRef = useRef<string | null>(null);
  const hasOpenedDocRef = useRef(false);
  const snapshotSavedForSessionRef = useRef(false);
  /** 若本次是通过手动输入临时密码解锁(未勾选保存密码)，退出时绝不落盘页面快照，防止未解锁前闪现加密页内容 */
  const sessionTempPasswordRef = useRef(false);
  const positionRestoredRef = useRef(false);
  const latestScrollRatioRef = useRef(initialScrollRatio ?? 0);
  const latestPageRef = useRef(pageNumber);
  latestPageRef.current = pageNumber;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const totalPages = docxPageCount ?? doc?.pageCount ?? pdf?.numPages ?? 1;
  const totalPagesRef = useRef(totalPages);
  totalPagesRef.current = totalPages;

  // 若冷启动首帧内存缓存尚未命中,立即从 IndexedDB 异步补读当前页快照
  useEffect(() => {
    let cancelled = false;
    const targetPage = loadSavedReadingPos(docId)?.page ?? 1;
    const cached = getCachedPageSnapshot(docId);
    if (cached) {
      setEntrySnapshot(cached.page === targetPage ? cached : null);
      return;
    }
    setEntrySnapshot(null);
    void getPageSnapshot(docId).then((snap) => {
      if (cancelled || !snap) return;
      const currentTarget = loadSavedReadingPos(docId)?.page ?? 1;
      if (snap.page === currentTarget) {
        setEntrySnapshot(snap);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [docId]);

  // 进场快照布局与真实 PdfCanvas 适配尺寸、滚动位置保持像素级对齐
  useLayoutEffect(() => {
    if (!entrySnapshot) {
      setSnapshotLayout(null);
      return;
    }
    const hostEl = viewportHostRef.current;
    const paneW = hostEl?.clientWidth || pdfPaneRef.current?.clientWidth || 800;
    const paneH = hostEl?.clientHeight || 600;
    const fit =
      Math.round(Math.min(Math.max((paneW - 48) / entrySnapshot.baseWidth, 0.4), 2.5) * 100) / 100;
    const w = Math.max(120, Math.round(entrySnapshot.baseWidth * fit));
    const h = Math.max(120, Math.round(entrySnapshot.baseHeight * fit));
    const pagesCount = Math.max(
      entrySnapshot.page,
      doc?.pageCount ?? entrySnapshot.totalPages ?? entrySnapshot.page,
    );
    const stageH = 24 + pagesCount * h + Math.max(0, pagesCount - 1) * 20 + 112;
    const maxScroll = Math.max(0, stageH - paneH);
    const restoredScrollTop =
      initialScrollRatio && initialScrollRatio > 0
        ? Math.round(maxScroll * Math.min(1, Math.max(0, initialScrollRatio)))
        : entrySnapshot.page > 1
          ? Math.max(0, 24 + (entrySnapshot.page - 1) * (h + 20) - 20)
          : 0;
    const rawTop = 24 + (entrySnapshot.page - 1) * (h + 20) - restoredScrollTop;
    const clampedTop = Math.min(
      Math.max(24, paneH - 120),
      Math.max(-Math.round(h * 0.72), rawTop),
    );
    setSnapshotLayout({ width: w, height: h, top: clampedTop });
  }, [entrySnapshot, doc?.pageCount, initialScrollRatio, sidebarOpen]);

  // PDF 首屏目标页真实绘制完成后淡出快照并卸载
  const shouldFadeOutSnapshot =
    pdfFirstPagePainted || docxBlob !== null || passwordNeeded !== null || Boolean(openError);
  useEffect(() => {
    if (!entrySnapshot || !shouldFadeOutSnapshot) return;
    const timer = window.setTimeout(() => {
      setEntrySnapshot(null);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [entrySnapshot, shouldFadeOutSnapshot]);

  const persistCurrentPosition = useCallback(() => {
    if (!positionRestoredRef.current) return;
    const el = scrollRef.current;
    let ratio = latestScrollRatioRef.current;
    if (el && el.scrollHeight > el.clientHeight) {
      ratio = Math.min(1, Math.max(0, el.scrollTop / (el.scrollHeight - el.clientHeight)));
      latestScrollRatioRef.current = ratio;
    }
    saveReadingPos(docId, { page: latestPageRef.current, scrollRatio: ratio });
  }, [docId]);

  /** 退出前截取当前页画布:缩至 480px 宽、JPEG 0.8 连同页码存入 IndexedDB(临时密码解锁文档跳过以保护隐私) */
  const captureExitSnapshot = useCallback(() => {
    if (snapshotSavedForSessionRef.current || sessionTempPasswordRef.current) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    const page = latestPageRef.current;
    const canvas = scrollEl.querySelector<HTMLCanvasElement>(`[data-page="${page}"] canvas`);
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return;

    snapshotSavedForSessionRef.current = true;
    try {
      const targetW = 480;
      const aspect = canvas.height / canvas.width;
      const targetH = Math.max(1, Math.round(targetW * aspect));
      const offscreen = document.createElement('canvas');
      offscreen.width = targetW;
      offscreen.height = targetH;
      const ctx = offscreen.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(canvas, 0, 0, targetW, targetH);
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.8);
      offscreen.width = 0;
      offscreen.height = 0;

      const curScale = scaleRef.current || 1;
      const baseWidth =
        basePageWidthRef.current ?? Math.max(200, Math.round(canvas.clientWidth / curScale));
      const baseHeight = Math.max(100, Math.round(baseWidth * aspect));

      void savePageSnapshot({
        docId,
        page,
        dataUrl,
        baseWidth,
        baseHeight,
        totalPages: totalPagesRef.current,
        updatedAt: Date.now(),
      });
    } catch {
      /* ignore canvas export errors */
    }
  }, [docId]);

  const handleBack = useCallback(() => {
    persistCurrentPosition();
    captureExitSnapshot();
    onBack();
  }, [persistCurrentPosition, captureExitSnapshot, onBack]);

  // 兼顾安卓系统返回键(App 将 canLoad 从 true 切为 false 进入 exiting)与组件卸载前自动截屏落盘
  const prevCanLoadRef = useRef(canLoad);
  useLayoutEffect(() => {
    if (prevCanLoadRef.current && !canLoad) {
      persistCurrentPosition();
      captureExitSnapshot();
    }
    prevCanLoadRef.current = canLoad;
  }, [canLoad, persistCurrentPosition, captureExitSnapshot]);

  useLayoutEffect(() => {
    return () => {
      persistCurrentPosition();
      captureExitSnapshot();
    };
  }, [persistCurrentPosition, captureExitSnapshot]);

  const handleScrollRatioChange = useCallback(
    (ratio: number) => {
      latestScrollRatioRef.current = ratio;
      if (positionRestoredRef.current) {
        saveReadingPos(docId, { page: latestPageRef.current, scrollRatio: ratio });
      }
    },
    [docId],
  );

  const handleInitialRestoreDone = useCallback(() => {
    positionRestoredRef.current = true;
  }, []);

  const handleCurrentPageRendered = useCallback(() => {
    setPdfFirstPagePainted(true);
  }, []);

  const destroyCurrentPdf = useCallback(() => {
    pdfInstanceRef.current?.loadingTask.destroy().catch(() => undefined);
    pdfInstanceRef.current = null;
  }, []);

  const analysis = useFullBookAnalysis(docId);

  /** 恢复该文档上次阅读页码与精确滚动进度(不触发延迟 jumpRequest,由画布首帧前静默还原杜绝第 1 页残影) */
  const restoreSavedPage = useCallback(
    (numPages: number) => {
      const saved = loadSavedReadingPos(docId);
      const target =
        saved && saved.page >= 1 && saved.page <= numPages ? saved.page : 1;
      setPageNumber(target);
      setInitialScrollRatio(saved?.scrollRatio ?? null);
      latestScrollRatioRef.current = saved?.scrollRatio ?? 0;
      setJumpRequest(null);
    },
    [docId],
  );

  const tryOpen = useCallback(
    async (blob: Blob, password?: string, remember = false) => {
      const seq = ++openSeqRef.current;
      destroyCurrentPdf();
      setPdf(null);
      setPdfFirstPagePainted(false);
      setOpenError('');
      try {
        const opened = await openPdfFromBlob(blob, password);
        if (seq !== openSeqRef.current) {
          await opened.loadingTask.destroy().catch(() => undefined);
          return false;
        }
        pdfInstanceRef.current = opened;
        restoreSavedPage(opened.numPages);
        setPdf(opened);
        setPasswordNeeded(null);
        if (password && remember) {
          sessionTempPasswordRef.current = false;
          await saveDocumentPassword(docId, password);
        } else if (password) {
          sessionTempPasswordRef.current = true;
        }
        return true;
      } catch (e) {
        if (seq !== openSeqRef.current) return false;
        if (e instanceof PdfPasswordError) {
          setPasswordNeeded((prev) => ({
            wrong: e.wrongPassword,
            attempts: (prev?.attempts ?? 0) + 1,
          }));
          return false;
        }
        setOpenError(classifyPdfOpenError(e));
        return false;
      }
    },
    [docId, destroyCurrentPdf, restoreSavedPage],
  );

  // 切换文档或卸载阅读器时统一销毁底层 pdfjs 实例
  useEffect(() => {
    return () => {
      openSeqRef.current += 1;
      pdfInstanceRef.current?.loadingTask.destroy().catch(() => undefined);
      pdfInstanceRef.current = null;
      resetForDocRef.current = null;
      hasOpenedDocRef.current = false;
    };
  }, [docId]);

  useEffect(() => {
    if (resetForDocRef.current !== docId) {
      resetForDocRef.current = docId;
      hasOpenedDocRef.current = false;
      snapshotSavedForSessionRef.current = false;
      sessionTempPasswordRef.current = false;
      destroyCurrentPdf();
      positionRestoredRef.current = false;
      const savedPos = loadSavedReadingPos(docId);
      setPdf(null);
      setDocxBlob(null);
      setDocxPageCount(null);
      setOpenError('');
      setPasswordNeeded(null);
      setPageNumber(savedPos?.page ?? 1);
      setInitialScrollRatio(savedPos?.scrollRatio ?? null);
      latestScrollRatioRef.current = savedPos?.scrollRatio ?? 0;
      setScaleReady(false);
      setPdfFirstPagePainted(false);
      setPendingSelection(null);
      basePageWidthRef.current = null;
      fitDoneForRef.current = null;
    }

    if (!canLoad || hasOpenedDocRef.current) return;

    let cancelled = false;
    const seq = ++openSeqRef.current;
    (async () => {
      try {
        const [record, docRecord] = await Promise.all([getPdfBlob(docId), getDocument(docId)]);
        if (!record) throw new Error('找不到该文档文件（可能已被删除）');
        if (cancelled || seq !== openSeqRef.current) return;
        blobRef.current = record.blob;
        const isDocx =
          docRecord?.fileType === 'docx' ||
          (docRecord?.name ? isDocxFile({ name: docRecord.name }) : false);
        if (isDocx) {
          hasOpenedDocRef.current = true;
          setDocxBlob(record.blob);
          return;
        }
        const opened = await openPdfFromBlob(record.blob, docRecord?.password);
        if (cancelled || seq !== openSeqRef.current) {
          await opened.loadingTask.destroy().catch(() => undefined);
          return;
        }
        hasOpenedDocRef.current = true;
        pdfInstanceRef.current = opened;
        restoreSavedPage(opened.numPages);
        setPdf(opened);
      } catch (e) {
        if (cancelled || seq !== openSeqRef.current) return;
        hasOpenedDocRef.current = true;
        if (e instanceof PdfPasswordError) {
          setPasswordNeeded({ wrong: e.wrongPassword, attempts: 0 });
          return;
        }
        setOpenError(classifyPdfOpenError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [docId, canLoad, destroyCurrentPdf, restoreSavedPage]);

  // 持久化当前阅读页码与精确位置
  useEffect(() => {
    persistCurrentPosition();
  }, [pageNumber, persistCurrentPosition]);

  const computeFitScale = useCallback((baseWidth: number) => {
    const available = (pdfPaneRef.current?.clientWidth ?? 800) - 48;
    const fit = available / baseWidth;
    return Math.round(Math.min(Math.max(fit, 0.4), 2.5) * 100) / 100;
  }, []);

  const clearToolbarTransforms = useCallback(() => {
    for (const el of [
      toolbarLeftClipRef.current,
      toolbarBgRef.current,
      toolbarCenterRef.current,
      toolbarRightRef.current,
      floatingToolbarRef.current,
    ]) {
      if (!el) continue;
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
    }
    const r = isWide && sidebarOpen ? '26px' : '0px';
    const bgEl = toolbarBgRef.current;
    if (bgEl) {
      bgEl.style.borderTopRightRadius = r;
      bgEl.style.borderBottomRightRadius = r;
    }
    const leftClipEl = toolbarLeftClipRef.current;
    if (leftClipEl) {
      leftClipEl.style.borderTopLeftRadius = r;
      leftClipEl.style.borderBottomLeftRadius = r;
    }
  }, [isWide, sidebarOpen]);

  const setSidebarOpenAnimated = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen === sidebarOpen) return;
      if (!isWide || !scaleReady || !basePageWidthRef.current) {
        setSidebarOpen(nextOpen);
        return;
      }
      if (sidebarTimerRef.current !== null) {
        window.clearTimeout(sidebarTimerRef.current);
        sidebarTimerRef.current = null;
      }
      if (!sidebarResizeOriginRef.current) {
        const initBaseW = basePageWidthRef.current;
        const startScale = scaleRef.current;
        const curPaneW = scrollRef.current?.clientWidth ?? pdfPaneRef.current?.clientWidth ?? 800;
        const startFit = Math.min(Math.max((curPaneW - 48) / initBaseW, 0.4), 2.5);
        const isFitMode = Math.abs(startScale - Math.round(startFit * 100) / 100) <= 0.03;
        sidebarResizeOriginRef.current = {
          isFitMode,
          ratioToFit: startFit > 0 ? startScale / startFit : 1,
        };
      }
      resizeControllerRef.current?.prepare();
      setSidebarOpen(nextOpen);
      setSidebarAnimPhase(nextOpen ? 'opening' : 'closing');
    },
    [sidebarOpen, isWide, scaleReady],
  );

  useEffect(() => {
    return () => {
      if (sidebarTimerRef.current !== null) {
        window.clearTimeout(sidebarTimerRef.current);
      }
    };
  }, []);

  // 宽屏开关 AI 侧栏：取消逐帧重排的 CSS width 过渡与 JS rAF 轮询，
  // 全部交由浏览器 GPU Compositor 线程同时插值侧栏、顶栏与 PDF 画布的 transform(跑满 120/144/240Hz 原生刷新率，主线程零回流)，
  // 过渡结束瞬间单次原子提交真实 scale + 原生滚动锚定 + 离屏双缓冲高清重绘，全程满帧且交接 0px 跳变。
  useLayoutEffect(() => {
    if (sidebarAnimPhase === 'idle') {
      clearToolbarTransforms();
      return;
    }
    const baseWidth = basePageWidthRef.current;
    if (!isWide || !baseWidth) {
      setSidebarAnimPhase('idle');
      clearToolbarTransforms();
      return;
    }

    const DURATION_MS = 320;
    const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
    const rootW = rootRef.current?.clientWidth || window.innerWidth || 1024;
    const sidebarW = Math.round(Math.min(460, Math.max(320, rootW * 0.36)));
    const curScrollW = scrollRef.current?.clientWidth ?? pdfPaneRef.current?.clientWidth ?? rootW;
    const targetPaneWidth =
      sidebarAnimPhase === 'opening' ? Math.max(240, curScrollW - sidebarW) : curScrollW;

    const originInfo = sidebarResizeOriginRef.current ?? { isFitMode: true, ratioToFit: 1 };
    const curFit = Math.min(Math.max((targetPaneWidth - 48) / baseWidth, 0.4), 2.5);
    const maxAllowed = docxBlob !== null ? 3 : 4;
    const rawTargetScale = originInfo.isFitMode
      ? curFit
      : Math.min(maxAllowed, Math.max(0.4, curFit * originInfo.ratioToFit));
    const finalScale = Math.round(rawTargetScale * 1000) / 1000;

    resizeControllerRef.current?.startGpuFlip({
      targetPaneWidth,
      targetScale: finalScale,
      mode: sidebarAnimPhase,
      durationMs: DURATION_MS,
    });

    // 顶栏毛玻璃背景层(左右同步直角 ⇆ 26px 对称圆弧)、中部胶囊、右侧按钮组与底部悬浮工具栏同步在 GPU 合成线程平滑位移
    const leftClipEl = toolbarLeftClipRef.current;
    const bgEl = toolbarBgRef.current;
    const rightEl = toolbarRightRef.current;
    const centerEl = toolbarCenterRef.current;
    const floatEl = floatingToolbarRef.current;
    const startRightDx = sidebarAnimPhase === 'closing' ? -sidebarW : 0;
    const endRightDx = sidebarAnimPhase === 'opening' ? -sidebarW : 0;
    const startBgDx = sidebarAnimPhase === 'closing' ? -(sidebarW + 2) : 2;
    const endBgDx = sidebarAnimPhase === 'opening' ? -sidebarW : 0;
    const startCenterDx = Math.round(startRightDx * 0.5);
    const endCenterDx = Math.round(endRightDx * 0.5);

    if (leftClipEl) {
      leftClipEl.style.willChange = 'border-radius';
      leftClipEl.style.transition = 'none';
      leftClipEl.style.borderTopLeftRadius = sidebarAnimPhase === 'closing' ? '26px' : '0px';
      leftClipEl.style.borderBottomLeftRadius = sidebarAnimPhase === 'closing' ? '26px' : '0px';
    }
    if (bgEl) {
      bgEl.style.willChange = 'transform, border-radius';
      bgEl.style.transition = 'none';
      bgEl.style.transform = `translate3d(${startBgDx}px, 0, 0)`;
      bgEl.style.borderTopRightRadius = sidebarAnimPhase === 'closing' ? '26px' : '0px';
      bgEl.style.borderBottomRightRadius = sidebarAnimPhase === 'closing' ? '26px' : '0px';
    }
    if (rightEl) {
      rightEl.style.willChange = 'transform';
      rightEl.style.transition = 'none';
      rightEl.style.transform = `translate3d(${startRightDx}px, 0, 0)`;
    }
    if (centerEl) {
      centerEl.style.willChange = 'transform';
      centerEl.style.transition = 'none';
      centerEl.style.transform = `translate3d(${startCenterDx}px, 0, 0)`;
    }
    if (floatEl) {
      floatEl.style.willChange = 'transform';
      floatEl.style.transition = 'none';
      floatEl.style.transform = `translate3d(${startCenterDx}px, 0, 0)`;
    }
    if (leftClipEl || bgEl || rightEl || centerEl || floatEl) {
      void (leftClipEl ?? bgEl ?? rightEl ?? centerEl ?? floatEl)!.offsetWidth;
      if (leftClipEl) {
        leftClipEl.style.transition = `border-top-left-radius ${DURATION_MS}ms ${EASE}, border-bottom-left-radius ${DURATION_MS}ms ${EASE}`;
        leftClipEl.style.borderTopLeftRadius = sidebarAnimPhase === 'opening' ? '26px' : '0px';
        leftClipEl.style.borderBottomLeftRadius = sidebarAnimPhase === 'opening' ? '26px' : '0px';
      }
      if (bgEl) {
        bgEl.style.transition = `transform ${DURATION_MS}ms ${EASE}, border-top-right-radius ${DURATION_MS}ms ${EASE}, border-bottom-right-radius ${DURATION_MS}ms ${EASE}`;
        bgEl.style.transform = `translate3d(${endBgDx}px, 0, 0)`;
        bgEl.style.borderTopRightRadius = sidebarAnimPhase === 'opening' ? '26px' : '0px';
        bgEl.style.borderBottomRightRadius = sidebarAnimPhase === 'opening' ? '26px' : '0px';
      }
      if (rightEl) {
        rightEl.style.transition = `transform ${DURATION_MS}ms ${EASE}`;
        rightEl.style.transform = `translate3d(${endRightDx}px, 0, 0)`;
      }
      if (centerEl) {
        centerEl.style.transition = `transform ${DURATION_MS}ms ${EASE}`;
        centerEl.style.transform = `translate3d(${endCenterDx}px, 0, 0)`;
      }
      if (floatEl) {
        floatEl.style.transition = `transform ${DURATION_MS}ms ${EASE}`;
        floatEl.style.transform = `translate3d(${endCenterDx}px, 0, 0)`;
      }
    }

    // 提交改走 transitionend：过渡真正跑完才提交 scale；定时器只做兜底（过渡被打断/事件丢失时才触发）
    let committed = false;
    const commitScale = () => {
      if (committed) return;
      committed = true;
      if (sidebarTimerRef.current !== null) {
        window.clearTimeout(sidebarTimerRef.current);
        sidebarTimerRef.current = null;
      }
      sidebarResizeOriginRef.current = null;
      setSidebarAnimPhase('idle');
      if (Math.abs(finalScale - scaleRef.current) >= 0.001) {
        scaleRef.current = finalScale;
        setScale(finalScale);
      } else {
        resizeControllerRef.current?.cancel();
      }
    };
    resizeControllerRef.current?.onFlipEnd(commitScale);
    sidebarTimerRef.current = window.setTimeout(commitScale, DURATION_MS + 120);

    return () => {
      if (sidebarTimerRef.current !== null) {
        window.clearTimeout(sidebarTimerRef.current);
        sidebarTimerRef.current = null;
      }
    };
  }, [sidebarAnimPhase, isWide, docxBlob, clearToolbarTransforms]);

  const handlePageBaseSize = useCallback(
    (baseWidth: number) => {
      basePageWidthRef.current = baseWidth;
      if (fitDoneForRef.current === docId) return;
      fitDoneForRef.current = docId;
      setScale(computeFitScale(baseWidth));
      setScaleReady(true);
    },
    [computeFitScale, docId],
  );

  const handleResetZoom = useCallback(() => {
    if (basePageWidthRef.current) {
      setScale(computeFitScale(basePageWidthRef.current));
    } else {
      setScale(1.2);
    }
  }, [computeFitScale]);

  const togglePaperInverted = useCallback(() => {
    setPaperInverted((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(PAPER_INVERT_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const jumpToPage = useCallback(
    (target: number, instant = false) => {
      const clamped = Math.min(Math.max(1, target), totalPages);
      setPageNumber(clamped);
      setJumpRequest({ page: clamped, seq: ++jumpSeqRef.current, instant });
    },
    [totalPages],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isWide) {
        if (thumbnailsOpen) {
          setThumbnailsOpen(false);
          return;
        }
        if (sidebarOpen) {
          setSidebarOpen(false);
          return;
        }
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') jumpToPage(pageNumber - 1);
      if (e.key === 'ArrowRight' || e.key === 'PageDown') jumpToPage(pageNumber + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isWide, sidebarOpen, thumbnailsOpen, jumpToPage, pageNumber]);

  const zoom = (direction: 1 | -1) =>
    setScale((s) => Math.round(Math.min(4, Math.max(0.4, s + direction * 0.2)) * 10) / 10);

  const handleSelectionComplete = useCallback(
    (page: number, canvas: HTMLCanvasElement, rect: CropRectCss) => {
      try {
        setCropError('');
        const image = cropCanvasRegion(canvas, rect, 2000);
        const thumb = cropCanvasRegion(canvas, rect, 320);
        setPendingSelection({ image, thumb, page });
        setSidebarOpenAnimated(true);
      } catch (e) {
        setCropError(e instanceof Error ? e.message : '选区裁剪失败，请重新框选');
      }
    },
    [setSidebarOpenAnimated],
  );

  const handleDocxSelectionComplete = useCallback(
    async (el: HTMLElement, rect: CropRectCss, extraCss?: string) => {
      try {
        setCropError('');
        const [image, thumb] = await Promise.all([
          cropDomElementRegion(el, rect, 2000, extraCss),
          cropDomElementRegion(el, rect, 320, extraCss),
        ]);
        setPendingSelection({ image, thumb, page: pageNumber });
        setSidebarOpenAnimated(true);
      } catch (e) {
        setCropError(e instanceof Error ? e.message : '选区裁剪失败，请重新框选');
      }
    },
    [pageNumber, setSidebarOpenAnimated],
  );

  // 裁剪错误提示 4 秒后自动收起(卸载时清理定时器)
  useEffect(() => {
    if (!cropError) return;
    const timer = window.setTimeout(() => setCropError(''), 4000);
    return () => window.clearTimeout(timer);
  }, [cropError]);

  if (openError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-500 dark:bg-rose-950/50 dark:text-rose-400">
          <IconAlert size={22} />
        </span>
        <p className="max-w-md text-sm text-slate-600 dark:text-slate-400">{openError}</p>
        <button
          type="button"
          onClick={handleBack}
          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950"
        >
          返回书库
        </button>
      </div>
    );
  }

  const sidebarOccupiesFlow = sidebarOpen && sidebarAnimPhase !== 'opening';

  return (
    <div
      ref={rootRef}
      className="relative flex h-full min-h-0 overflow-hidden bg-[#eef0f4] dark:bg-[#0b0d12]"
    >
      {/* 左侧:PDF/Word 沉浸阅读舞台 */}
      <div
        ref={pdfPaneRef}
        className="relative flex min-w-0 flex-1 flex-col bg-[#eef0f4] transition-colors duration-200 dark:bg-[#0b0d12]"
      >
        <ReaderToolbar
          title={doc?.name ?? '加载中…'}
          pageNumber={pageNumber}
          pageCount={totalPages}
          scale={scale}
          thumbnailsOpen={thumbnailsOpen}
          sidebarOpen={sidebarOpen}
          isWide={isWide}
          aiBusy={analysis.runPhase !== 'idle'}
          apiConfigured={apiConfigured}
          paperInverted={paperInverted}
          theme={theme}
          onBack={handleBack}
          onToggleThumbnails={() => setThumbnailsOpen((v) => !v)}
          onGoToPage={(page) => jumpToPage(page)}
          onZoom={zoom}
          onResetZoom={handleResetZoom}
          onTogglePaperInverted={togglePaperInverted}
          onToggleTheme={toggleTheme}
          onOpenSettings={onOpenSettings}
          onToggleSidebar={() => setSidebarOpenAnimated(!sidebarOpen)}
          headerLeftClipRef={toolbarLeftClipRef}
          headerBgRef={toolbarBgRef}
          centerGroupRef={toolbarCenterRef}
          rightGroupRef={toolbarRightRef}
        />

        {docxBlob !== null ? (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-8">
                  <div className="h-[72%] w-full max-w-xl rounded-xl bg-white/70 shadow-xs sm-shimmer dark:bg-white/[0.03]" />
                </div>
              }
            >
              <DocxViewer
                blob={docxBlob}
                scale={scale}
                scaleReady={scaleReady}
                totalPages={totalPages}
                pageNumber={pageNumber}
                initialScrollRatio={initialScrollRatio}
                jumpRequest={jumpRequest}
                paperInverted={paperInverted}
                tool={tool}
                scrollRef={scrollRef}
                resizeControllerRef={resizeControllerRef}
                outlineOpen={thumbnailsOpen}
                isWide={isWide}
                onPageChange={setPageNumber}
                onPageCountChange={setDocxPageCount}
                onPageBaseSize={handlePageBaseSize}
                onScrollRatioChange={handleScrollRatioChange}
                onInitialRestoreDone={handleInitialRestoreDone}
                onCloseOutline={() => setThumbnailsOpen(false)}
                onSelectionComplete={(el, rect, extraCss) =>
                  void handleDocxSelectionComplete(el, rect, extraCss)
                }
                onPinchCommit={setScale}
              />
            </Suspense>
            <FloatingToolbar tool={tool} onChange={setTool} containerRef={floatingToolbarRef} />
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {pdf && thumbnailsMounted && (
              <Suspense fallback={null}>
                <PageThumbnailSidebar
                  pdf={pdf}
                  totalPages={totalPages}
                  currentPage={pageNumber}
                  open={thumbnailsOpen}
                  isWide={isWide}
                  paperInverted={paperInverted}
                  onSelectPage={(page) => jumpToPage(page)}
                  onClose={() => setThumbnailsOpen(false)}
                />
              </Suspense>
            )}

            <div
              ref={viewportHostRef}
              className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
            >
              {pdf ? (
                <PdfCanvas
                  pdf={pdf}
                  totalPages={totalPages}
                  pageNumber={pageNumber}
                  jumpRequest={jumpRequest}
                  scale={scale}
                  scaleReady={scaleReady}
                  initialScrollRatio={initialScrollRatio}
                  paperInverted={paperInverted}
                  tool={tool}
                  scrollRef={scrollRef}
                  resizeControllerRef={resizeControllerRef}
                  onPageChange={setPageNumber}
                  onPageBaseSize={handlePageBaseSize}
                  onScrollRatioChange={handleScrollRatioChange}
                  onInitialRestoreDone={handleInitialRestoreDone}
                  onCurrentPageRendered={handleCurrentPageRendered}
                  onSelectionComplete={handleSelectionComplete}
                  onPinchCommit={setScale}
                />
              ) : passwordNeeded ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-xs text-slate-400 dark:text-slate-500">
                  <IconLock size={20} />
                  <span>文档受密码保护，请完成解锁</span>
                </div>
              ) : !entrySnapshot ? (
                <div className="flex flex-1 items-center justify-center p-8">
                  <div className="h-[72%] w-full max-w-xl rounded-xl bg-white/70 shadow-xs sm-shimmer dark:bg-white/[0.03]" />
                </div>
              ) : null}

              {/* 进场当前页快照层:跟随阅读器外壳 FLIP 等比放大,真实页面绘制完成后柔和淡出 */}
              {entrySnapshot && !passwordNeeded && (
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 z-10 flex flex-col items-center overflow-hidden bg-[#eef0f4] transition-opacity duration-200 ease-out dark:bg-[#0b0d12] ${
                    shouldFadeOutSnapshot ? 'opacity-0' : 'opacity-100'
                  }`}
                >
                  <img
                    src={entrySnapshot.dataUrl}
                    alt=""
                    decoding="sync"
                    draggable={false}
                    className="block shrink-0 rounded-[3px] bg-white shadow-[0_10px_36px_-6px_rgba(15,23,42,0.12),0_2px_6px_-1px_rgba(15,23,42,0.05)] ring-1 ring-black/[0.04] dark:bg-[#171b24] dark:shadow-[0_16px_48px_-8px_rgba(0,0,0,0.65)]"
                    style={
                      snapshotLayout
                        ? {
                            width: snapshotLayout.width,
                            height: snapshotLayout.height,
                            marginTop: snapshotLayout.top,
                            ...(paperInverted
                              ? { filter: 'invert(0.91) hue-rotate(180deg) contrast(0.96)' }
                              : {}),
                          }
                        : {
                            width: 'calc(100% - 48px)',
                            maxWidth: Math.round(entrySnapshot.baseWidth * 2.5),
                            minWidth: Math.round(entrySnapshot.baseWidth * 0.4),
                            aspectRatio: `${entrySnapshot.baseWidth} / ${entrySnapshot.baseHeight}`,
                            marginTop: 24,
                            ...(paperInverted
                              ? { filter: 'invert(0.91) hue-rotate(180deg) contrast(0.96)' }
                              : {}),
                          }
                    }
                  />
                </div>
              )}

              {pdf && (
                <FloatingToolbar tool={tool} onChange={setTool} containerRef={floatingToolbarRef} />
              )}
            </div>
          </div>
        )}

        {cropError && (
          <div
            role="alert"
            className="sm-float-enter absolute top-[calc(4rem+var(--safe-top))] left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-rose-200 bg-rose-50/95 px-4 py-2 text-xs font-medium text-rose-700 shadow-lg backdrop-blur-md dark:border-rose-900/60 dark:bg-rose-950/90 dark:text-rose-300"
          >
            <IconAlert size={14} />
            <span>裁剪失败：{cropError}</span>
          </div>
        )}
      </div>

      {/*
        右侧:AI 侧边栏
        - 宽屏(>=768px):动画期间挂在右侧绝对定位合成层做纯 GPU translate3d+opacity 过渡(零 width 布局回流，跑满显示器 120/144/240Hz)，
          静止展开态才进入普通 flex 文档流占位，单实例常驻绝不中断 AI 流;
        - 窄屏(<768px):右侧抽屉 + 轻量淡入遮罩,纯 translate3d 滑入滑出。
      */}
      <div
        aria-hidden={!sidebarOpen}
        style={
          isWide
            ? {
                width: 'clamp(320px, 36vw, 460px)',
                paddingTop: 'var(--safe-top)',
                paddingRight: 'calc(10px + var(--safe-right))',
                paddingBottom: 'calc(10px + var(--safe-bottom))',
                paddingLeft: '12px',
              }
            : undefined
        }
        className={
          isWide
            ? sidebarOccupiesFlow
              ? 'relative z-30 h-full shrink-0 overflow-hidden'
              : `pointer-events-none absolute top-0 right-0 bottom-0 z-30 overflow-hidden`
            : `fixed inset-0 z-30 transition-opacity duration-260 ease-out ${
                sidebarOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
              }`
        }
      >
        {/* 窄屏抽屉遮罩 */}
        {!isWide && (
          <div
            className="absolute inset-0 bg-slate-950/35"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* 侧栏主体容器:进出 100% 走 GPU Compositor 线程 translate3d + opacity，零重排 */}
        <div
          style={
            isWide
              ? {
                  width: '100%',
                  transform: sidebarOpen
                    ? 'translate3d(0, 0, 0)'
                    : 'translate3d(calc(100% + 16px), 0, 0)',
                  opacity: sidebarOpen ? 1 : 0,
                  transition:
                    'transform 320ms cubic-bezier(0.32, 0.72, 0, 1), opacity 240ms ease-out',
                }
              : undefined
          }
          className={
            isWide
              ? `h-full overflow-hidden rounded-2xl border border-slate-200/85 shadow-[0_8px_28px_-8px_rgba(15,23,42,0.1)] will-change-[transform,opacity] dark:border-white/[0.08] dark:shadow-[0_12px_36px_-8px_rgba(0,0,0,0.5)] ${
                  sidebarOpen ? 'pointer-events-auto' : 'pointer-events-none'
                }`
              : `absolute right-0 top-0 h-full w-[88%] max-w-[440px] bg-white pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform dark:bg-[#11141c] ${
                  sidebarOpen ? 'translate-x-0' : 'translate-x-full'
                }`
          }
        >
          <AiSidebar
            docId={docId}
            pdf={pdf}
            currentPage={pageNumber}
            analysis={analysis}
            apiConfigured={apiConfigured}
            selection={pendingSelection}
            onClearSelection={() => setPendingSelection(null)}
            onOpenSettings={onOpenSettings}
            onJumpToPage={(page) => jumpToPage(page)}
            onClose={isWide ? undefined : () => setSidebarOpen(false)}
          />
        </div>
      </div>

      <PasswordDialog
        open={passwordNeeded !== null}
        resetKey={passwordNeeded?.attempts ?? 0}
        title={`解锁「${doc?.name ?? '文档'}」`}
        description="输入密码后即可开始阅读；默认仅本次有效，勾选下方选项可保存在本机以便下次免输。"
        error={passwordNeeded?.wrong ? '密码不正确，请重新输入' : undefined}
        onCancel={handleBack}
        onSubmit={(pwd, remember) => {
          const blob = blobRef.current;
          if (blob) void tryOpen(blob, pwd, remember);
        }}
      />
    </div>
  );
}
