import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { renderAsync } from 'docx-preview';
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

export interface DocxHeadingItem {
  id: string;
  text: string;
  level: number;
}

interface DocxViewerProps {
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

/**
 * 智能提取 docx-preview 渲染结果中的 1~4 级标题:
 * 兼容标准 Heading 样式、中文 Word「标题 1/2/3」样式、以及大字号/加粗短标题段落。
 * 读写分离：先批量读取 getComputedStyle，再统一写入 data-docx-heading 属性，消除 Layout Thrashing。
 */
function extractDocxHeadings(root: HTMLElement): DocxHeadingItem[] {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, p'),
  );
  if (candidates.length === 0) return [];

  // 采样正文中位字号作为基准
  const sizes: number[] = [];
  for (const el of candidates) {
    const txt = (el.textContent ?? '').trim();
    if (txt.length >= 18) {
      const span = el.querySelector<HTMLElement>('span') ?? el;
      const fs = Number.parseFloat(getComputedStyle(span).fontSize || '14');
      if (!Number.isNaN(fs) && fs > 6) sizes.push(fs);
    }
    if (sizes.length >= 30) break;
  }
  sizes.sort((a, b) => a - b);
  const bodySize = sizes.length > 0 ? sizes[Math.floor(sizes.length / 2)] : 14;

  const matched: Array<{ el: HTMLElement; item: DocxHeadingItem }> = [];
  const seen = new Set<string>();

  candidates.forEach((el, idx) => {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 70) return;
    // 跳过表格内单元格段落
    if (el.closest('td, th')) return;

    const cls = (el.className || '').toLowerCase();
    const tagMatch = /^H([1-4])$/i.exec(el.tagName);
    const clsHeadingMatch = /(?:heading|标题|toc|outline)[_\-\s]*([1-4])/i.exec(cls);
    const isTitleCls = /(?:^|[\s_-])(?:title|subtitle|heading|标题)(?:$|[\s_-])/i.test(cls);

    const firstSpan = el.querySelector<HTMLElement>('span') ?? el;
    const cs = getComputedStyle(firstSpan);
    const fontSize = Number.parseFloat(cs.fontSize || String(bodySize)) || bodySize;
    const weightNum = Number.parseInt(cs.fontWeight || '400', 10);
    const isBold = cs.fontWeight === 'bold' || (!Number.isNaN(weightNum) && weightNum >= 600);

    let level = 0;
    if (tagMatch) {
      level = Number(tagMatch[1]);
    } else if (clsHeadingMatch) {
      level = Number(clsHeadingMatch[1]);
    } else if (isTitleCls) {
      level = 1;
    } else if (fontSize >= bodySize * 1.32 && text.length <= 48) {
      level = 1;
    } else if (fontSize >= bodySize * 1.15 && isBold && text.length <= 48) {
      level = 2;
    } else if (
      isBold &&
      text.length <= 42 &&
      !(/[。？！；：.,;:]$/.test(text)) &&
      /^(第[一二三四五六七八九十百\d]+[章节篇部分]|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|\d+(\.\d+){0,2}[\s、.])/.test(
        text,
      )
    ) {
      if (/^(第[一二三四五六七八九十百\d]+[章篇]|[一二三四五六七八九十]+、)/.test(text)) {
        level = 1;
      } else if (/^\d+\.\d+\.\d+/.test(text)) {
        level = 3;
      } else if (/^\d+\.\d+|（[一二三四五六七八九十]+）/.test(text)) {
        level = 2;
      } else {
        level = 2;
      }
    }

    if (level === 0) return;
    const dedupeKey = `${level}:${text}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const id = `docx-heading-${idx}`;
    matched.push({ el, item: { id, text, level: Math.min(4, Math.max(1, level)) } });
  });

  // 统一批量写入属性，避免读-写交替触发布局抖动
  for (const { el, item } of matched) {
    el.setAttribute('data-docx-heading', item.id);
  }

  return matched.map((m) => m.item);
}

/**
 * Word (.docx) 高保真沉浸式阅读器(基于 docx-preview 原生 OOXML 渲染):
 *  - 完整还原 Word 原生居中/右对齐、字体大小、段首空两格、下划线、表格、图片与真实分页;
 *  - 打开时在首帧绘制前恢复上次精确阅读位置(零第 1 页残影);
 *  - 实时 scroll-spy 同步顶栏页码(1/N)并持久化滚动进度。
 */
export default function DocxViewer({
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
}: DocxViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const styleRef = useRef<HTMLDivElement>(null);
  const sectionElsRef = useRef<HTMLElement[]>([]);
  const [headings, setHeadings] = useState<DocxHeadingItem[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string>('');
  const [renderError, setRenderError] = useState('');
  const [rendered, setRendered] = useState(false);
  const [restored, setRestored] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>({
    width: 794,
    height: 1123,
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

  // 使用 docx-preview 原生解析渲染 .docx 完整样式与真实分页
  useEffect(() => {
    const host = hostRef.current;
    const styleEl = styleRef.current;
    if (!host || !styleEl) return;

    let cancelled = false;
    initialRestoredRef.current = false;
    setRendered(false);
    setRestored(false);
    setRenderError('');
    host.innerHTML = '';
    styleEl.innerHTML = '';

    (async () => {
      try {
        const buffer = await blob.arrayBuffer();
        if (cancelled) return;
        await renderAsync(buffer, host, styleEl, {
          className: 'slidemind-docx-ooxml',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        });
        if (cancelled) return;

        const sections = Array.from(
          host.querySelectorAll<HTMLElement>('section.slidemind-docx-ooxml'),
        );
        sectionElsRef.current = sections;

        const firstSection = sections[0];
        const pageW = Math.max(320, Math.round(firstSection?.offsetWidth || host.scrollWidth || 794));
        const totalH = Math.max(400, Math.round(host.scrollHeight || firstSection?.offsetHeight || 1123));
        setNaturalSize({ width: pageW, height: totalH });
        onPageBaseSizeRef.current?.(pageW);

        if (sections.length > 1) {
          onPageCountChangeRef.current?.(sections.length);
        } else {
          const approxPageH = Math.max(900, Math.round(pageW * 1.414));
          const estimated = Math.max(1, Math.ceil(totalH / approxPageH));
          onPageCountChangeRef.current?.(estimated);
        }

        const list = extractDocxHeadings(host);
        setHeadings(list);
        if (list.length > 0) setActiveHeadingId(list[0].id);
        setRendered(true);
      } catch (e) {
        if (!cancelled) {
          setRenderError(e instanceof Error ? e.message : 'Word 文档渲染失败');
          setRestored(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [blob]);

  // 首帧绘制前恢复上次精确阅读位置,彻底消除进入文档时闪现第 1 页残影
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
    const sections = sectionElsRef.current;
    if (sections.length > 1) {
      const target = sections[Math.min(sections.length - 1, Math.max(0, jumpRequest.page - 1))];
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

  // 滚动时实时同步当前页码与精确阅读进度(所有布局读取均在 rAF 内执行)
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

      const sections = sectionElsRef.current;
      let nextPage = pageNumberRef.current;

      if (sections.length > 1) {
        const containerRect = container.getBoundingClientRect();
        const anchorY = containerRect.top + container.clientHeight * 0.35;
        let bestDist = Number.POSITIVE_INFINITY;
        sections.forEach((sec, idx) => {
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

  const jumpToHeading = (id: string) => {
    const root = hostRef.current;
    if (!root) return;
    const target = root.querySelector(`[data-docx-heading="${id}"]`);
    if (target) {
      setActiveHeadingId(id);
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (!isWide) onCloseOutline();
    }
  };

  const scaledWidth = Math.round(naturalSize.width * scale);
  const scaledHeight = Math.round(naturalSize.height * scale);

  /* ==================== Word 批注：高亮 / 零闪烁手写 / 局部橡皮擦 ==================== */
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

  // IndexedDB 回流后清理已落库的乐观墨迹 & 结束橡皮提交态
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

  // 切换工具或文档时清理进行中状态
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

  /** 根据基准纵坐标 y 估算所属逻辑页码(1-based)，供批注列表分组与跳页使用 */
  const resolveLogicalPage = useCallback(
    (yPage: number): number => {
      const sections = sectionElsRef.current;
      const wrapper = wrapperRef.current;
      if (sections.length > 1 && wrapper && scale > 0) {
        const wRect = wrapper.getBoundingClientRect();
        const yClient = wRect.top + yPage * scale;
        for (let i = 0; i < sections.length; i++) {
          const r = sections[i].getBoundingClientRect();
          if (yClient <= r.bottom || i === sections.length - 1) {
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
        page: resolveLogicalPage(clamped.y + clamped.h / 2),
        type: 'highlight',
        color: highlightColor,
        rects: [clamped],
        pageWidth: naturalSize.width,
        pageHeight: naturalSize.height,
      }).catch((err) => {
        console.error('[SlideMind] Word 保存高亮失败:', err);
      });
    },
    [docId, scale, naturalSize, highlightColor, resolveLogicalPage],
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
          page: resolveLogicalPage(points[0].y),
          type: 'ink',
          color: inkColor,
          points,
          strokeWidth: inkStrokeWidth,
          pageWidth: naturalSize.width,
          pageHeight: naturalSize.height,
        },
        id,
      ).catch((err) => {
        console.error('[SlideMind] Word 保存墨迹失败:', err);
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
      console.error('[SlideMind] Word 擦除批注失败:', err);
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
      <div ref={styleRef} className="hidden" aria-hidden="true" />

      {/* 左侧大纲目录栏 */}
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
          aria-label="文档目录大纲"
          className={
            isWide
              ? 'flex h-full w-52 min-w-[208px] flex-col bg-[#f7f8fb] dark:bg-[#11141c]'
              : `absolute left-0 top-0 flex h-full w-60 max-w-[76%] flex-col bg-[#f7f8fb] pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-[#11141c] ${
                  outlineOpen ? 'translate-x-0' : '-translate-x-full'
                }`
          }
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200/70 px-3 dark:border-white/[0.06]">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">文档目录</span>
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
            {headings.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-slate-400 dark:text-slate-500">
                该文档未检测到标题层级
              </p>
            ) : (
              headings.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => jumpToHeading(h.id)}
                  style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                  className={`block w-full truncate rounded-lg py-1.5 pr-2 text-left text-xs transition-colors ${
                    activeHeadingId === h.id
                      ? 'bg-slate-200/85 font-medium text-slate-900 dark:bg-white/[0.15] dark:text-white'
                      : 'text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {h.text}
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
                className="slidemind-docx-stage origin-top-left transition-[filter] duration-250"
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
                  const extraCss = styleRef.current
                    ? Array.from(styleRef.current.querySelectorAll('style'))
                        .map((s) => s.textContent ?? '')
                        .join('\n')
                    : '';
                  onSelectionComplete(hostRef.current, unscaledRect, extraCss);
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

          {/* 舞台级手写与橡皮手势层(支持跨页无缝书写与局部擦除) */}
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
