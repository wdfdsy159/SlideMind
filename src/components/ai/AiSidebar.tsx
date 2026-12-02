import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { UseFullBookAnalysisReturn } from '../../hooks/useFullBookAnalysis';
import { IconX } from '../common/Icons';
import AnalysisTab from './AnalysisTab';
import SelectionTab, { type PendingSelection } from './SelectionTab';

interface AiSidebarProps {
  docId: string;
  pdf: PDFDocumentProxy | null;
  currentPage: number;
  analysis: UseFullBookAnalysisReturn;
  apiConfigured: boolean;
  selection: PendingSelection | null;
  onClearSelection: () => void;
  onOpenSettings: () => void;
  onJumpToPage: (page: number) => void;
  /** 窄屏抽屉模式下传入,用于展示顶部关闭按钮 */
  onClose?: () => void;
}

/**
 * AI 助读侧边栏:
 *  - 顶部采用滑动分段控制器(Segmented Control),去除重复二级标题;
 *  - 内部双 Tab 常驻挂载,切换仅做透明度与可见性过渡,绝不中断流式输出。
 */
export default function AiSidebar({
  docId,
  pdf,
  currentPage,
  analysis,
  apiConfigured,
  selection,
  onClearSelection,
  onOpenSettings,
  onJumpToPage,
  onClose,
}: AiSidebarProps) {
  const [tab, setTab] = useState<'analysis' | 'selection'>('analysis');

  useEffect(() => {
    setTab('analysis');
  }, [docId]);

  useEffect(() => {
    if (selection) setTab('selection');
  }, [selection]);

  const analysisBusy = analysis.runPhase !== 'idle';

  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-white dark:bg-[#11141c]"
      aria-label="AI 助读侧边栏"
    >
      {/* 极简分段切换器（与左侧 ReaderToolbar 3.25rem 高度对齐） */}
      <div className="flex h-[3.25rem] shrink-0 items-center gap-2 border-b border-slate-100 px-4 dark:border-white/[0.06]">
        <div className="relative grid flex-1 grid-cols-2 rounded-full bg-slate-100/90 p-1 dark:bg-white/[0.05]">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full bg-white shadow-xs transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-[#1d2230]"
            style={{ transform: tab === 'selection' ? 'translateX(100%)' : 'translateX(0%)' }}
          />

          <button
            type="button"
            onClick={() => setTab('analysis')}
            className={`relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1.5 text-xs font-medium transition-colors duration-200 ${
              tab === 'analysis'
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <span>全本解读</span>
            {analysisBusy && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('selection')}
            className={`relative z-10 flex items-center justify-center gap-1.5 rounded-full py-1.5 text-xs font-medium transition-colors duration-200 ${
              tab === 'selection'
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <span>圈选问答</span>
            {selection && (
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
            )}
          </button>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="收起 AI 侧栏"
            title="收起 AI 侧栏"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
          >
            <IconX size={16} />
          </button>
        )}
      </div>

      {/* 双 Tab 常挂载容器:位移动效 + 透明渐变,丝滑切换且永不断流 */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          aria-hidden={tab !== 'analysis'}
          className={`absolute inset-0 flex min-h-0 flex-col transition-[opacity,transform] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
            tab === 'analysis'
              ? 'pointer-events-auto translate-x-0 opacity-100'
              : 'pointer-events-none -translate-x-3 opacity-0'
          }`}
        >
          <AnalysisTab
            analysis={analysis}
            apiConfigured={apiConfigured}
            onOpenSettings={onOpenSettings}
          />
        </div>

        <div
          aria-hidden={tab !== 'selection'}
          className={`absolute inset-0 flex min-h-0 flex-col transition-[opacity,transform] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
            tab === 'selection'
              ? 'pointer-events-auto translate-x-0 opacity-100'
              : 'pointer-events-none translate-x-3 opacity-0'
          }`}
        >
          <SelectionTab
            docId={docId}
            pdf={pdf}
            currentPage={currentPage}
            apiConfigured={apiConfigured}
            selection={selection}
            onClearSelection={onClearSelection}
            onOpenSettings={onOpenSettings}
            onJumpToPage={onJumpToPage}
          />
        </div>
      </div>
    </aside>
  );
}
