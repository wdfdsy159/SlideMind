import type { ReactNode, RefObject } from 'react';
import type { SelectionTool } from './SelectionLayer';
import { IconCropRect, IconHand, IconLasso } from '../common/Icons';

const TOOLS: Array<{
  key: SelectionTool;
  icon: ReactNode;
  label: string;
  hint: string;
}> = [
  {
    key: 'browse',
    icon: <IconHand size={15} />,
    label: '浏览',
    hint: '浏览模式：手指或触控笔上下丝滑滚动 / 双指捏合缩放；切换框选或套索即可圈选提问',
  },
  {
    key: 'rect',
    icon: <IconCropRect size={15} />,
    label: '框选',
    hint: '矩形框选：拖拽截取任意区域向 AI 提问',
  },
  {
    key: 'lasso',
    icon: <IconLasso size={15} />,
    label: '套索',
    hint: '自由套索：手绘圈出目标公式、图表或段落',
  },
];

interface FloatingToolbarProps {
  tool: SelectionTool;
  onChange: (tool: SelectionTool) => void;
  /** 外层定位容器 ref，供侧栏开合时做纯 GPU translate3d 同步滑移 */
  containerRef?: RefObject<HTMLDivElement>;
}

/**
 * 底部悬浮毛玻璃胶囊工具栏:带真实滑动块(sliding pill)过渡。
 */
export default function FloatingToolbar({ tool, onChange, containerRef }: FloatingToolbarProps) {
  const activeIndex = Math.max(
    0,
    TOOLS.findIndex((t) => t.key === tool),
  );

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-x-0 bottom-[calc(1.25rem+var(--safe-bottom))] z-20 flex justify-center"
    >
      <div
        className="sm-float-enter pointer-events-auto relative flex items-center rounded-full border border-slate-200/80 bg-white/88 p-1 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18)] backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#161922]/90 dark:shadow-[0_16px_40px_-8px_rgba(0,0,0,0.65)]"
        role="toolbar"
        aria-label="圈选与浏览模式切换"
      >
        {/* 滑动高亮胶囊背景(柔和阶调对比,浅色略暗于白、深色略亮于黑) */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/3)] rounded-full bg-slate-200/90 ring-1 ring-slate-300/70 transition-transform duration-260 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-white/[0.16] dark:ring-white/[0.14]"
          style={{ transform: `translateX(${activeIndex * 100}%)` }}
        />

        {TOOLS.map((t) => {
          const active = tool === t.key;
          return (
            <button
              key={t.key}
              type="button"
              title={t.hint}
              aria-label={t.hint}
              aria-pressed={active}
              onClick={() => onChange(t.key)}
              className={`relative z-10 flex w-21 items-center justify-center gap-1.5 rounded-full py-2 text-xs font-medium transition-colors duration-200 ${
                active
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
