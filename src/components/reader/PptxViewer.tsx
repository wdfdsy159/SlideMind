import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { init as initPptxPreview } from 'pptx-preview';
import { IconAlert, IconX } from '../common/Icons';
import { useZoomableViewport, type LiveResizeController } from '../../hooks/useZoomableViewport';
import SelectionLayer, { type CropRectCss, type SelectionTool } from './SelectionLayer';
import AnnotationOverlay, { type PendingInkStroke } from './AnnotationOverlay';
import type { JumpRequest } from './PdfCanvas';
import type { Annotation, AnnotationPoint } from '../../types/database';
import {
  addAnnotation,
  applyEraseDiff,
  DEFAULT_ERASER_SIZE,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_INK_COLOR,
  DEFAULT_INK_STROKE_WIDTH,
  getAnnotationsByDoc,
  type EraseDiffPayload,
} from '../../db/annotationRepo';
import { generateId } from '../../lib/id';
import {
  clampPageRect,
  clampPageValue,
  cssToPage,
  eraseHighlightRectsBySegment,
  erasePolylineBySegment,
} from '../../lib/pdf/coords';

const EMPTY_ANNOTATIONS: Annotation[] = [];
const INK_SAMPLE_MIN_PX = 2.5;
const PPTX_BASE_WIDTH = 960;

/**
 * 与 src/index.css 的 pptx 舞台样式保持一致，避免 cropDomElementRegion 克隆时
 * 丢失 flex gap / margin 覆盖或被默认 p/h1-h4 margin 撑开导致裁剪偏移。
 */
const PPTX_CROP_EXTRA_CSS = `
.slidemind-pptx-stage .pptx-preview-wrapper { background: transparent !important; display: flex; flex-direction: column; align-items: center; gap: 16px; margin: 0 !important; }
.slidemind-pptx-stage .pptx-preview-slide-wrapper { margin: 0 !important; }
.slidemind-pptx-stage p, .slidemind-pptx-stage li, .slidemind-pptx-stage h1, .slidemind-pptx-stage h2, .slidemind-pptx-stage h3, .slidemind-pptx-stage h4 { margin-top: 0; margin-bottom: 0; }
`;

interface SlideOutlineItem {
  page: number;
  title: string;
}

interface PptxViewerProps {
  docId: string;
  blob: Blob;
  scale: number;
  scaleReady?: boolean;
  totalPages: number;
  pageNumber: number;
  initialScrollRatio?: number | null;
  jumpRequest: JumpRequest | null;
  paperInverted: boolean;
  tool: SelectionTool;
  highlightColor?: string;
  inkColor?: string;
  inkStrokeWidth?: number;
  eraserSize?: number;
  flashId?: string | null;
  flashSeq?: number;
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  resizeControllerRef?: MutableRefObject<LiveResizeController | null>;
  outlineOpen: boolean;
  isWide: boolean;
  onPageChange: (page: number) => void;
  onPageCountChange?: (count: number) => void;
  onPageBaseSize?: (baseWidth: number) => void;
  onScrollRatioChange?: (ratio: number) => void;
  onInitialRestoreDone?: () => void;
  onCloseOutline: () => void;
  onSelectionComplete: (el: HTMLElement, rect: CropRectCss, extraCss?: string) => void;
  onPinchCommit: (nextScale: number) => void;
  onTapAnnotation: (ann: Annotation, clientX: number, clientY: number) => void;
}

/** 从已渲染的幻灯片 DOM 节点提取简短标题（用于左侧幻灯片目录） */
function extractSlideOutline(slides: HTMLElement[]): SlideOutlineItem[] {
  return slides.map((el, idx) => {
    const raw = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const title = raw.slice(0, 42) || `第 ${idx + 1} 页`;
    return { page: idx + 1, title };
  });
}

/**
 * PowerPoint (.pptx) 高保真沉浸式阅读器（基于 pptx-preview 纵向连续渲染）:
 *  - 按原始宽高比逐页还原幻灯片版式、形状、表格、图片与图表;
 *  - 支持无跳屏缩放、断点续读、实时 scroll-spy 页码同步、幻灯片目录、框选截图提问与荧光笔/涂写批注。
 */
export default function PptxViewer({
  docId,
  blob,
  scale,
  scaleReady = true,
  totalPages,
  pageNumber,
  initialScrollRatio = null,
  jumpRequest,
  paperInverted,
  tool,
  highlightColor = DEFAULT_HIGHLIGHT_COLOR,
  inkColor = DEFAULT_INK_COLOR,
  inkStrokeWidth = DEFAULT_INK_STROKE_WIDTH,
  eraserSize = DEFAULT_ERASER_SIZE,
  flashId = null,
  flashSeq = 0,
  scrollRef,
  resizeControllerRef,
  outlineOpen,
  isWide,
  onPageChange,
  onPageCountChange,
  onPageBaseSize,
  onScrollRatioChange,
  onInitialRestoreDone,
  onCloseOutline,
  onSelectionComplete,
  onPinchCommit,
  onTapAnnotation,
}: PptxViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const slideElsRef = useRef<HTMLElement[]>([]);
  const [slideOutline, setSlideOutline] = useState<SlideOutlineItem[]>([]);
  const [renderError, setRenderError] = useState('');
  const [rendered, setRendered] = useState(false);
  const [restored, setRestored] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>({
    width: PPTX_BASE_WIDTH,
    height: 540,
  });

  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onPageCountChangeRef = useRef(onPageCountChange);
  onPageCountChangeRef.current = onPageCountChange;
  const onPageBaseSizeRef = useRef(onPageBaseSize);
  onPageBaseSizeRef.current = onPageBaseSize;
  const onScrollRatioChangeRef = useRef(onScrollRatioChange);
  onScrollRatioChangeRef.current = onScrollRatioChange;
  const onInitialRestoreDoneRef = useRef(onInitialRestoreDone);
  onInitialRestoreDoneRef.current = onInitialRestoreDone;
  const pageNumberRef = useRef(pageNumber);
  pageNumberRef.current = pageNumber;
  const totalPagesRef = useRef(totalPages);
  totalPagesRef.current = totalPages;

  const initialRestoredRef = useRef(false);
  const programmaticScrollUntilRef = useRef(0);
  const scrollRafRef = useRef(0);

  const {
    stageRef,
    captureViewportSnap: captureSnap,
    isPinchingOrAnimating,
  } = useZoomableViewport({
    scrollRef,
    scale,
    minScale: 0.4,
    maxScale: 3,
    tool,
    resizeControllerRef,
    programmaticScrollUntilRef,
    onPinchCommit,
  });

  // 使用 pptx-preview 纵向连续渲染全部幻灯片
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    let previewer: ReturnType<typeof initPptxPreview> | null = null;
    initialRestoredRef.current = false;
    setRendered(false);
    setRestored(false);
    setRenderError('');
    host.innerHTML = '';

    (async () => {
      try {
        const buffer = await blob.arrayBuffer();
        if (cancelled) return;
        previewer = initPptxPreview(host, {
          width: PPTX_BASE_WIDTH,
          mode: 'list',
        });
        await previewer.preview(buffer);
        if (cancelled) {
          previewer.destroy();
          return;
        }

        const slides = Array.from(
          host.querySelectorAll<HTMLElement>('.pptx-preview-slide-wrapper'),
        );
        slideElsRef.current = slides;

        const firstSlide = slides[0];
        const pageW = Math.max(
          320,
          Math.round(firstSlide?.offsetWidth || host.scrollWidth || PPTX_BASE_WIDTH),
        );
        const totalH = Math.max(
          360,
          Math.round(host.scrollHeight || firstSlide?.offsetHeight || 540),
        );
        setNaturalSize({ width: pageW, height: totalH });
        onPageBaseSizeRef.current?.(pageW);
        if (slides.length > 0) {
          onPageCountChangeRef.current?.(slides.length);
        }
        setSlideOutline(extractSlideOutline(slides));
        setRendered(true);
      } catch (e) {
        if (!cancelled) {
          setRenderError(e instanceof Error ? e.message : 'PPTX 演示文稿渲染失败');
          setRestored(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        previewer?.destroy();
      } catch {
        /* ignore */
      }
    };
  }, [blob]);

  // 首帧绘制前恢复上次精确阅读位置
  useLayoutEffect(() => {
    if (!rendered || !scaleReady || initialRestoredRef.current) return;
    initialRestoredRef.current = true;
    const el = scrollRef.current;
    if (el && initialScrollRatio && initialScrollRatio > 0) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      programmaticScrollUntilRef.current = Date.now() + 200;
      el.scrollTop = Math.round(maxScroll * Math.min(1, Math.max(0, initialScrollRatio)));
    }
    captureSnap();
    setRestored(true);
    onInitialRestoreDoneRef.current?.();
  }, [rendered, scaleReady, initialScrollRatio, scrollRef, captureSnap]);

  // 响应顶栏上一页/下一页/输入页码跳转
  useEffect(() => {
    if (!jumpRequest) return;
    const container = scrollRef.current;
    if (!container) return;

    programmaticScrollUntilRef.current = Date.now() + (jumpRequest.instant ? 160 : 520);
    const slides = slideElsRef.current;
    if (slides.length > 0) {
      const target = slides[Math.min(slides.length - 1, Math.max(0, jumpRequest.page - 1))];
      if (target) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const top = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 20);
        container.scrollTo({ top, behavior: jumpRequest.instant ? 'auto' : 'smooth' });
      }
      return;
    }

    const total = Math.max(1, totalPagesRef.current);
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const ratio = total <= 1 ? 0 : (jumpRequest.page - 1) / (total - 1);
    container.scrollTo({
      top: Math.round(maxScroll * Math.min(1, Math.max(0, ratio))),
      behavior: jumpRequest.instant ? 'auto' : 'smooth',
    });
  }, [jumpRequest, scrollRef]);

  // 滚动时实时同步当前页码与精确阅读进度
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;

    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      if (!isPinchingOrAnimating()) captureSnap();
      if (Date.now() < programmaticScrollUntilRef.current) return;
      const container = scrollRef.current;
      if (!container) return;

      const maxScroll = Math.max(1, container.scrollHeight - container.clientHeight);
      const scrollRatio = Math.min(1, Math.max(0, container.scrollTop / maxScroll));
      onScrollRatioChangeRef.current?.(scrollRatio);

      const slides = slideElsRef.current;
      let nextPage = pageNumberRef.current;

      if (slides.length > 1) {
        const containerRect = container.getBoundingClientRect();
        const anchorY = containerRect.top + container.clientHeight * 0.35;
        let bestDist = Number.POSITIVE_INFINITY;
        slides.forEach((sec, idx) => {
          const r = sec.getBoundingClientRect();
          const centerY = r.top + r.height * 0.5;
          const d = Math.abs(centerY - anchorY);
          if (d < bestDist) {
            bestDist = d;
            nextPage = idx + 1;
          }
        });
      } else {
        const total = Math.max(1, totalPagesRef.current);
        nextPage = Math.min(total, Math.max(1, Math.round(scrollRatio * (total - 1)) + 1));
      }

      if (nextPage !== pageNumberRef.current) {
        onPageChangeRef.current(nextPage);
      }
    });
  }, [scrollRef, captureSnap, isPinchingOrAnimating]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, []);

  const jumpToSlide = (page: number) => {
    const container = scrollRef.current;
    const target = slideElsRef.current[page - 1];
    if (container && target) {
      programmaticScrollUntilRef.current = Date.now() + 520;
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const top = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 20);
      container.scrollTo({ top, behavior: 'smooth' });
      onPageChangeRef.current(page);
      if (!isWide) onCloseOutline();
    }
  };

  const scaledWidth = Math.round(naturalSize.width * scale);
  const scaledHeight = Math.round(naturalSize.height * scale);

  /* ==================== PPTX 批注：高亮 / 零闪烁手写 / 局部橡皮擦 ==================== */
  const docAnnotations =
    useLiveQuery(() => getAnnotationsByDoc(docId), [docId]) ?? EMPTY_ANNOTATIONS;

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const gestureLayerRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const strokeRef = useRef<AnnotationPoint[]>([]);
  const inkRafRef = useRef(0);
  const [liveInkSegments, setLiveInkSegments] = useState<AnnotationPoint[][] | undefined>(undefined);
  const [pendingInkStrokes, setPendingInkStrokes] = useState<PendingInkStroke[]>([]);

  const eraseOrigRef = useRef<Annotation[] | null>(null);
  const eraseWorkRef = useRef<Annotation[] | null>(null);
  const eraseChangedRef = useRef(false);
  const lastErasePtRef = useRef<AnnotationPoint | null>(null);
  const eraseCommittingRef = useRef(false);
  const eraseRafRef = useRef(0);
  const [erasingOverride, setErasingOverride] = useState<Annotation[] | null>(null);
  const [eraserCursor, setEraserCursor] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const arrivedIds = new Set(docAnnotations.map((a) => a.id));
    setPendingInkStrokes((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((s) => !arrivedIds.has(s.id));
      return next.length === prev.length ? prev : next;
    });
    if (eraseCommittingRef.current) {
      eraseCommittingRef.current = false;
      setErasingOverride(null);
    }
  }, [docAnnotations]);

  useEffect(() => {
    activePointerIdRef.current = null;
    strokeRef.current = [];
    if (inkRafRef.current) {
      cancelAnimationFrame(inkRafRef.current);
      inkRafRef.current = 0;
    }
    setLiveInkSegments(undefined);
    eraseOrigRef.current = null;
    eraseWorkRef.current = null;
    eraseChangedRef.current = false;
    lastErasePtRef.current = null;
    eraseCommittingRef.current = false;
    if (eraseRafRef.current) {
      cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = 0;
    }
    setErasingOverride(null);
    setEraserCursor(null);
  }, [tool, docId]);

  useEffect(() => {
    return () => {
      if (inkRafRef.current) cancelAnimationFrame(inkRafRef.current);
      if (eraseRafRef.current) cancelAnimationFrame(eraseRafRef.current);
    };
  }, []);

  /** 根据基准纵坐标 y 定位所属幻灯片页码(1-based) */
  const resolveSlidePage = useCallback(
    (yPage: number): number => {
      const slides = slideElsRef.current;
      const wrapper = wrapperRef.current;
      if (slides.length > 1 && wrapper && scale > 0) {
        const wRect = wrapper.getBoundingClientRect();
        const yClient = wRect.top + yPage * scale;
        for (let i = 0; i < slides.length; i++) {
          const r = slides[i].getBoundingClientRect();
          if (yClient <= r.bottom || i === slides.length - 1) {
            return i + 1;
          }
        }
      }
      const total = Math.max(1, totalPagesRef.current);
      if (naturalSize.height <= 0) return 1;
      return Math.min(total, Math.max(1, Math.floor((yPage / naturalSize.height) * total) + 1));
    },
    [naturalSize.height, scale],
  );

  const handleHighlight = useCallback(
    (rect: CropRectCss) => {
      const clamped = clampPageRect(
        {
          x: cssToPage(rect.x, scale),
          y: cssToPage(rect.y, scale),
          w: cssToPage(rect.w, scale),
          h: cssToPage(rect.h, scale),
        },
        naturalSize.width,
        naturalSize.height,
      );
      if (clamped.w <= 0 || clamped.h <= 0) return;
      void addAnnotation({
        docId,
        page: resolveSlidePage(clamped.y + clamped.h / 2),
        type: 'highlight',
        color: highlightColor,
        rects: [clamped],
        pageWidth: naturalSize.width,
        pageHeight: naturalSize.height,
      }).catch((err) => {
        console.error('[SlideMind] PPTX 保存高亮失败:', err);
      });
    },
    [docId, scale, naturalSize, highlightColor, resolveSlidePage],
  );

  const getPagePoint = (e: React.PointerEvent, clamp = true): AnnotationPoint => {
    const rect = wrapperRef.current!.getBoundingClientRect();
    const rawX = cssToPage(e.clientX - rect.left, scale);
    const rawY = cssToPage(e.clientY - rect.top, scale);
    if (!clamp) return { x: rawX, y: rawY };
    return {
      x: clampPageValue(rawX, naturalSize.width),
      y: clampPageValue(rawY, naturalSize.height),
    };
  };

  const scheduleInkRender = () => {
    if (inkRafRef.current) return;
    inkRafRef.current = requestAnimationFrame(() => {
      inkRafRef.current = 0;
      setLiveInkSegments([[...strokeRef.current]]);
    });
  };

  const scheduleEraseRender = () => {
    if (eraseRafRef.current) return;
    eraseRafRef.current = requestAnimationFrame(() => {
      eraseRafRef.current = 0;
      if (eraseWorkRef.current) setErasingOverride([...eraseWorkRef.current]);
    });
  };

  const applyEraseStep = (e0: AnnotationPoint, e1: AnnotationPoint) => {
    const work = eraseWorkRef.current;
    if (!work || work.length === 0) return;
    const radiusPage = eraserSize / 2 / scale;
    let changed = false;
    const next: Annotation[] = [];

    for (const ann of work) {
      if (ann.type === 'ink' && ann.points && ann.points.length >= 2) {
        const effRadius = radiusPage + (ann.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) / 2;
        const res = erasePolylineBySegment(ann.points, e0, e1, effRadius);
        if (!res.changed) {
          next.push(ann);
          continue;
        }
        changed = true;
        if (res.pieces.length >= 1) {
          next.push({ ...ann, points: res.pieces[0] });
          const now = Date.now();
          for (let i = 1; i < res.pieces.length; i++) {
            next.push({
              ...ann,
              id: generateId(),
              points: res.pieces[i],
              createdAt: ann.createdAt,
              updatedAt: now,
            });
          }
        }
      } else if (ann.type === 'highlight' && ann.rects && ann.rects.length > 0) {
        const res = eraseHighlightRectsBySegment(ann.rects, e0, e1, radiusPage);
        if (!res.changed) {
          next.push(ann);
          continue;
        }
        changed = true;
        if (res.rects.length > 0) next.push({ ...ann, rects: res.rects });
      } else {
        next.push(ann);
      }
    }

    if (changed) {
      eraseChangedRef.current = true;
      eraseWorkRef.current = next;
      scheduleEraseRender();
    }
  };

  const finishInk = () => {
    const points = strokeRef.current;
    strokeRef.current = [];
    activePointerIdRef.current = null;
    if (inkRafRef.current) {
      cancelAnimationFrame(inkRafRef.current);
      inkRafRef.current = 0;
    }
    if (points.length >= 2) {
      const id = generateId();
      setPendingInkStrokes((prev) => [
        ...prev,
        { id, points, color: inkColor, strokeWidth: inkStrokeWidth },
      ]);
      setLiveInkSegments(undefined);
      void addAnnotation(
        {
          docId,
          page: resolveSlidePage(points[0].y),
          type: 'ink',
          color: inkColor,
          points,
          strokeWidth: inkStrokeWidth,
          pageWidth: naturalSize.width,
          pageHeight: naturalSize.height,
        },
        id,
      ).catch((err) => {
        console.error('[SlideMind] PPTX 保存墨迹失败:', err);
      });
    } else {
      setLiveInkSegments(undefined);
    }
  };

  const finishErase = () => {
    activePointerIdRef.current = null;
    lastErasePtRef.current = null;
    setEraserCursor(null);
    if (eraseRafRef.current) {
      cancelAnimationFrame(eraseRafRef.current);
      eraseRafRef.current = 0;
    }
    const orig = eraseOrigRef.current;
    const finalWork = eraseWorkRef.current;
    const didChange = eraseChangedRef.current;
    eraseOrigRef.current = null;
    eraseWorkRef.current = null;
    eraseChangedRef.current = false;

    if (!didChange || !orig || !finalWork) {
      setErasingOverride(null);
      return;
    }

    const origMap = new Map(orig.map((a) => [a.id, a]));
    const finalMap = new Map(finalWork.map((a) => [a.id, a]));
    const deletedIds: string[] = [];
    const updated: EraseDiffPayload['updated'] = [];
    const added: Annotation[] = [];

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

    eraseCommittingRef.current = true;
    setErasingOverride(finalWork);
    void applyEraseDiff({ deletedIds, updated, added }).catch((err) => {
      console.error('[SlideMind] PPTX 擦除批注失败:', err);
      eraseCommittingRef.current = false;
      setErasingOverride(null);
    });
  };

  const releaseCaptureSafe = (pointerId: number) => {
    try {
      if (gestureLayerRef.current?.hasPointerCapture(pointerId)) {
        gestureLayerRef.current.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }
  };

  const handleGesturePointerDown = (e: React.PointerEvent) => {
    if ((tool !== 'ink' && tool !== 'eraser') || e.button !== 0) return;
    if (activePointerIdRef.current !== null || !wrapperRef.current) return;

    e.preventDefault();
    try {
      gestureLayerRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    activePointerIdRef.current = e.pointerId;

    if (tool === 'ink') {
      strokeRef.current = [getPagePoint(e, true)];
      scheduleInkRender();
      return;
    }

    const baseList = erasingOverride ?? docAnnotations;
    eraseOrigRef.current = baseList;
    eraseWorkRef.current = [...baseList];
    eraseChangedRef.current = false;
    const pt = getPagePoint(e, false);
    lastErasePtRef.current = pt;
    setEraserCursor({ x: e.clientX, y: e.clientY });
    applyEraseStep(pt, pt);
  };

  const handleGesturePointerMove = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current || !wrapperRef.current) return;
    if (tool === 'eraser') {
      setEraserCursor({ x: e.clientX, y: e.clientY });
      const cur = getPagePoint(e, false);
      const prev = lastErasePtRef.current ?? cur;
      lastErasePtRef.current = cur;
      applyEraseStep(prev, cur);
      return;
    }
    if (tool === 'ink') {
      const cur = getPagePoint(e, true);
      const prev = strokeRef.current[strokeRef.current.length - 1];
      if (prev && Math.hypot(cur.x - prev.x, cur.y - prev.y) * scale < INK_SAMPLE_MIN_PX) {
        return;
      }
      strokeRef.current.push(cur);
      scheduleInkRender();
    }
  };

  const handleGesturePointerUp = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    releaseCaptureSafe(e.pointerId);
    if (tool === 'eraser') {
      if (wrapperRef.current) {
        const cur = getPagePoint(e, false);
        const prev = lastErasePtRef.current ?? cur;
        applyEraseStep(prev, cur);
      }
      finishErase();
      return;
    }
    if (tool === 'ink') {
      if (wrapperRef.current) {
        const cur = getPagePoint(e, true);
        const prev = strokeRef.current[strokeRef.current.length - 1];
        if (prev && Math.hypot(cur.x - prev.x, cur.y - prev.y) * scale >= 1) {
          strokeRef.current.push(cur);
        }
      }
      finishInk();
    }
  };

  const handleGesturePointerCancel = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    releaseCaptureSafe(e.pointerId);
    if (tool === 'eraser') {
      finishErase();
      return;
    }
    activePointerIdRef.current = null;
    strokeRef.current = [];
    if (inkRafRef.current) {
      cancelAnimationFrame(inkRafRef.current);
      inkRafRef.current = 0;
    }
    setLiveInkSegments(undefined);
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {/* 左侧幻灯片目录栏 */}
      <div
        aria-hidden={!outlineOpen}
        className={
          isWide
            ? `relative h-full shrink-0 overflow-hidden transition-[width,opacity,border-color] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] ${
                outlineOpen
                  ? 'w-52 border-r border-slate-200/80 opacity-100 dark:border-white/[0.07]'
                  : 'pointer-events-none w-0 border-r-0 border-transparent opacity-0'
              }`
            : `fixed inset-0 z-30 transition-opacity duration-300 ease-out ${
                outlineOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
              }`
        }
      >
        <div
          className={`absolute inset-0 bg-slate-950/35 backdrop-blur-[2px] ${isWide ? 'hidden' : ''}`}
          onClick={onCloseOutline}
          aria-hidden="true"
        />
        <aside
          aria-label="幻灯片目录"
          className={
            isWide
              ? 'flex h-full w-52 min-w-[208px] flex-col bg-[#f7f8fb] dark:bg-[#11141c]'
              : `absolute left-0 top-0 flex h-full w-60 max-w-[76%] flex-col bg-[#f7f8fb] pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-[#11141c] ${
                  outlineOpen ? 'translate-x-0' : '-translate-x-full'
                }`
          }
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200/70 px-3 dark:border-white/[0.06]">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
              幻灯片目录 ({slideOutline.length})
            </span>
            <button
              type="button"
              onClick={onCloseOutline}
              aria-label="收起目录"
              className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/[0.07] dark:hover:text-slate-200"
            >
              <IconX size={14} />
            </button>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto px-2 py-2.5">
            {slideOutline.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-slate-400 dark:text-slate-500">
                暂无幻灯片目录
              </p>
            ) : (
              slideOutline.map((item) => (
                <button
                  key={item.page}
                  type="button"
                  onClick={() => jumpToSlide(item.page)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                    pageNumber === item.page
                      ? 'bg-slate-200/85 font-medium text-slate-900 dark:bg-white/[0.15] dark:text-white'
                      : 'text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="w-5 shrink-0 text-right font-mono text-[11px] text-slate-400 dark:text-slate-500">
                    {item.page}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                </button>
              ))
            )}
          </div>
        </aside>
      </div>

      {/* 主阅读区 */}
      <div
        ref={(el) => {
          scrollRef.current = el;
        }}
        onScroll={handleScroll}
        className={`relative isolate h-full min-w-0 flex-1 overflow-auto overscroll-contain bg-[#eef0f4] transition-opacity duration-150 dark:bg-[#0b0d12] ${
          restored ? 'opacity-100' : 'opacity-0'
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
          {renderError ? (
            <div className="my-auto flex flex-col items-center gap-3 rounded-2xl bg-white p-8 text-center shadow-sm dark:bg-[#151821]">
              <IconAlert size={22} className="text-rose-500" />
              <p className="text-xs text-slate-600 dark:text-slate-300">{renderError}</p>
            </div>
          ) : (
            <div
              ref={wrapperRef}
              className="relative shrink-0"
              style={{ width: scaledWidth, height: scaledHeight }}
            >
              <div
                ref={hostRef}
                className="slidemind-pptx-stage origin-top-left transition-[filter] duration-250"
                style={{
                  width: naturalSize.width,
                  transform: `scale(${scale})`,
                  ...(paperInverted
                    ? { filter: 'invert(0.91) hue-rotate(180deg) contrast(0.96)' }
                    : {}),
                }}
              />
              <SelectionLayer
                tool={tool}
                highlightColor={highlightColor}
                onAnnotationComplete={handleHighlight}
                onSelectionComplete={(rect) => {
                  if (!hostRef.current) return;
                  const inv = scale > 0 ? 1 / scale : 1;
                  const unscaledRect: CropRectCss = {
                    x: rect.x * inv,
                    y: rect.y * inv,
                    w: rect.w * inv,
                    h: rect.h * inv,
                    ...(rect.polygon
                      ? { polygon: rect.polygon.map((p) => ({ x: p.x * inv, y: p.y * inv })) }
                      : {}),
                  };
                  onSelectionComplete(hostRef.current, unscaledRect, PPTX_CROP_EXTRA_CSS);
                }}
              />
              <AnnotationOverlay
                annotations={docAnnotations}
                erasingOverride={erasingOverride}
                liveInkSegments={liveInkSegments}
                pendingInkStrokes={pendingInkStrokes}
                scale={scale}
                baseSize={naturalSize}
                paperInverted={paperInverted}
                rotated={false}
                tool={tool}
                inkColor={inkColor}
                inkStrokeWidth={inkStrokeWidth}
                flashId={flashId}
                flashSeq={flashSeq}
                onTapAnnotation={onTapAnnotation}
              />
            </div>
          )}

          {/* 舞台级手写与橡皮手势层 */}
          {(tool === 'ink' || tool === 'eraser') && !renderError && (
            <div
              ref={gestureLayerRef}
              data-stage-annotation-layer
              className="absolute inset-0 z-30"
              style={{
                touchAction: 'none',
                cursor: tool === 'ink' ? 'crosshair' : 'none',
              }}
              onPointerDown={handleGesturePointerDown}
              onPointerMove={handleGesturePointerMove}
              onPointerUp={handleGesturePointerUp}
              onPointerCancel={handleGesturePointerCancel}
              onLostPointerCapture={handleGesturePointerCancel}
            />
          )}
        </div>

        {/* 橡皮擦实时圆形光标 */}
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
    </div>
  );
}
