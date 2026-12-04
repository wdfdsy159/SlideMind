import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  IconArrowLeft,
  IconBookOpen,
  IconChevronLeft,
  IconChevronRight,
  IconContrast,
  IconList,
  IconMinus,
  IconMoon,
  IconMoreHorizontal,
  IconPlus,
  IconSettings,
  IconSidebarLeft,
  IconSidebarRight,
  IconSun,
} from '../common/Icons';

interface ReaderToolbarProps {
  title: string;
  pageNumber: number;
  pageCount: number;
  scale: number;
  thumbnailsOpen: boolean;
  sidebarOpen: boolean;
  isWide: boolean;
  aiBusy: boolean;
  apiConfigured: boolean;
  paperInverted: boolean;
  theme: 'light' | 'dark';
  /** 是否显示批注列表入口(v1 仅 PDF 支持,DOCX 隐藏) */
  showAnnotations?: boolean;
  /** 当前文档批注条数(0 时不显示角标) */
  annotationCount?: number;
  annotationListOpen?: boolean;
  /** 当前文档卡片条数(0 时不显示角标) */
  cardCount?: number;
  flashcardPanelOpen?: boolean;
  onBack: () => void;
  onToggleThumbnails: () => void;
  onGoToPage: (page: number) => void;
  onZoom: (direction: 1 | -1) => void;
  onResetZoom: () => void;
  onTogglePaperInverted: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onToggleAnnotationList?: () => void;
  onToggleFlashcardPanel?: () => void;
  headerLeftClipRef?: RefObject<HTMLDivElement>;
  headerBgRef?: RefObject<HTMLDivElement>;
  titleRef?: RefObject<HTMLHeadingElement>;
  centerGroupRef?: RefObject<HTMLDivElement>;
  rightGroupRef?: RefObject<HTMLDivElement>;
}

export default function ReaderToolbar({
  title,
  pageNumber,
  pageCount,
  scale,
  thumbnailsOpen,
  sidebarOpen,
  isWide,
  aiBusy,
  apiConfigured,
  paperInverted,
  theme,
  showAnnotations = true,
  annotationCount = 0,
  annotationListOpen = false,
  cardCount = 0,
  flashcardPanelOpen = false,
  onBack,
  onToggleThumbnails,
  onGoToPage,
  onZoom,
  onResetZoom,
  onTogglePaperInverted,
  onToggleTheme,
  onOpenSettings,
  onToggleSidebar,
  onToggleAnnotationList,
  onToggleFlashcardPanel,
  headerLeftClipRef,
  headerBgRef,
  titleRef,
  centerGroupRef,
  rightGroupRef,
}: ReaderToolbarProps) {
  const [pageInput, setPageInput] = useState(String(pageNumber));
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => setPageInput(String(pageNumber)), [pageNumber]);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  const commitPageInput = () => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(pageNumber));
      return;
    }
    onGoToPage(Math.min(Math.max(1, parsed), pageCount));
  };

  const displayTitle = title.replace(/\.(pdf|docx)$/i, '');
  const progressPct = pageCount > 0 ? Math.min(100, Math.max(0, (pageNumber / pageCount) * 100)) : 0;
  const arcActive = isWide && sidebarOpen;
  /** 右侧 AI 侧栏展开时自动紧凑化按钮(隐藏文字仅留图标+角标),避免挤压顶栏 */
  const compactActions = sidebarOpen;

  return (
    <header
      style={{ height: 'calc(3.25rem + var(--safe-top))' }}
      className="relative z-20 flex shrink-0 items-center justify-between gap-2 px-2.5 pt-[var(--safe-top)]"
    >
      {/*
        左侧圆弧裁剪壳 + 独立 GPU 毛玻璃背景层(左侧留出 480px 出血余量):
        - AI 助读收起时左右两侧均紧贴窗口呈直角(0px);
        - AI 助读展开时右侧随侧栏同步左移、左右两端同步从直角丝滑过渡为 26px 对称同心圆弧。
      */}
      <div
        ref={headerLeftClipRef}
        aria-hidden="true"
        style={{
          left: arcActive ? 2 : 0,
          right: 0,
          top: 0,
          bottom: 0,
          borderTopLeftRadius: arcActive ? '26px' : '0px',
          borderBottomLeftRadius: arcActive ? '26px' : '0px',
        }}
        className={`pointer-events-none absolute -z-10 overflow-hidden transition-[border-radius,border-color] duration-320 ease-[cubic-bezier(0.32,0.72,0,1)] ${
          arcActive
            ? 'border-l border-slate-200/80 dark:border-white/[0.07]'
            : 'border-l border-l-transparent'
        }`}
      >
        <div
          ref={headerBgRef}
          style={{
            left: -480,
            right: arcActive ? 2 : 0,
            top: 0,
            bottom: 0,
            borderTopRightRadius: arcActive ? '26px' : '0px',
            borderBottomRightRadius: arcActive ? '26px' : '0px',
          }}
          className={`pointer-events-none absolute border-b border-slate-200/80 bg-white/85 backdrop-blur-xl transition-[border-radius,border-color] duration-320 ease-[cubic-bezier(0.32,0.72,0,1)] dark:border-white/[0.07] dark:bg-[#11141c]/85 ${
            arcActive
              ? 'border-r shadow-[2px_2px_12px_-4px_rgba(15,23,42,0.08)] dark:shadow-[2px_2px_16px_-4px_rgba(0,0,0,0.45)]'
              : 'border-r border-r-transparent'
          }`}
        >
          {/* 底部极细阅读进度线(对齐可视左起点 480px) */}
          <div
            style={{ left: 480 }}
            className="pointer-events-none absolute right-0 bottom-0 h-[1.5px] overflow-hidden bg-transparent"
          >
            <div
              className="h-full bg-slate-900/35 transition-[width] duration-300 ease-out dark:bg-white/35"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* 左侧:返回 + 缩略图预览开关 + 标题 */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <button
          type="button"
          onClick={onBack}
          title="返回书库"
          aria-label="返回书库"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-600 transition-all hover:bg-slate-100 hover:text-slate-900 active:scale-95 dark:text-slate-300 dark:hover:bg-white/[0.07] dark:hover:text-white"
        >
          <IconArrowLeft size={17} />
        </button>
        <button
          type="button"
          onClick={onToggleThumbnails}
          title={thumbnailsOpen ? '收起页面预览' : '展开页面预览（PPT 缩略图）'}
          aria-label={thumbnailsOpen ? '收起页面预览' : '展开页面预览'}
          className={`flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full transition-all active:scale-95 ${
            thumbnailsOpen
              ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.07] dark:hover:text-white'
          }`}
        >
          <IconSidebarLeft size={16} />
        </button>
        <h1
          ref={titleRef}
          title={title}
          className="ml-0.5 truncate text-[13.5px] font-medium tracking-tight text-slate-800 dark:text-slate-100"
        >
          {displayTitle}
        </h1>
      </div>

      {/* 中部:胶囊化页码与缩放控制 */}
      <div ref={centerGroupRef} className="flex shrink-0 items-center gap-1.5">
        {/* 页码胶囊 */}
        <div className="flex h-8.5 items-center rounded-full border border-slate-200/80 bg-slate-50/80 px-1 dark:border-white/[0.08] dark:bg-white/[0.04]">
          <button
            type="button"
            aria-label="上一页"
            disabled={pageNumber <= 1}
            onClick={() => onGoToPage(pageNumber - 1)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-white hover:text-slate-900 disabled:opacity-25 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <IconChevronLeft size={15} />
          </button>
          <div className="flex items-center px-1 text-xs tabular-nums">
            <input
              type="text"
              inputMode="numeric"
              aria-label="当前页码"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={commitPageInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              className="w-8 rounded-md bg-transparent text-center font-medium text-slate-800 outline-none focus:bg-white focus:ring-1 focus:ring-slate-300 dark:text-slate-100 dark:focus:bg-white/10 dark:focus:ring-white/20"
            />
            <span className="text-slate-400 dark:text-slate-500">/</span>
            <span className="pl-1 pr-0.5 text-slate-500 dark:text-slate-400">{pageCount}</span>
          </div>
          <button
            type="button"
            aria-label="下一页"
            disabled={pageNumber >= pageCount}
            onClick={() => onGoToPage(pageNumber + 1)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-white hover:text-slate-900 disabled:opacity-25 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <IconChevronRight size={15} />
          </button>
        </div>

        {/* 缩放胶囊(点击百分比一键适配宽度) */}
        <div className="hidden h-8.5 items-center rounded-full border border-slate-200/80 bg-slate-50/80 px-1 sm:flex dark:border-white/[0.08] dark:bg-white/[0.04]">
          <button
            type="button"
            aria-label="缩小"
            onClick={() => onZoom(-1)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <IconMinus size={14} />
          </button>
          <button
            type="button"
            onClick={onResetZoom}
            title="点击重置为适配宽度"
            className="min-w-12 px-1 text-center text-xs font-medium tabular-nums text-slate-600 transition-colors hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => onZoom(1)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-600 transition-colors hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <IconPlus size={14} />
          </button>
        </div>
      </div>

      {/* 右侧:批注 / 闪卡 / AI 助读 / 更多(外观与设置) */}
      <div ref={rightGroupRef} className="flex min-w-0 flex-1 items-center justify-end gap-1">
        {showAnnotations && onToggleAnnotationList && (
          <button
            type="button"
            onClick={onToggleAnnotationList}
            aria-label={annotationListOpen ? '收起批注列表' : '展开批注列表'}
            title={annotationListOpen ? '收起批注列表' : '展开批注列表（导出 / 导入）'}
            className={`relative flex h-8.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-xs font-medium transition-all active:scale-95 ${
              compactActions ? 'px-2.5' : 'px-3'
            } ${
              annotationListOpen
                ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/80 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.15]'
                : 'border border-slate-200/80 bg-white/80 text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white'
            }`}
          >
            <IconList size={15} className="shrink-0" />
            {!compactActions && <span className="hidden whitespace-nowrap lg:inline">批注</span>}
            {annotationCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-semibold text-slate-900">
                {annotationCount > 99 ? '99+' : annotationCount}
              </span>
            )}
          </button>
        )}

        {onToggleFlashcardPanel && (
          <button
            type="button"
            onClick={onToggleFlashcardPanel}
            aria-label={flashcardPanelOpen ? '收起闪卡面板' : '展开闪卡面板'}
            title={flashcardPanelOpen ? '收起闪卡面板' : '展开闪卡面板（生成 / 学习 / 测验）'}
            className={`relative flex h-8.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-xs font-medium transition-all active:scale-95 ${
              compactActions ? 'px-2.5' : 'px-3'
            } ${
              flashcardPanelOpen
                ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/80 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.15]'
                : 'border border-slate-200/80 bg-white/80 text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white'
            }`}
          >
            <IconBookOpen size={15} className="shrink-0" />
            {!compactActions && <span className="hidden whitespace-nowrap lg:inline">闪卡</span>}
            {cardCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-400 px-1 text-[10px] font-semibold text-white">
                {cardCount > 99 ? '99+' : cardCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? '收起 AI 侧栏' : '展开 AI 侧栏'}
          title={sidebarOpen ? '收起 AI 侧栏' : '展开 AI 侧栏'}
          className={`relative flex h-8.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-xs font-medium transition-all active:scale-95 ${
            compactActions ? 'px-2.5' : 'px-3'
          } ${
            sidebarOpen
              ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/80 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.15]'
              : 'border border-slate-200/80 bg-white/80 text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white'
          }`}
        >
          <IconSidebarRight size={15} className="shrink-0" />
          {!compactActions && <span className="hidden whitespace-nowrap md:inline">AI 助读</span>}
          {aiBusy && !sidebarOpen && (
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-indigo-500" />
          )}
        </button>

        {/* 更多菜单:收纳纸张护眼滤镜 / 浅深色主题 / 模型设置 */}
        <div ref={moreRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-label="更多选项（外观与设置）"
            aria-expanded={moreOpen}
            title="更多选项（护眼滤镜 / 主题 / 设置）"
            className={`relative flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full transition-all active:scale-95 ${
              moreOpen
                ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-white'
            }`}
          >
            <IconMoreHorizontal size={16} />
            {!apiConfigured && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
            )}
          </button>

          {moreOpen && (
            <div
              role="menu"
              className="sm-float-enter absolute right-0 top-10 z-50 w-48 rounded-2xl border border-slate-200/80 bg-white/95 p-1.5 shadow-xl backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#171b26]/95"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onTogglePaperInverted();
                  setMoreOpen(false);
                }}
                className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.07]"
              >
                <span className="flex items-center gap-2">
                  <IconContrast size={15} className="text-slate-500 dark:text-slate-400" />
                  深色纸张滤镜
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    paperInverted
                      ? 'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-300'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {paperInverted ? '已开' : '已关'}
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onToggleTheme();
                  setMoreOpen(false);
                }}
                className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.07]"
              >
                <span className="flex items-center gap-2">
                  {theme === 'dark' ? (
                    <IconSun size={15} className="text-slate-500 dark:text-slate-400" />
                  ) : (
                    <IconMoon size={15} className="text-slate-500 dark:text-slate-400" />
                  )}
                  {theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
                </span>
              </button>

              <div className="my-1 border-t border-slate-200/70 dark:border-white/[0.07]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenSettings();
                }}
                className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.07]"
              >
                <span className="flex items-center gap-2">
                  <IconSettings size={15} className="text-slate-500 dark:text-slate-400" />
                  模型与接口设置
                </span>
                {!apiConfigured && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="尚未配置 API" />
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
