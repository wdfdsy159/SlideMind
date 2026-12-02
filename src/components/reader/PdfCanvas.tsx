import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import { IconAlert, IconRefresh } from '../common/Icons';
import { useZoomableViewport, type LiveResizeController } from '../../hooks/useZoomableViewport';
import SelectionLayer, { type CropRectCss, type SelectionTool } from './SelectionLayer';

export interface JumpRequest {
  page: number;
  seq: number;
  instant?: boolean;
}

interface PdfCanvasProps {
  pdf: PDFDocumentProxy;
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
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  resizeControllerRef?: MutableRefObject<LiveResizeController | null>;
  onPageChange: (page: number) => void;
  onPageBaseSize?: (baseWidth: number) => void;
  onScrollRatioChange?: (ratio: number) => void;
  onInitialRestoreDone?: () => void;
  /** 首屏目标页实际绘制上屏后回调,用于平滑淡出进场快照 */
  onCurrentPageRendered?: () => void;
  onSelectionComplete: (page: number, canvas: HTMLCanvasElement, rect: CropRectCss) => void;
  onPinchCommit: (nextScale: number) => void;
}

interface PageBaseSize {
  width: number;
  height: number;
}

interface PdfPageItemProps {
  pdf: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  baseSize: PageBaseSize;
  shouldRender: boolean;
  isCurrentPage: boolean;
  paperInverted: boolean;
  tool: SelectionTool;
  onPageMeasured: (pageNum: number, size: PageBaseSize) => void;
  onPageRendered: (pageNum: number) => void;
  onSelectionComplete: (pageNum: number, canvas: HTMLCanvasElement, rect: CropRectCss) => void;
}

/**
 * 单页虚拟化画布项:
 *  - 仅在进入可视缓冲区(shouldRender=true)时挂载并渲染 canvas;
 *  - 滑出视野较远时卸载并清零画布尺寸,确保百页 PDF 在安卓平板上低显存、零 OOM。
 */
const PdfPageItem = memo(function PdfPageItem({
  pdf,
  pageNum,
  scale,
  baseSize,
  shouldRender,
  isCurrentPage,
  paperInverted,
  tool,
  onPageMeasured,
  onPageRendered,
  onSelectionComplete,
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
          <SelectionLayer tool={tool} onSelectionComplete={handleSelect} />
          {renderError && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-[3px] bg-white/92 p-6 text-center backdrop-blur-xs dark:bg-[#14171f]/92">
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
  totalPages,
  pageNumber,
  jumpRequest,
  scale,
  scaleReady = true,
  initialScrollRatio = null,
  paperInverted = false,
  tool,
  scrollRef,
  resizeControllerRef,
  onPageChange,
  onPageBaseSize,
  onScrollRatioChange,
  onInitialRestoreDone,
  onCurrentPageRendered,
  onSelectionComplete,
  onPinchCommit,
}: PdfCanvasProps) {
  const [defaultBaseSize, setDefaultBaseSize] = useState<PageBaseSize>({ width: 612, height: 792 });
  const [pageSizes, setPageSizes] = useState<Record<number, PageBaseSize>>({});
  const [nearPages, setNearPages] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [restored, setRestored] = useState(false);
  const [renderedPages, setRenderedPages] = useState<Set<number>>(() => new Set());
  const [firstPaintDone, setFirstPaintDone] = useState(false);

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
    setNearPages(new Set([1, 2, 3]));
    pdf
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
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
      className={`h-full w-full overflow-auto overscroll-contain bg-[#eef0f4] transition-opacity duration-150 dark:bg-[#0b0d12] ${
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
                pageNum={p}
                scale={scale}
                baseSize={baseSize}
                shouldRender={shouldRender}
                isCurrentPage={p === pageNumber}
                paperInverted={paperInverted}
                tool={tool}
                onPageMeasured={handlePageMeasured}
                onPageRendered={handlePageRendered}
                onSelectionComplete={onSelectionComplete}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
