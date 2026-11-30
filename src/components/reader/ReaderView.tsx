import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getDocument, getPdfBlob, saveDocumentPassword } from '../../db/documentRepo';
import { classifyPdfOpenError, openPdfFromBlob, PdfPasswordError } from '../../lib/pdf/render';
import { cropCanvasRegion, cropDomElementRegion } from '../../lib/pdf/crop';
import { isDocxFile } from '../../lib/docx/isDocx';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useTheme } from '../../hooks/useTheme';
import { useFullBookAnalysis } from '../../hooks/useFullBookAnalysis';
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
  apiConfigured: boolean;
  onBack: () => void;
  onOpenSettings: () => void;
}

export default function ReaderView({
  docId,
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
  const [jumpRequest, setJumpRequest] = useState<JumpRequest | null>(null);
  const [scale, setScale] = useState(1.2);
  const [scaleReady, setScaleReady] = useState(false);
  const [pinchRatio, setPinchRatio] = useState<number | null>(null);
  const [sidebarAnim, setSidebarAnim] = useState<{
    ratio: number;
    dx: number;
    origin: string;
  } | null>(null);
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
  const basePageWidthRef = useRef<number | null>(null);
  const fitDoneForRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const jumpSeqRef = useRef(0);
  const pdfInstanceRef = useRef<PDFDocumentProxy | null>(null);
  const blobRef = useRef<Blob | null>(null);
  /** 递增序号守卫:隔离 StrictMode 双调用、快速切文档及并发密码重试,过期的异步结果一律立即销毁 */
  const openSeqRef = useRef(0);
  const positionRestoredRef = useRef(false);
  const latestScrollRatioRef = useRef(initialScrollRatio ?? 0);
  const latestPageRef = useRef(pageNumber);
  latestPageRef.current = pageNumber;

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
          await saveDocumentPassword(docId, password);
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

  useEffect(() => {
    let cancelled = false;
    const seq = ++openSeqRef.current;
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
    setPendingSelection(null);
    basePageWidthRef.current = null;
    fitDoneForRef.current = null;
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
          setDocxBlob(record.blob);
          return;
        }
        const opened = await openPdfFromBlob(record.blob, docRecord?.password);
        if (cancelled || seq !== openSeqRef.current) {
          await opened.loadingTask.destroy().catch(() => undefined);
          return;
        }
        pdfInstanceRef.current = opened;
        restoreSavedPage(opened.numPages);
        setPdf(opened);
      } catch (e) {
        if (cancelled || seq !== openSeqRef.current) return;
        if (e instanceof PdfPasswordError) {
          setPasswordNeeded({ wrong: e.wrongPassword, attempts: 0 });
          return;
        }
        setOpenError(classifyPdfOpenError(e));
      }
    })();
    return () => {
      cancelled = true;
      openSeqRef.current += 1;
      pdfInstanceRef.current?.loadingTask.destroy().catch(() => undefined);
      pdfInstanceRef.current = null;
    };
  }, [docId, destroyCurrentPdf, restoreSavedPage]);

  // 持久化当前阅读页码与精确位置(兼容 PDF 与 DOCX;且在退出/切文档前立即落盘)
  useEffect(() => {
    persistCurrentPosition();
  }, [pageNumber, persistCurrentPosition]);

  useEffect(() => {
    return () => {
      persistCurrentPosition();
    };
  }, [persistCurrentPosition]);

  const computeFitScale = useCallback((baseWidth: number) => {
    const available = (pdfPaneRef.current?.clientWidth ?? 800) - 48;
    const fit = available / baseWidth;
    return Math.round(Math.min(Math.max(fit, 0.4), 2.5) * 100) / 100;
  }, []);

  const prevSidebarOpenRef = useRef(sidebarOpen);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // 宽屏展开/收起 AI 侧栏时 0ms 同步启动纯 GPU 平滑缩放+水平居中位移,
  // 缩放原点精确锁定在当前视口正中央(scrollTop + clientHeight/2),杜绝跳页与落地瞬移!
  useEffect(() => {
    if (prevSidebarOpenRef.current === sidebarOpen) return;
    prevSidebarOpenRef.current = sidebarOpen;
    if (!isWide || !scaleReady || !basePageWidthRef.current) return;

    const baseWidth = basePageWidthRef.current;
    const vw = window.innerWidth || 1024;
    const sidebarW = Math.min(460, Math.max(320, vw * 0.36));
    const targetPaneW = sidebarOpen ? Math.max(280, vw - sidebarW) : vw;
    const nextFit =
      Math.round(Math.min(Math.max((targetPaneW - 48) / baseWidth, 0.4), 2.5) * 100) / 100;
    const curScale = scaleRef.current;

    if (Math.abs(nextFit - curScale) < 0.02) return;

    const el = scrollRef.current;
    // 原点 X 用 50% 自动跟随容器实时中心(彻底消除收起侧栏扩宽时的横向偏移跳变);原点 Y 对齐当前滚动顶边
    const originY = el ? Math.round(Math.max(24, el.scrollTop)) : 24;
    const origin = `50% ${originY}px`;
    const targetDx =
      sidebarOpen && el ? Math.round(Math.min(0, (targetPaneW - el.scrollWidth) / 2)) : 0;

    setSidebarAnim({ ratio: 1, dx: 0, origin });
    let timer: number | null = null;
    const raf = requestAnimationFrame(() => {
      setSidebarAnim({ ratio: nextFit / curScale, dx: targetDx, origin });
      timer = window.setTimeout(() => {
        setSidebarAnim(null);
        setScale(nextFit);
      }, 370);
    });
    return () => {
      cancelAnimationFrame(raf);
      if (timer !== null) window.clearTimeout(timer);
      setSidebarAnim(null);
    };
  }, [sidebarOpen, isWide, scaleReady]);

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

  const totalPages = docxPageCount ?? doc?.pageCount ?? pdf?.numPages ?? 1;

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
        setSidebarOpen(true);
      } catch (e) {
        setCropError(e instanceof Error ? e.message : '选区裁剪失败，请重新框选');
      }
    },
    [],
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
        setSidebarOpen(true);
      } catch (e) {
        setCropError(e instanceof Error ? e.message : '选区裁剪失败，请重新框选');
      }
    },
    [pageNumber],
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
          onClick={onBack}
          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950"
        >
          返回书库
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-[#eef0f4] dark:bg-[#0b0d12]">
      {/* 左侧:PDF/Word 沉浸阅读舞台(AI 侧栏平滑展开/收起时同步平滑收缩/伸展) */}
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
          aiBusy={analysis.runPhase !== 'idle'}
          apiConfigured={apiConfigured}
          paperInverted={paperInverted}
          theme={theme}
          onBack={onBack}
          onToggleThumbnails={() => setThumbnailsOpen((v) => !v)}
          onGoToPage={(page) => jumpToPage(page)}
          onZoom={zoom}
          onResetZoom={handleResetZoom}
          onTogglePaperInverted={togglePaperInverted}
          onToggleTheme={toggleTheme}
          onOpenSettings={onOpenSettings}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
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
                onPinchPreview={setPinchRatio}
                onPinchCommit={(ratio) => {
                  setPinchRatio(null);
                  setScale((s) => Math.round(Math.min(3, Math.max(0.4, s * ratio)) * 100) / 100);
                }}
                previewScale={
                  pinchRatio === null
                    ? null
                    : Math.min(3 / scale, Math.max(0.4 / scale, pinchRatio))
                }
                smoothAnim={pinchRatio === null ? sidebarAnim : null}
              />
            </Suspense>
            <FloatingToolbar tool={tool} onChange={setTool} />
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

          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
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
                onPageChange={setPageNumber}
                onPageBaseSize={handlePageBaseSize}
                onScrollRatioChange={handleScrollRatioChange}
                onInitialRestoreDone={handleInitialRestoreDone}
                onSelectionComplete={handleSelectionComplete}
                onPinchPreview={setPinchRatio}
                onPinchCommit={(ratio) => {
                  setPinchRatio(null);
                  setScale((s) => Math.round(Math.min(4, Math.max(0.4, s * ratio)) * 100) / 100);
                }}
                previewScale={
                  pinchRatio === null
                    ? null
                    : Math.min(4 / scale, Math.max(0.4 / scale, pinchRatio))
                }
                smoothAnim={pinchRatio === null ? sidebarAnim : null}
              />
            ) : passwordNeeded ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-xs text-slate-400 dark:text-slate-500">
                <IconLock size={20} />
                <span>文档受密码保护，请完成解锁</span>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8">
                <div className="h-[72%] w-full max-w-xl rounded-xl bg-white/70 shadow-xs sm-shimmer dark:bg-white/[0.03]" />
              </div>
            )}

            {pdf && <FloatingToolbar tool={tool} onChange={setTool} />}
          </div>
        </div>
        )}

        {cropError && (
          <div
            role="alert"
            className="sm-float-enter absolute top-16 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-rose-200 bg-rose-50/95 px-4 py-2 text-xs font-medium text-rose-700 shadow-lg backdrop-blur-md dark:border-rose-900/60 dark:bg-rose-950/90 dark:text-rose-300"
          >
            <IconAlert size={14} />
            <span>裁剪失败：{cropError}</span>
          </div>
        )}
      </div>

      {/*
        右侧:AI 侧边栏
        - 宽屏(>=768px):无 min-width 冲突的单值 width 过渡(0px ↔ clamp(320px, 36vw, 460px)),
          展开与收起双向 100% 连贯流畅,同时左侧 PDF/DOCX 区域同步平滑收缩/伸展并自动重算缩放;
          外层带留白间距与圆角浮卡边框,与左侧文档清晰呼吸隔离;宽屏隐藏内部多余 × 按钮;
        - 窄屏(<768px):右侧抽屉 + 轻量淡入遮罩,纯 translate3d 滑入滑出;
        - 单实例常挂载,折叠/旋转屏幕绝不卸载组件,AI 流永不中断。
      */}
      <div
        aria-hidden={!sidebarOpen}
        style={
          isWide
            ? {
                width: sidebarOpen ? 'clamp(320px, 36vw, 460px)' : '0px',
                padding: sidebarOpen ? '10px 10px 10px 12px' : '10px 0px 10px 0px',
                transition:
                  'width 360ms cubic-bezier(0.32, 0.72, 0, 1), padding 360ms cubic-bezier(0.32, 0.72, 0, 1)',
              }
            : undefined
        }
        className={
          isWide
            ? `relative h-full shrink-0 overflow-hidden ${sidebarOpen ? '' : 'pointer-events-none'}`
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

        {/* 侧栏主体容器:宽屏固定内宽防动画中途文字挤压折行,进出纯 GPU translate3d + opacity 丝滑联动 */}
        <div
          style={
            isWide
              ? {
                  width: 'clamp(298px, calc(36vw - 22px), 438px)',
                }
              : undefined
          }
          className={
            isWide
              ? `h-full overflow-hidden rounded-2xl border border-slate-200/85 shadow-[0_8px_28px_-8px_rgba(15,23,42,0.1)] transition-[transform,opacity] duration-360 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform dark:border-white/[0.08] dark:shadow-[0_12px_36px_-8px_rgba(0,0,0,0.5)] ${
                  sidebarOpen ? 'translate-x-0 opacity-100' : 'translate-x-8 opacity-0'
                }`
              : `absolute right-0 top-0 h-full w-[88%] max-w-[440px] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform ${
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
        onCancel={onBack}
        onSubmit={(pwd, remember) => {
          const blob = blobRef.current;
          if (blob) void tryOpen(blob, pwd, remember);
        }}
      />
    </div>
  );
}
