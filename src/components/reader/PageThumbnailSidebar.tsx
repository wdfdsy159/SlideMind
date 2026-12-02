import { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { renderPageThumbnail } from '../../lib/pdf/render';
import { IconX } from '../common/Icons';

interface PageThumbnailSidebarProps {
  pdf: PDFDocumentProxy | null;
  totalPages: number;
  currentPage: number;
  open: boolean;
  isWide: boolean;
  paperInverted: boolean;
  onSelectPage: (page: number) => void;
  onClose: () => void;
}

/**
 * 左侧 PPT 风格页面缩略图预览栏:
 *  - 使用 IntersectionObserver 按需懒渲染可见缩略图,串行队列控制内存峰值(百页课件零卡顿);
 *  - 当前页自动高亮并滚入视野,点击任意缩略图快速跳转定位。
 */
export default function PageThumbnailSidebar({
  pdf,
  totalPages,
  currentPage,
  open,
  isWide,
  paperInverted,
  onSelectPage,
  onClose,
}: PageThumbnailSidebarProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<number, HTMLButtonElement>());
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2, 3, 4, 5]));
  const renderedRef = useRef(new Set<number>());
  const renderingRef = useRef(false);
  const queueRef = useRef<number[]>([]);

  const pages = useMemo(
    () => Array.from({ length: Math.max(0, totalPages) }, (_, i) => i + 1),
    [totalPages],
  );

  // 切换文档时重置缩略图缓存与队列
  useEffect(() => {
    setThumbs({});
    renderedRef.current.clear();
    queueRef.current = [];
    renderingRef.current = false;
  }, [pdf]);

  // 监听预览栏内哪些页进入视野
  useEffect(() => {
    if (!open || !listRef.current || totalPages <= 0) return;
    const root = listRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.thumbPage);
            if (!p) continue;
            if (entry.isIntersecting && !next.has(p)) {
              next.add(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '260px 0px', threshold: 0.01 },
    );

    for (const el of itemRefs.current.values()) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [open, totalPages]);

  // 串行队列渲染进入视野的缩略图,避免同时解码几十页导致平板卡顿
  useEffect(() => {
    if (!open || !pdf) return;
    let cancelled = false;

    const candidates = [...visiblePages]
      .filter((p) => p >= 1 && p <= totalPages && !renderedRef.current.has(p))
      .sort((a, b) => Math.abs(a - currentPage) - Math.abs(b - currentPage));

    for (const p of candidates) {
      if (!queueRef.current.includes(p)) {
        queueRef.current.push(p);
      }
    }

    const drain = async () => {
      if (renderingRef.current) return;
      renderingRef.current = true;
      try {
        while (!cancelled && queueRef.current.length > 0) {
          const nextPage = queueRef.current.shift()!;
          if (renderedRef.current.has(nextPage)) continue;
          try {
            const dataUrl = await renderPageThumbnail(pdf, nextPage, 180);
            if (cancelled) break;
            renderedRef.current.add(nextPage);
            setThumbs((prev) => (prev[nextPage] ? prev : { ...prev, [nextPage]: dataUrl }));
          } catch {
            // 单页缩略图失败不影响其他页
          }
        }
      } finally {
        renderingRef.current = false;
      }
    };

    void drain();
    return () => {
      cancelled = true;
    };
  }, [open, pdf, visiblePages, totalPages, currentPage]);

  // 当前页变化时,自动将对应缩略图滚入视野
  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current.get(currentPage);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [currentPage, open]);

  return (
    <div
      aria-hidden={!open}
      className={
        isWide
          ? `relative h-full shrink-0 overflow-hidden transition-[width,opacity,border-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open
                ? 'w-44 border-r border-slate-200/80 opacity-100 dark:border-white/[0.07]'
                : 'pointer-events-none w-0 border-r-0 border-transparent opacity-0'
            }`
          : `fixed inset-0 z-30 transition-opacity duration-300 ease-out ${
              open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
            }`
      }
    >
      {/* 窄屏抽屉遮罩 */}
      <div
        className={`absolute inset-0 bg-slate-950/35 backdrop-blur-[2px] ${isWide ? 'hidden' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* 缩略图面板主体 */}
      <aside
        aria-label="页面缩略图预览"
        className={
          isWide
            ? 'flex h-full w-44 min-w-[176px] flex-col bg-[#f7f8fb] dark:bg-[#11141c]'
            : `absolute left-0 top-0 flex h-full w-52 max-w-[72%] flex-col bg-[#f7f8fb] pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-[#11141c] ${
                open ? 'translate-x-0' : '-translate-x-full'
              }`
        }
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200/70 px-3 dark:border-white/[0.06]">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">页面预览</span>
            <span className="rounded-full bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-500 dark:bg-white/[0.07] dark:text-slate-400">
              {totalPages}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="收起页面预览"
            title="收起页面预览"
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-white/[0.07] dark:hover:text-slate-200"
          >
            <IconX size={14} />
          </button>
        </div>

        <div
          ref={listRef}
          className="flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-2.5 py-3"
          style={{ WebkitOverflowScrolling: 'touch' }}
        >
          {pages.map((page) => {
            const active = page === currentPage;
            const thumbUrl = thumbs[page];
            return (
              <button
                key={page}
                type="button"
                data-thumb-page={page}
                ref={(el) => {
                  if (el) itemRefs.current.set(page, el);
                  else itemRefs.current.delete(page);
                }}
                onClick={() => {
                  onSelectPage(page);
                  if (!isWide) onClose();
                }}
                className={`group flex w-full flex-col items-center gap-1.5 rounded-xl p-1.5 text-left transition-all duration-150 ${
                  active
                    ? 'bg-indigo-50/90 ring-2 ring-indigo-500/80 dark:bg-indigo-500/15 dark:ring-indigo-400/80'
                    : 'hover:bg-slate-200/60 dark:hover:bg-white/[0.05]'
                }`}
              >
                <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg bg-white shadow-xs ring-1 ring-black/[0.06] dark:bg-[#191d27] dark:ring-white/[0.08]">
                  {thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={`第 ${page} 页`}
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-contain"
                      style={
                        paperInverted
                          ? { filter: 'invert(0.91) hue-rotate(180deg) contrast(0.96)' }
                          : undefined
                      }
                    />
                  ) : (
                    <div className="h-full w-full bg-slate-100/80 sm-shimmer dark:bg-white/[0.04]" />
                  )}
                </div>
                <span
                  className={`text-[11px] font-medium tabular-nums ${
                    active
                      ? 'text-indigo-600 dark:text-indigo-300'
                      : 'text-slate-500 group-hover:text-slate-700 dark:text-slate-400 dark:group-hover:text-slate-200'
                  }`}
                >
                  {page}
                </span>
              </button>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
