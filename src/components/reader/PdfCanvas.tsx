import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { IconAlert, IconRefresh } from '../common/Icons';
import { useZoomableViewport, type LiveResizeController } from '../../hooks/useZoomableViewport';
import SelectionLayer, { type CropRectCss, type SelectionTool } from './SelectionLayer';
import AnnotationOverlay, { type PendingInkStroke } from './AnnotationOverlay';
import type { Annotation, AnnotationPoint } from '../../types/database';
import {
  addAnnotation,
  addAnnotationsBatch,
  applyEraseDiff,
  getAnnotationsByPages,
  DEFAULT_ERASER_SIZE,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_INK_COLOR,
  DEFAULT_INK_STROKE_WIDTH,
  type AnnotationDraft,
  type EraseDiffPayload,
} from '../../db/annotationRepo';
import { generateId } from '../../lib/id';
import {
  clampPageRect,
  clampPageValue,
  clipSegmentToRect,
  cssToPage,
  eraseHighlightRectsBySegment,
  erasePolylineBySegment,
} from '../../lib/pdf/coords';

/** 共享空数组常量:避免无批注页面每次渲染创建新 [] 引用破坏 PdfPageItem 的 React.memo */
const EMPTY_ANNOTATIONS: Annotation[] = [];
/** 跨页手写采样最小间距(CSS 像素) */
const INK_SAMPLE_MIN_PX = 2.5;

export interface JumpRequest {
  page: number;
  seq: number;
  instant?: boolean;
}

interface PdfCanvasProps {
  pdf: PDFDocumentProxy;
  docId: string;
  totalPages: number;
  pageNumber: number;
  jumpRequest: JumpRequest | null;
  scale: number;
  /** 首屏适配宽度计算完成后置为 true,避免刚打开时以默认 1.2 缩放白白渲染一遍再立即取消重绘 */
  scaleReady?: boolean;
  /** 上次退出时的精确滚动进度(0~1),首帧绘制前静默还原,消除第 1 页残影 */
  initialScrollRatio?: number | null;
  /** 护眼深色纸张滤镜(仅作用于 CSS 呈现层,不影响底层 canvas 像素裁剪) */
  paperInverted?: boolean;
  tool: SelectionTool;
  /** 当前高亮颜色 / 墨迹颜色 / 墨迹线宽 / 橡皮擦直径 */
  highlightColor?: string;
  inkColor?: string;
  inkStrokeWidth?: number;
  eraserSize?: number;
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  resizeControllerRef?: MutableRefObject<LiveResizeController | null>;
  /** 批注列表跳转闪烁目标 */
  flashId?: string | null;
  flashPage?: number | null;
  flashSeq?: number;
  onPageChange: (page: number) => void;
  onPageBaseSize?: (baseWidth: number) => void;
  onScrollRatioChange?: (ratio: number) => void;
  onInitialRestoreDone?: () => void;
  /** 首屏目标页实际绘制上屏后回调,用于平滑淡出进场快照 */
  onCurrentPageRendered?: () => void;
  onSelectionComplete: (page: number, canvas: HTMLCanvasElement, rect: CropRectCss) => void;
  onPinchCommit: (nextScale: number) => void;
  /** 浏览模式点按已有批注(打开改色/笔记/删除菜单) */
  onTapAnnotation: (ann: Annotation, clientX: number, clientY: number) => void;
  /** 上报某页的 pdfjs 旋转角(page.rotate,0/90/180/270) */
  onPageRotation?: (pageNum: number, rotation: number) => void;
}

interface PageBaseSize {
  width: number;
  height: number;
}

interface PdfPageItemProps {
  pdf: PDFDocumentProxy;
  docId: string;
  pageNum: number;
  scale: number;
  baseSize: PageBaseSize;
  shouldRender: boolean;
  isCurrentPage: boolean;
  paperInverted: boolean;
  tool: SelectionTool;
  highlightColor: string;
  inkColor: string;
  inkStrokeWidth: number;
  /** 本页批注(基准视口坐标,已按 createdAt 升序) */
  annotations: Annotation[];
  /** 跨页橡皮擦拖动/提交期间的本页覆盖列表 */
  erasingOverride?: Annotation[] | null;
  /** 正在本页实时书写的墨迹段 */
  liveInkSegments?: AnnotationPoint[][];
  /** 已抬笔但尚未从 IndexedDB 回流的本页乐观墨迹 */
  pendingInkStrokes?: PendingInkStroke[];
  /** 本页已旋转(rotation !== 0):批注手势全部禁用 */
  rotated: boolean;
  flashId?: string | null;
  flashSeq?: number;
  onPageMeasured: (pageNum: number, size: PageBaseSize) => void;
  onPageRendered: (pageNum: number) => void;
  onPageRotation: (pageNum: number, rotation: number) => void;
  onSelectionComplete: (pageNum: number, canvas: HTMLCanvasElement, rect: CropRectCss) => void;
  /** 高亮批注草稿完成:由 PdfCanvas 落库 */
  onAnnotationDraft: (draft: AnnotationDraft) => void;
  onTapAnnotation: (ann: Annotation, clientX: number, clientY: number) => void;
}

/**
 * 单页虚拟化画布项:
 *  - 仅在进入可视缓冲区(shouldRender=true)时挂载并渲染 canvas;
 *  - 滑出视野较远时卸载并清零画布尺寸,确保百页 PDF 在安卓平板上低显存、零 OOM。
 */
const PdfPageItem = memo(function PdfPageItem({
  pdf,
  docId,
  pageNum,
  scale,
  baseSize,
  shouldRender,
  isCurrentPage,
  paperInverted,
  tool,
  highlightColor,
  inkColor,
  inkStrokeWidth,
  annotations,
  erasingOverride,
  liveInkSegments,
  pendingInkStrokes,
  rotated,
  flashId,
  flashSeq,
  onPageMeasured,
  onPageRendered,
  onPageRotation,
  onSelectionComplete,
  onAnnotationDraft,
  onTapAnnotation,
}: PdfPageItemProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  /** 递增序号守卫：防止快速连续缩放时 await getPage() 期间并发进入第二次 render() 冲突 */
  const renderSeqRef = useRef(0);
  const isCurrentPageRef = useRef(isCurrentPage);
  isCurrentPageRef.current = isCurrentPage;
  const measuredCbRef = useRef(onPageMeasured);
  measuredCbRef.current = onPageMeasured;
  const renderedCbRef = useRef(onPageRendered);
  renderedCbRef.current = onPageRendered;
  const rotationCbRef = useRef(onPageRotation);
  rotationCbRef.current = onPageRotation;
  const annotationDraftCbRef = useRef(onAnnotationDraft);
  annotationDraftCbRef.current = onAnnotationDraft;
  const [renderError, setRenderError] = useState('');
  const [retrySeq, setRetrySeq] = useState(0);

  const widthPx = Math.max(120, Math.round(baseSize.width * scale));
  const heightPx = Math.max(120, Math.round(baseSize.height * scale));

  // 离开渲染窗口或卸载时主动清零画布尺寸,立即回收 GPU/显存位图
  useEffect(() => {
    if (shouldRender) return;
    renderSeqRef.current += 1;
    renderTaskRef.current?.cancel();
    renderTaskRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [shouldRender]);

  useEffect(() => {
    return () => {
      renderSeqRef.current += 1;
      renderTaskRef.current?.cancel();
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (!shouldRender) return;
    const seq = ++renderSeqRef.current;
    let cancelled = false;
    const isStale = () => cancelled || seq !== renderSeqRef.current;
    setRenderError('');

    const render = async () => {
      const canvas = canvasRef.current;
      if (!canvas || isStale()) return;

      const prevTask = renderTaskRef.current;
      if (prevTask) {
        prevTask.cancel();
        await prevTask.promise.catch(() => undefined);
        if (renderTaskRef.current === prevTask) {
          renderTaskRef.current = null;
        }
      }
      if (isStale()) return;

      let page: PDFPageProxy | null = null;
      let task: RenderTask | null = null;
      try {
        page = await pdf.getPage(pageNum);
        if (isStale()) return;

        // 上报 pdfjs 旋转角(v1 只支持 rotation === 0 的页,旋转页禁用批注)
        rotationCbRef.current(pageNum, page.rotate ?? 0);

        const baseViewport = page.getViewport({ scale: 1 });
        measuredCbRef.current(pageNum, {
          width: baseViewport.width,
          height: baseViewport.height,
        });

        const viewport = page.getViewport({ scale });
        // 高倍缩放时自适应限制 DPR 上限,防止安卓平板生成超大位图阻塞 GPU 上传
        const maxDpr = scale > 1.8 ? 1.5 : 2;
        const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
        const targetW = Math.round(viewport.width * dpr);
        const targetH = Math.round(viewport.height * dpr);
        const hasExistingBitmap = canvas.width > 0 && canvas.height > 0;

        if (!hasExistingBitmap) {
          // 首次渲染直接绘制到主画布,省去离屏纹理分配与 drawImage 拷贝开销
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('无法获取 2D 画布上下文');
          task = page.render({
            canvas,
            canvasContext: ctx,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          renderTaskRef.current = task;
          await task.promise;
        } else {
          // 已有位图(缩放重绘):启用离屏双缓冲原子替换,彻底消除白屏跳闪
          const offscreen = document.createElement('canvas');
          offscreen.width = targetW;
          offscreen.height = targetH;
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) {
            offscreen.width = 0;
            offscreen.height = 0;
            throw new Error('无法获取 2D 画布上下文');
          }

          try {
            task = page.render({
              canvas: offscreen,
              canvasContext: offCtx,
              viewport,
              transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            });
            renderTaskRef.current = task;
            await task.promise;
            if (!isStale() && canvasRef.current === canvas) {
              canvas.width = targetW;
              canvas.height = targetH;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.clearRect(0, 0, targetW, targetH);
                ctx.drawImage(offscreen, 0, 0);
              }
            }
          } finally {
            offscreen.width = 0;
            offscreen.height = 0;
          }
        }
        if (!isStale()) {
          renderedCbRef.current(pageNum);
        }
      } catch (e) {
        if (!isStale() && (e as Error)?.name !== 'RenderingCancelledException') {
          setRenderError(e instanceof Error ? e.message : '页面渲染失败，请重试');
          renderedCbRef.current(pageNum);
        }
      } finally {
        if (task && renderTaskRef.current === task) {
          renderTaskRef.current = null;
        }
        page?.cleanup();
      }
    };

    // 当前页立即高优渲染,相邻预缓存页顺延 45ms,避免抢占 PDF Worker 导致首屏卡顿
    if (isCurrentPageRef.current) {
      void render();
      return () => {
        cancelled = true;
        renderTaskRef.current?.cancel();
      };
    }

    const timer = window.setTimeout(() => {
      if (!isStale()) void render();
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      renderTaskRef.current?.cancel();
    };
  }, [pdf, pageNum, scale, shouldRender, retrySeq]);

  const handleSelect = useCallback(
    (rect: CropRectCss) => {
      const canvas = canvasRef.current;
      if (!canvas || canvas.width === 0 || canvas.height === 0) return;
      onSelectionComplete(pageNum, canvas, rect);
    },
    [onSelectionComplete, pageNum],
  );

  /** 高亮完成:CSS 矩形 → 钳制后的基准视口坐标草稿,交给 PdfCanvas 落库 */
  const handleHighlight = useCallback(
    (rect: CropRectCss) => {
      if (rotated) return;
      const clamped = clampPageRect(
        {
          x: cssToPage(rect.x, scale),
          y: cssToPage(rect.y, scale),
          w: cssToPage(rect.w, scale),
          h: cssToPage(rect.h, scale),
        },
        baseSize.width,
        baseSize.height,
      );
      if (clamped.w <= 0 || clamped.h <= 0) return;
      annotationDraftCbRef.current({
        docId,
        page: pageNum,
        type: 'highlight',
        color: highlightColor,
        rects: [clamped],
        pageWidth: baseSize.width,
        pageHeight: baseSize.height,
      });
    },
    [rotated, docId, pageNum, scale, baseSize, highlightColor],
  );

  return (
    <div
      className="relative shrink-0 bg-white shadow-[0_10px_36px_-6px_rgba(15,23,42,0.12),0_2px_6px_-1px_rgba(15,23,42,0.05)] ring-1 ring-black/[0.06] group-first/page:rounded-t-[3px] group-last/page:rounded-b-[3px] dark:bg-[#171b24] dark:shadow-[0_16px_48px_-8px_rgba(0,0,0,0.65)] dark:ring-white/[0.08]"
      style={{ width: widthPx, height: heightPx }}
    >
      {shouldRender ? (
        <>
          <canvas
            ref={canvasRef}
            className="block h-full w-full bg-white transition-[filter] duration-250 group-first/page:rounded-t-[3px] group-last/page:rounded-b-[3px]"
            style={
              paperInverted
                ? { filter: 'invert(0.91) hue-rotate(180deg) contrast(0.96)' }
                : undefined
            }
            draggable={false}
          />
          <SelectionLayer
            tool={tool}
            onSelectionComplete={handleSelect}
            onAnnotationComplete={handleHighlight}
            highlightColor={highlightColor}
            highlightDisabled={rotated}
          />
          <AnnotationOverlay
            annotations={annotations}
            erasingOverride={erasingOverride}
            liveInkSegments={liveInkSegments}
            pendingInkStrokes={pendingInkStrokes}
            scale={scale}
            baseSize={baseSize}
            paperInverted={paperInverted}
            rotated={rotated}
            tool={tool}
            inkColor={inkColor}
            inkStrokeWidth={inkStrokeWidth}
            flashId={flashId}
            flashSeq={flashSeq}
            onTapAnnotation={onTapAnnotation}
          />
          {renderError && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 rounded-[3px] bg-white/92 p-6 text-center backdrop-blur-xs dark:bg-[#14171f]/92">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-rose-50 text-rose-500 dark:bg-rose-950/60 dark:text-rose-400">
                <IconAlert size={20} />
              </span>
              <p className="max-w-xs text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                第 {pageNum} 页渲染失败：{renderError}
              </p>
              <button
                type="button"
                onClick={() => setRetrySeq((n) => n + 1)}
                className="flex items-center gap-1.5 rounded-full bg-slate-900 px-4 py-1.5 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-95 dark:bg-white dark:text-slate-950"
              >
                <IconRefresh size={13} />
                <span>重新渲染</span>
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="flex h-full w-full items-center justify-center rounded-[3px] bg-white/80 text-xs tabular-nums text-slate-300 dark:bg-[#171b24] dark:text-slate-600">
          {pageNum}
        </div>
      )}
    </div>
  );
});

/**
 * 丝滑连续上下滚动 PDF 视图:
 *  - 原生惯性滚动(touch-action: pan-x pan-y + -webkit-overflow-scrolling: touch),60/120fps 跟手;
 *  - IntersectionObserver 按需窗口渲染可见页 ±2,兼顾流畅度与平板内存安全;
 *  - 实时 scroll-spy 同步当前页码与左侧 PPT 缩略图高亮;
 *  - 双指捏合缩放预览 + 任意可见页直接框选/套索/触控笔圈选提问。
 */
export default function PdfCanvas({
  pdf,
  docId,
  totalPages,
  pageNumber,
  jumpRequest,
  scale,
  scaleReady = true,
  initialScrollRatio = null,
  paperInverted = false,
  tool,
  highlightColor = DEFAULT_HIGHLIGHT_COLOR,
  inkColor = DEFAULT_INK_COLOR,
  inkStrokeWidth = DEFAULT_INK_STROKE_WIDTH,
  eraserSize = DEFAULT_ERASER_SIZE,
  scrollRef,
  resizeControllerRef,
  flashId = null,
  flashPage = null,
  flashSeq = 0,
  onPageChange,
  onPageBaseSize,
  onScrollRatioChange,
  onInitialRestoreDone,
  onCurrentPageRendered,
  onSelectionComplete,
  onPinchCommit,
  onTapAnnotation,
  onPageRotation,
}: PdfCanvasProps) {
  const [defaultBaseSize, setDefaultBaseSize] = useState<PageBaseSize>({ width: 612, height: 792 });
  const [pageSizes, setPageSizes] = useState<Record<number, PageBaseSize>>({});
  const [nearPages, setNearPages] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [restored, setRestored] = useState(false);
  const [renderedPages, setRenderedPages] = useState<Set<number>>(() => new Set());
  const [firstPaintDone, setFirstPaintDone] = useState(false);
  /** 各页 pdfjs 旋转角(page.rotate),用于禁用旋转页批注 */
  const [pageRotations, setPageRotations] = useState<Record<number, number>>({});
  const pageRotationsRef = useRef<Record<number, number>>({});
  const onPageRotationRef = useRef(onPageRotation);
  onPageRotationRef.current = onPageRotation;

  const slotRefs = useRef(new Map<number, HTMLDivElement>());
  const reportedSizeForRef = useRef<string | null>(null);
  const initialRestoredRef = useRef(false);
  const firstPaintNotifiedRef = useRef(false);
  const pageBaseSizeCbRef = useRef(onPageBaseSize);
  pageBaseSizeCbRef.current = onPageBaseSize;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onScrollRatioChangeRef = useRef(onScrollRatioChange);
  onScrollRatioChangeRef.current = onScrollRatioChange;
  const onInitialRestoreDoneRef = useRef(onInitialRestoreDone);
  onInitialRestoreDoneRef.current = onInitialRestoreDone;
  const onCurrentPageRenderedRef = useRef(onCurrentPageRendered);
  onCurrentPageRenderedRef.current = onCurrentPageRendered;
  const pageNumberRef = useRef(pageNumber);
  pageNumberRef.current = pageNumber;
  const programmaticScrollUntilRef = useRef(0);
  const scrollRafRef = useRef(0);
  const totalPagesRef = useRef(totalPages);
  totalPagesRef.current = totalPages;

  const {
    stageRef,
    captureViewportSnap,
    isPinchingOrAnimating,
  } = useZoomableViewport({
    scrollRef,
    scale,
    minScale: 0.4,
    maxScale: 4,
    tool,
    resizeControllerRef,
    programmaticScrollUntilRef,
    onPinchCommit,
  });

  const pages = useMemo(
    () => Array.from({ length: Math.max(0, totalPages) }, (_, i) => i + 1),
    [totalPages],
  );

  // 打开新 PDF 时读取第 1 页基准尺寸(供全局适配宽度与占位高度计算),并重置近视窗集合
  useEffect(() => {
    let cancelled = false;
    initialRestoredRef.current = false;
    firstPaintNotifiedRef.current = false;
    setRestored(false);
    setFirstPaintDone(false);
    setRenderedPages(new Set());
    setPageSizes({});
    setPageRotations({});
    pageRotationsRef.current = {};
    setNearPages(new Set([1, 2, 3]));
    pdf
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const rot = page.rotate ?? 0;
        pageRotationsRef.current = { 1: rot };
        setPageRotations({ 1: rot });
        onPageRotationRef.current?.(1, rot);
        const vp = page.getViewport({ scale: 1 });
        const size = { width: vp.width, height: vp.height };
        setDefaultBaseSize(size);
        setPageSizes({ 1: size });
        if (reportedSizeForRef.current !== pdf.fingerprints?.[0]) {
          reportedSizeForRef.current = pdf.fingerprints?.[0] ?? 'unknown';
          pageBaseSizeCbRef.current?.(vp.width);
        }
        page.cleanup();
      })
      .catch(() => {
        if (!cancelled) {
          pageBaseSizeCbRef.current?.(612);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pdf]);

  // 记录各页实际尺寸(兼容混排横竖版 PDF)
  const handlePageMeasured = useCallback((pageNum: number, size: PageBaseSize) => {
    setPageSizes((prev) => {
      const existing = prev[pageNum];
      if (
        existing &&
        Math.abs(existing.width - size.width) < 1 &&
        Math.abs(existing.height - size.height) < 1
      ) {
        return prev;
      }
      return { ...prev, [pageNum]: size };
    });
  }, []);

  const handlePageRendered = useCallback((pageNum: number) => {
    setRenderedPages((prev) => {
      if (prev.has(pageNum)) return prev;
      const next = new Set(prev);
      next.add(pageNum);
      return next;
    });
  }, []);

  const handlePageRotation = useCallback((pageNum: number, rotation: number) => {
    pageRotationsRef.current = { ...pageRotationsRef.current, [pageNum]: rotation };
    setPageRotations((prev) => {
      if (prev[pageNum] === rotation) return prev;
      return { ...prev, [pageNum]: rotation };
    });
    onPageRotationRef.current?.(pageNum, rotation);
  }, []);

  // 批注只加载可见页(nearPages + 当前页 ±1),不可见页卸载 overlay,不一次性读整篇文档
  const visiblePages = useMemo(() => {
    const s = new Set<number>(nearPages);
    s.add(pageNumber);
    if (pageNumber > 1) s.add(pageNumber - 1);
    if (pageNumber < totalPages) s.add(pageNumber + 1);
    return [...s].sort((a, b) => a - b);
  }, [nearPages, pageNumber, totalPages]);
  const visiblePagesKey = visiblePages.join(',');
  const visibleAnnotations = useLiveQuery(
    () => getAnnotationsByPages(docId, visiblePages),
    [docId, visiblePagesKey],
  );
  const annotationsByPage = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const a of visibleAnnotations ?? []) {
      const list = map.get(a.page);
      if (list) list.push(a);
      else map.set(a.page, [a]);
    }
    for (const list of map.values()) {
      list.sort((x, y) => x.createdAt - y.createdAt);
    }
    return map;
  }, [visibleAnnotations]);

  /** 批注草稿落库:旋转页直接丢弃(防御手势在状态同步前漏进来) */
  const handleAnnotationDraft = useCallback((draft: AnnotationDraft) => {
    if ((pageRotationsRef.current[draft.page] ?? 0) !== 0) return;
    void addAnnotation(draft).catch((err) => {
      console.error('[SlideMind] 保存批注失败:', err);
    });
  }, []);

  /* ==================== 舞台级跨页手写 & 跨页橡皮擦 ==================== */
  const stageGestureLayerRef = useRef<HTMLDivElement | null>(null);
  const stagePointerIdRef = useRef<number | null>(null);
  const prevClientRef = useRef<AnnotationPoint | null>(null);

  // 跨页手写实时分段 + 乐观缓冲(抬笔 0 闪烁)
  const liveInkByPageRef = useRef<Map<number, AnnotationPoint[][]>>(new Map());
  const liveInkRafRef = useRef(0);
  const [liveInkByPage, setLiveInkByPage] = useState<Map<number, AnnotationPoint[][]> | null>(null);
  const [pendingInkByPage, setPendingInkByPage] = useState<Map<number, PendingInkStroke[]>>(
    () => new Map(),
  );

  // 跨页橡皮懒拷贝工作集 + 圆形光标
  const eraseOrigByPageRef = useRef<Map<number, Annotation[]>>(new Map());
  const eraseWorkByPageRef = useRef<Map<number, Annotation[]>>(new Map());
  const eraseChangedPagesRef = useRef<Set<number>>(new Set());
  const eraseCommittingRef = useRef(false);
  const eraseRafRef = useRef(0);
  const [erasingByPage, setErasingByPage] = useState<Map<number, Annotation[]> | null>(null);
  const [eraserCursor, setEraserCursor] = useState<{ x: number; y: number } | null>(null);

  // 清理已从 IndexedDB 回流的乐观墨迹 & 结束橡皮提交态
  useEffect(() => {
    const arrivedIds = new Set((visibleAnnotations ?? []).map((a) => a.id));
    setPendingInkByPage((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map<number, PendingInkStroke[]>();
      for (const [p, list] of prev.entries()) {
        const rest = list.filter((s) => !arrivedIds.has(s.id));
        if (rest.length !== list.length) changed = true;
        if (rest.length > 0) next.set(p, rest);
      }
      return changed ? next : prev;
    });
    if (eraseCommittingRef.current) {
      eraseCommittingRef.current = false;
      setErasingByPage(null);
    }
  }, [visibleAnnotations]);

  // 切换工具或文档时清理进行中的跨页手势状态
  useEffect(() => {
    stagePointerIdRef.current = null;
    prevClientRef.current = null;
    liveInkByPageRef.current.clear();
    if (liveInkRafRef.current) {
      cancelAnimationFrame(liveInkRafRef.current);
      liveInkRafRef.current = 0;
    }
    setLiveInkByPage(null);
    eraseOrigByPageRef.current.clear();
    eraseWorkByPageRef.current.clear();
    eraseChangedPagesRef.current.clear();
    eraseCommittingRef.current = false;
    if (eraseRafRef.current) {
      cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = 0;
    }
    setErasingByPage(null);
    setEraserCursor(null);
  }, [tool, docId]);

  useEffect(() => {
    return () => {
      if (liveInkRafRef.current) cancelAnimationFrame(liveInkRafRef.current);
      if (eraseRafRef.current) cancelAnimationFrame(eraseRafRef.current);
    };
  }, []);

  /** 获取当前可见且未旋转的页槽屏幕矩形与基准尺寸(通常仅 3~5 页,O(1)) */
  const getVisibleUnrotatedPageBoxes = useCallback(() => {
    const out: Array<{ page: number; rect: DOMRect; baseSize: PageBaseSize }> = [];
    for (const p of visiblePages) {
      if ((pageRotationsRef.current[p] ?? 0) !== 0) continue;
      const slot = slotRefs.current.get(p);
      if (!slot) continue;
      const el = (slot.firstElementChild as HTMLElement | null) ?? slot;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      out.push({ page: p, rect, baseSize: pageSizes[p] ?? defaultBaseSize });
    }
    return out;
  }, [visiblePages, pageSizes, defaultBaseSize]);

  const scheduleLiveInkRender = () => {
    if (liveInkRafRef.current) return;
    liveInkRafRef.current = requestAnimationFrame(() => {
      liveInkRafRef.current = 0;
      const next = new Map<number, AnnotationPoint[][]>();
      for (const [p, segs] of liveInkByPageRef.current.entries()) {
        next.set(
          p,
          segs.map((s) => [...s]),
        );
      }
      setLiveInkByPage(next);
    });
  };

  const scheduleEraseRender = () => {
    if (eraseRafRef.current) return;
    eraseRafRef.current = requestAnimationFrame(() => {
      eraseRafRef.current = 0;
      setErasingByPage(new Map(eraseWorkByPageRef.current));
    });
  };

  /** 把一段屏幕轨迹 c0 → c1 按 Liang-Barsky 边界求交分发到所有经过的可见页 */
  const appendInkSegmentAcrossPages = (c0: AnnotationPoint, c1: AnnotationPoint) => {
    const boxes = getVisibleUnrotatedPageBoxes();
    let touched = false;
    const stitchTolPage = 2 / scale;
    const minAppendPage = 0.5 / scale;

    for (const { page, rect, baseSize } of boxes) {
      const clipped = clipSegmentToRect(c0, c1, rect);
      if (!clipped) continue;

      const p0: AnnotationPoint = {
        x: clampPageValue(cssToPage(clipped.p0.x - rect.left, scale), baseSize.width),
        y: clampPageValue(cssToPage(clipped.p0.y - rect.top, scale), baseSize.height),
      };
      const p1: AnnotationPoint = {
        x: clampPageValue(cssToPage(clipped.p1.x - rect.left, scale), baseSize.width),
        y: clampPageValue(cssToPage(clipped.p1.y - rect.top, scale), baseSize.height),
      };

      let segs = liveInkByPageRef.current.get(page);
      if (!segs) {
        segs = [];
        liveInkByPageRef.current.set(page, segs);
      }
      const lastSeg = segs[segs.length - 1];
      if (lastSeg && lastSeg.length > 0) {
        const lastPt = lastSeg[lastSeg.length - 1];
        if (Math.hypot(lastPt.x - p0.x, lastPt.y - p0.y) <= stitchTolPage) {
          if (Math.hypot(p1.x - lastPt.x, p1.y - lastPt.y) >= minAppendPage) {
            lastSeg.push(p1);
            touched = true;
          }
          continue;
        }
      }
      segs.push([p0, p1]);
      touched = true;
    }

    if (touched) scheduleLiveInkRender();
  };

  /** 跨页手写抬笔:单事务批量落库所有涉及页的分段,并无缝交接给乐观缓冲 */
  const finishStageInk = () => {
    stagePointerIdRef.current = null;
    prevClientRef.current = null;
    if (liveInkRafRef.current) {
      cancelAnimationFrame(liveInkRafRef.current);
      liveInkRafRef.current = 0;
    }

    const batchItems: Array<{ draft: AnnotationDraft; id: string }> = [];
    const newPending = new Map<number, PendingInkStroke[]>();

    for (const [p, segs] of liveInkByPageRef.current.entries()) {
      const baseSize = pageSizes[p] ?? defaultBaseSize;
      for (const pts of segs) {
        if (pts.length < 2) continue;
        const id = generateId();
        batchItems.push({
          id,
          draft: {
            docId,
            page: p,
            type: 'ink',
            color: inkColor,
            points: pts,
            strokeWidth: inkStrokeWidth,
            pageWidth: baseSize.width,
            pageHeight: baseSize.height,
          },
        });
        const list = newPending.get(p);
        const item: PendingInkStroke = {
          id,
          points: pts,
          color: inkColor,
          strokeWidth: inkStrokeWidth,
        };
        if (list) list.push(item);
        else newPending.set(p, [item]);
      }
    }
    liveInkByPageRef.current.clear();

    if (batchItems.length > 0) {
      setPendingInkByPage((prev) => {
        const merged = new Map(prev);
        for (const [p, list] of newPending.entries()) {
          const existing = merged.get(p);
          merged.set(p, existing ? [...existing, ...list] : list);
        }
        return merged;
      });
      setLiveInkByPage(null);
      void addAnnotationsBatch(batchItems).catch((err) => {
        console.error('[SlideMind] 跨页保存墨迹失败:', err);
      });
    } else {
      setLiveInkByPage(null);
    }
  };

  /** 跨页橡皮擦:把屏幕胶囊轨迹 c0 → c1 分发到所有相交可见页并实时局部擦除 */
  const applyStageEraseStep = (c0: AnnotationPoint, c1: AnnotationPoint) => {
    const rCss = eraserSize / 2;
    const segMinX = Math.min(c0.x, c1.x) - rCss;
    const segMaxX = Math.max(c0.x, c1.x) + rCss;
    const segMinY = Math.min(c0.y, c1.y) - rCss;
    const segMaxY = Math.max(c0.y, c1.y) + rCss;
    const radiusPage = rCss / scale;

    let anyChanged = false;
    for (const { page, rect } of getVisibleUnrotatedPageBoxes()) {
      if (
        rect.right < segMinX ||
        rect.left > segMaxX ||
        rect.bottom < segMinY ||
        rect.top > segMaxY
      ) {
        continue;
      }

      let work = eraseWorkByPageRef.current.get(page);
      if (!work) {
        const base = erasingByPage?.get(page) ?? annotationsByPage.get(page) ?? EMPTY_ANNOTATIONS;
        eraseOrigByPageRef.current.set(page, base);
        work = [...base];
        eraseWorkByPageRef.current.set(page, work);
      }
      if (work.length === 0) continue;

      // 保持相对该页原点的未钳制坐标,使在页间隙边缘滑动的橡皮圆也能自然擦到页边墨迹
      const e0: AnnotationPoint = {
        x: cssToPage(c0.x - rect.left, scale),
        y: cssToPage(c0.y - rect.top, scale),
      };
      const e1: AnnotationPoint = {
        x: cssToPage(c1.x - rect.left, scale),
        y: cssToPage(c1.y - rect.top, scale),
      };

      let pageChanged = false;
      const next: Annotation[] = [];
      for (const ann of work) {
        if (ann.type === 'ink' && ann.points && ann.points.length >= 2) {
          const effRadius = radiusPage + (ann.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) / 2;
          const { changed, pieces } = erasePolylineBySegment(ann.points, e0, e1, effRadius);
          if (!changed) {
            next.push(ann);
            continue;
          }
          pageChanged = true;
          if (pieces.length >= 1) {
            next.push({ ...ann, points: pieces[0] });
            const now = Date.now();
            for (let i = 1; i < pieces.length; i++) {
              next.push({
                ...ann,
                id: generateId(),
                points: pieces[i],
                createdAt: ann.createdAt,
                updatedAt: now,
              });
            }
          }
        } else if (ann.type === 'highlight' && ann.rects && ann.rects.length > 0) {
          const { changed, rects } = eraseHighlightRectsBySegment(ann.rects, e0, e1, radiusPage);
          if (!changed) {
            next.push(ann);
            continue;
          }
          pageChanged = true;
          if (rects.length > 0) {
            next.push({ ...ann, rects });
          }
        } else {
          next.push(ann);
        }
      }

      if (pageChanged) {
        eraseWorkByPageRef.current.set(page, next);
        eraseChangedPagesRef.current.add(page);
        anyChanged = true;
      }
    }

    if (anyChanged) scheduleEraseRender();
  };

  /** 跨页橡皮抬笔:汇总所有改动页的增量 diff 并单事务落库 */
  const finishStageErase = () => {
    stagePointerIdRef.current = null;
    prevClientRef.current = null;
    setEraserCursor(null);
    if (eraseRafRef.current) {
      cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = 0;
    }

    const changedPages = [...eraseChangedPagesRef.current];
    if (changedPages.length === 0) {
      eraseOrigByPageRef.current.clear();
      eraseWorkByPageRef.current.clear();
      setErasingByPage(null);
      return;
    }

    const deletedIds: string[] = [];
    const updated: EraseDiffPayload['updated'] = [];
    const added: Annotation[] = [];

    for (const p of changedPages) {
      const orig = eraseOrigByPageRef.current.get(p) ?? EMPTY_ANNOTATIONS;
      const finalWork = eraseWorkByPageRef.current.get(p) ?? EMPTY_ANNOTATIONS;
      const origMap = new Map(orig.map((a) => [a.id, a]));
      const finalMap = new Map(finalWork.map((a) => [a.id, a]));
      for (const a of orig) {
        if (!finalMap.has(a.id)) deletedIds.push(a.id);
      }
      for (const a of finalWork) {
        const prev = origMap.get(a.id);
        if (!prev) {
          added.push(a);
        } else if (prev !== a) {
          updated.push({
            id: a.id,
            patch: a.type === 'ink' ? { points: a.points } : { rects: a.rects },
          });
        }
      }
    }

    const finalSnapshot = new Map(eraseWorkByPageRef.current);
    eraseOrigByPageRef.current.clear();
    eraseWorkByPageRef.current.clear();
    eraseChangedPagesRef.current.clear();

    eraseCommittingRef.current = true;
    setErasingByPage(finalSnapshot);
    void applyEraseDiff({ deletedIds, updated, added }).catch((err) => {
      console.error('[SlideMind] 跨页擦除批注失败:', err);
      eraseCommittingRef.current = false;
      setErasingByPage(null);
    });
  };

  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (tool !== 'ink' && tool !== 'eraser') return;
    if (e.button !== 0) return;
    if (stagePointerIdRef.current !== null) return;

    e.preventDefault();
    try {
      stageGestureLayerRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    stagePointerIdRef.current = e.pointerId;
    const pt = { x: e.clientX, y: e.clientY };
    prevClientRef.current = pt;

    if (tool === 'ink') {
      liveInkByPageRef.current.clear();
      // 落笔点落在某未旋转页内时记录首个采样点
      for (const { page, rect, baseSize } of getVisibleUnrotatedPageBoxes()) {
        if (pt.x >= rect.left && pt.x <= rect.right && pt.y >= rect.top && pt.y <= rect.bottom) {
          liveInkByPageRef.current.set(page, [
            [
              {
                x: clampPageValue(cssToPage(pt.x - rect.left, scale), baseSize.width),
                y: clampPageValue(cssToPage(pt.y - rect.top, scale), baseSize.height),
              },
            ],
          ]);
          break;
        }
      }
      return;
    }

    // eraser
    eraseOrigByPageRef.current.clear();
    eraseWorkByPageRef.current.clear();
    eraseChangedPagesRef.current.clear();
    setEraserCursor(pt);
    applyStageEraseStep(pt, pt);
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    if (e.pointerId !== stagePointerIdRef.current) return;
    const cur = { x: e.clientX, y: e.clientY };
    const prev = prevClientRef.current ?? cur;

    if (tool === 'eraser') {
      setEraserCursor(cur);
      prevClientRef.current = cur;
      applyStageEraseStep(prev, cur);
      return;
    }

    if (tool === 'ink') {
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) < INK_SAMPLE_MIN_PX) return;
      prevClientRef.current = cur;
      appendInkSegmentAcrossPages(prev, cur);
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    if (e.pointerId !== stagePointerIdRef.current) return;
    try {
      if (stageGestureLayerRef.current?.hasPointerCapture(e.pointerId)) {
        stageGestureLayerRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* ignore */
    }
    const cur = { x: e.clientX, y: e.clientY };
    const prev = prevClientRef.current;
    if (tool === 'ink') {
      if (prev && Math.hypot(cur.x - prev.x, cur.y - prev.y) >= 1) {
        appendInkSegmentAcrossPages(prev, cur);
      }
      finishStageInk();
      return;
    }
    if (tool === 'eraser') {
      if (prev) applyStageEraseStep(prev, cur);
      finishStageErase();
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent) => {
    if (e.pointerId !== stagePointerIdRef.current) return;
    try {
      if (stageGestureLayerRef.current?.hasPointerCapture(e.pointerId)) {
        stageGestureLayerRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      /* ignore */
    }
    if (tool === 'eraser') {
      finishStageErase();
      return;
    }
    stagePointerIdRef.current = null;
    prevClientRef.current = null;
    liveInkByPageRef.current.clear();
    if (liveInkRafRef.current) {
      cancelAnimationFrame(liveInkRafRef.current);
      liveInkRafRef.current = 0;
    }
    setLiveInkByPage(null);
  };

  // 首屏定位还原且当前目标页完成真实像素绘制后，标记首帧就绪并通知外层淡出快照
  useEffect(() => {
    if (!restored || firstPaintNotifiedRef.current) return;
    if (!renderedPages.has(pageNumber)) return;
    firstPaintNotifiedRef.current = true;
    setFirstPaintDone(true);
    onCurrentPageRenderedRef.current?.();
  }, [restored, renderedPages, pageNumber]);

  // IntersectionObserver 维护接近视野的渲染窗口
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || totalPages <= 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setNearPages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.page);
            if (!p) continue;
            if (entry.isIntersecting) {
              if (!next.has(p)) {
                next.add(p);
                changed = true;
              }
            } else if (next.has(p)) {
              next.delete(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '700px 0px', threshold: 0.01 },
    );

    for (const el of slotRefs.current.values()) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [scrollRef, totalPages]);

  // 响应编程式跳页(点击左侧 PPT 缩略图 / 页码跳转 / 上下页按钮 / 历史消息页码徽标 / 打开恢复页码)
  useEffect(() => {
    if (!jumpRequest) return;
    const container = scrollRef.current;
    const target = slotRefs.current.get(jumpRequest.page);
    if (!container || !target) return;

    programmaticScrollUntilRef.current = Date.now() + (jumpRequest.instant ? 150 : 520);
    const top = Math.max(0, target.offsetTop - 20);
    container.scrollTo({
      top,
      behavior: jumpRequest.instant ? 'auto' : 'smooth',
    });
  }, [jumpRequest, scrollRef]);

  // 当首页基准尺寸测量完成后刷新视口快照,防止首次缩放读到过期尺寸
  useLayoutEffect(() => {
    captureViewportSnap();
  }, [defaultBaseSize, captureViewportSnap]);

  // 首屏尺寸就绪后、浏览器绘制前静默定位到上次精确阅读位置(彻底消除进入时闪现第 1 页残影)
  useLayoutEffect(() => {
    if (!scaleReady || initialRestoredRef.current) return;
    initialRestoredRef.current = true;
    const el = scrollRef.current;
    if (el) {
      if (initialScrollRatio && initialScrollRatio > 0) {
        const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        programmaticScrollUntilRef.current = Date.now() + 200;
        el.scrollTop = Math.round(maxScroll * Math.min(1, Math.max(0, initialScrollRatio)));
      } else if (pageNumberRef.current > 1) {
        const target = slotRefs.current.get(pageNumberRef.current);
        if (target) {
          programmaticScrollUntilRef.current = Date.now() + 200;
          el.scrollTop = Math.max(0, target.offsetTop - 20);
        }
      }
    }
    captureViewportSnap();
    setRestored(true);
    onInitialRestoreDoneRef.current?.();
  }, [scaleReady, initialScrollRatio, scrollRef, captureViewportSnap]);

  // 滚动时实时计算当前页码(二分查找 scroll-spy)并在 rAF 内采样视口快照，消除高频布局抖动
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      if (!isPinchingOrAnimating()) {
        captureViewportSnap();
      }
      if (Date.now() < programmaticScrollUntilRef.current) return;
      const container = scrollRef.current;
      if (!container) return;
      const maxScroll = Math.max(1, container.scrollHeight - container.clientHeight);
      onScrollRatioChangeRef.current?.(Math.min(1, Math.max(0, container.scrollTop / maxScroll)));

      const anchorY = container.scrollTop + container.clientHeight * 0.35;
      const total = totalPagesRef.current;
      if (total <= 0) return;

      // 页槽按页码严格升序排列，使用二分查找 O(log N) 定位最接近 anchorY 的页码
      let lo = 1;
      let hi = total;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const el = slotRefs.current.get(mid);
        if (!el) break;
        const centerY = el.offsetTop + el.offsetHeight * 0.5;
        if (centerY < anchorY) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }

      let bestPage = lo;
      const candLo = slotRefs.current.get(lo);
      const candPrev = lo > 1 ? slotRefs.current.get(lo - 1) : undefined;
      if (candLo && candPrev) {
        const dLo = Math.abs(candLo.offsetTop + candLo.offsetHeight * 0.5 - anchorY);
        const dPrev = Math.abs(candPrev.offsetTop + candPrev.offsetHeight * 0.5 - anchorY);
        if (dPrev < dLo) bestPage = lo - 1;
      }

      if (bestPage !== pageNumberRef.current) {
        onPageChangeRef.current(bestPage);
      }
    });
  }, [scrollRef, captureViewportSnap, isPinchingOrAnimating]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, []);

  return (
    <div
      ref={(el) => {
        scrollRef.current = el;
      }}
      onScroll={handleScroll}
      className={`relative isolate h-full w-full overflow-auto overscroll-contain bg-[#eef0f4] transition-opacity duration-150 dark:bg-[#0b0d12] ${
        restored && firstPaintDone ? 'opacity-100' : 'opacity-0'
      }`}
      style={{
        WebkitOverflowScrolling: 'touch',
        touchAction: tool === 'browse' ? 'pan-x pan-y' : 'none',
      }}
    >
      <div
        ref={stageRef}
        className="relative flex min-h-full min-w-full w-max flex-col items-center px-5 py-6 pb-28"
      >
        {pages.map((p) => {
          const baseSize = pageSizes[p] ?? defaultBaseSize;
          const shouldRender = scaleReady && (nearPages.has(p) || Math.abs(p - pageNumber) <= 1);
          const pageAnnotations = annotationsByPage.get(p) ?? EMPTY_ANNOTATIONS;
          const pageFlashId = flashId && (flashPage === null || flashPage === p) ? flashId : null;
          return (
            <div
              key={p}
              data-page={p}
              ref={(el) => {
                if (el) slotRefs.current.set(p, el);
                else slotRefs.current.delete(p);
              }}
              className="group/page flex flex-col items-center"
            >
              <PdfPageItem
                pdf={pdf}
                docId={docId}
                pageNum={p}
                scale={scale}
                baseSize={baseSize}
                shouldRender={shouldRender}
                isCurrentPage={p === pageNumber}
                paperInverted={paperInverted}
                tool={tool}
                highlightColor={highlightColor}
                inkColor={inkColor}
                inkStrokeWidth={inkStrokeWidth}
                annotations={pageAnnotations}
                erasingOverride={erasingByPage?.get(p) ?? null}
                liveInkSegments={liveInkByPage?.get(p)}
                pendingInkStrokes={pendingInkByPage.get(p)}
                rotated={(pageRotations[p] ?? 0) !== 0}
                flashId={pageFlashId}
                flashSeq={pageFlashId ? flashSeq : 0}
                onPageMeasured={handlePageMeasured}
                onPageRendered={handlePageRendered}
                onPageRotation={handlePageRotation}
                onSelectionComplete={onSelectionComplete}
                onAnnotationDraft={handleAnnotationDraft}
                onTapAnnotation={onTapAnnotation}
              />
            </div>
          );
        })}

        {/* 舞台级跨页手势层(不带 data-page,不影响 useZoomableViewport 的页槽高度测量) */}
        {(tool === 'ink' || tool === 'eraser') && (
          <div
            ref={stageGestureLayerRef}
            data-stage-annotation-layer
            className="absolute inset-0 z-30"
            style={{
              touchAction: 'none',
              cursor: tool === 'ink' ? 'crosshair' : 'none',
            }}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerCancel}
            onLostPointerCapture={handleStagePointerCancel}
          />
        )}
      </div>

      {/* 跨页橡皮擦实时圆形光标(fixed 定位,可平滑跨过页间隙不被页边裁切) */}
      {eraserCursor && tool === 'eraser' && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 rounded-full border-[1.5px] border-dashed border-slate-600 bg-white/35 dark:border-slate-300 dark:bg-white/15"
          style={{
            left: eraserCursor.x - eraserSize / 2,
            top: eraserCursor.y - eraserSize / 2,
            width: eraserSize,
            height: eraserSize,
          }}
        />
      )}
    </div>
  );
}
