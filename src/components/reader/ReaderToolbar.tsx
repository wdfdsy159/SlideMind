import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import {
  IconArrowLeft,
  IconChevronLeft,
  IconChevronRight,
  IconContrast,
  IconMinus,
  IconMoon,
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
  onBack: () => void;
  onToggleThumbnails: () => void;
  onGoToPage: (page: number) => void;
  onZoom: (direction: 1 | -1) => void;
  onResetZoom: () => void;
  onTogglePaperInverted: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  headerLeftClipRef?: RefObject<HTMLDivElement>;
  headerBgRef?: RefObject<HTMLDivElement>;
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
  onBack,
  onToggleThumbnails,
  onGoToPage,
  onZoom,
  onResetZoom,
  onTogglePaperInverted,
  onToggleTheme,
  onOpenSettings,
  onToggleSidebar,
  headerLeftClipRef,
  headerBgRef,
  centerGroupRef,
  rightGroupRef,
}: ReaderToolbarProps) {
  const [pageInput, setPageInput] = useState(String(pageNumber));
  useEffect(() => setPageInput(String(pageNumber)), [pageNumber]);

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

  return (
    <header
      style={{ height: 'calc(3.25rem + var(--safe-top))' }}
      className="relative z-20 flex shrink-0 items-center justify-between gap-2 overflow-hidden px-2.5 pt-[var(--safe-top)]"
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

      {/* 右侧:纸张反色 / 主题 / 模型设置 / 侧栏展开折叠 */}
      <div ref={rightGroupRef} className="flex flex-1 items-center justify-end gap-1">
        <button
          type="button"
          onClick={onTogglePaperInverted}
          aria-label="深色纸张护眼滤镜"
          title={paperInverted ? '关闭深色纸张滤镜' : '开启深色纸张护眼滤镜（不影响截图原色）'}
          className={`flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full transition-all active:scale-95 ${
            paperInverted
              ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-white'
          }`}
        >
          <IconContrast size={16} />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full text-slate-500 transition-all hover:bg-slate-100 hover:text-slate-900 active:scale-95 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-white"
        >
          {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="设置（模型与提示词）"
          title="设置（模型与提示词）"
          className="relative flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full text-slate-500 transition-all hover:bg-slate-100 hover:text-slate-900 active:scale-95 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-white"
        >
          <IconSettings size={16} />
          {!apiConfigured && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? '收起 AI 侧栏' : '展开 AI 侧栏'}
          title={sidebarOpen ? '收起 AI 侧栏' : '展开 AI 侧栏'}
          className={`relative flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-all active:scale-95 ${
            sidebarOpen
              ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/80 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.15]'
              : 'border border-slate-200/80 bg-white/80 text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white'
          }`}
        >
          <IconSidebarRight size={15} className="shrink-0" />
          <span className="hidden whitespace-nowrap md:inline">AI 助读</span>
          {aiBusy && !sidebarOpen && (
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-indigo-500" />
          )}
        </button>
      </div>
    </header>
  );
}
