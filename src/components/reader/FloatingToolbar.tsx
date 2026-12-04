import type { ReactNode, RefObject } from 'react';
import type { SelectionTool } from './SelectionLayer';
import {
  ANNOTATION_COLORS,
  DEFAULT_ERASER_SIZE,
  DEFAULT_HIGHLIGHT_COLOR,
  DEFAULT_INK_COLOR,
  DEFAULT_INK_STROKE_WIDTH,
  ERASER_SIZES,
  INK_STROKE_WIDTHS,
} from '../../db/annotationRepo';
import {
  IconCropRect,
  IconEraser,
  IconHand,
  IconHighlight,
  IconLasso,
  IconPen,
} from '../common/Icons';

const TOOLS: Array<{
  key: SelectionTool;
  icon: ReactNode;
  label: string;
  hint: string;
  /** 是否为批注工具(旋转页或 DOCX 上禁用) */
  annotation?: boolean;
}> = [
  {
    key: 'browse',
    icon: <IconHand size={15} />,
    label: '浏览',
    hint: '浏览模式：手指或触控笔上下丝滑滚动 / 双指捏合缩放；点按已有批注可改色或写笔记',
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
  {
    key: 'highlight',
    icon: <IconHighlight size={15} />,
    label: '高亮',
    hint: '矩形高亮：拖拽框选一段内容，松手后保存为批注（可在浏览模式点按改色、写笔记）',
    annotation: true,
  },
  {
    key: 'ink',
    icon: <IconPen size={15} />,
    label: '手写',
    hint: '手写墨迹：直接在页面上书写，抬笔后保存为一条墨迹批注',
    annotation: true,
  },
  {
    key: 'eraser',
    icon: <IconEraser size={15} />,
    label: '橡皮',
    hint: '橡皮擦：可调大小，指哪擦哪，滑动即可局部擦除墨迹或高亮',
    annotation: true,
  },
];

interface FloatingToolbarProps {
  tool: SelectionTool;
  onChange: (tool: SelectionTool) => void;
  /** 外层定位容器 ref，供侧栏开合时做纯 GPU translate3d 同步滑移 */
  containerRef?: RefObject<HTMLDivElement>;
  /** 当前页已旋转或为 DOCX 时禁用三个批注按钮 */
  annotationDisabled?: boolean;
  /** 禁用时的悬停/无障碍说明文案 */
  annotationDisabledReason?: string;
  /** 当前高亮颜色 */
  highlightColor?: string;
  onHighlightColorChange?: (color: string) => void;
  /** 当前手写墨迹颜色 */
  inkColor?: string;
  onInkColorChange?: (color: string) => void;
  /** 当前手写墨迹线宽(页面坐标单位) */
  inkStrokeWidth?: number;
  onInkStrokeWidthChange?: (width: number) => void;
  /** 当前橡皮擦直径(CSS 像素) */
  eraserSize?: number;
  onEraserSizeChange?: (size: number) => void;
}

/**
 * 底部悬浮毛玻璃胶囊工具栏:带真实滑动块(sliding pill)过渡。
 * 当激活「高亮」「手写」或「橡皮」工具时，上方自动浮现紧凑属性胶囊（选色 / 线宽 / 橡皮大小）。
 */
export default function FloatingToolbar({
  tool,
  onChange,
  containerRef,
  annotationDisabled = false,
  annotationDisabledReason = '该页已旋转，批注暂不支持（v1 只支持未旋转页面）',
  highlightColor = DEFAULT_HIGHLIGHT_COLOR,
  onHighlightColorChange,
  inkColor = DEFAULT_INK_COLOR,
  onInkColorChange,
  inkStrokeWidth = DEFAULT_INK_STROKE_WIDTH,
  onInkStrokeWidthChange,
  eraserSize = DEFAULT_ERASER_SIZE,
  onEraserSizeChange,
}: FloatingToolbarProps) {
  const activeIndex = Math.max(
    0,
    TOOLS.findIndex((t) => t.key === tool),
  );

  const showColorBar =
    !annotationDisabled &&
    ((tool === 'highlight' && onHighlightColorChange) ||
      (tool === 'ink' && onInkColorChange));
  const showEraserBar = !annotationDisabled && tool === 'eraser' && Boolean(onEraserSizeChange);
  const activeColor = tool === 'highlight' ? highlightColor : inkColor;
  const onPickColor = tool === 'highlight' ? onHighlightColorChange : onInkColorChange;

  /** 平板触控/手写笔下直接响应 pointerdown，绕过画布落笔后首击被 hover/click 吞掉的问题 */
  const bindTap = (action: () => void, disabled = false) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabled || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      // 仅保留键盘回车/空格无障碍触发(detail === 0)，指针已由 onPointerDown 立即响应
      if (disabled || e.detail !== 0) return;
      action();
    },
  });

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-x-0 bottom-[calc(1.25rem+var(--safe-bottom))] z-30 flex select-none flex-col items-center gap-2"
    >
      {showColorBar && onPickColor && (
        <div
          className="sm-float-enter pointer-events-auto flex touch-manipulation items-center gap-2 rounded-full border border-slate-200/80 bg-white/92 px-3 py-1.5 shadow-[0_10px_28px_-8px_rgba(15,23,42,0.18)] backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#161922]/92 dark:shadow-[0_14px_32px_-8px_rgba(0,0,0,0.65)]"
          role="group"
          aria-label={tool === 'highlight' ? '选择高亮颜色' : '选择墨迹颜色与粗细'}
        >
          <div className="flex items-center gap-1.5">
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`颜色 ${c}`}
                aria-pressed={activeColor === c}
                {...bindTap(() => onPickColor(c))}
                className={`h-5 w-5 rounded-full ring-2 ring-offset-2 ring-offset-white transition-transform hover:scale-110 dark:ring-offset-[#161922] ${
                  activeColor === c ? 'ring-slate-800 dark:ring-white' : 'ring-transparent'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>

          {tool === 'ink' && onInkStrokeWidthChange && (
            <>
              <span className="h-4 w-px bg-slate-200 dark:bg-white/[0.12]" aria-hidden="true" />
              <div className="flex items-center gap-1">
                {INK_STROKE_WIDTHS.map((w) => {
                  const selected = inkStrokeWidth === w;
                  const dotSize = w <= 1.5 ? 5 : w <= 2.5 ? 7 : 10;
                  return (
                    <button
                      key={w}
                      type="button"
                      aria-label={`线宽 ${w}`}
                      aria-pressed={selected}
                      {...bindTap(() => onInkStrokeWidthChange(w))}
                      className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                        selected
                          ? 'bg-slate-200/90 dark:bg-white/[0.18]'
                          : 'hover:bg-slate-100 dark:hover:bg-white/[0.08]'
                      }`}
                    >
                      <span
                        className="rounded-full"
                        style={{
                          width: dotSize,
                          height: dotSize,
                          backgroundColor: inkColor,
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {showEraserBar && onEraserSizeChange && (
        <div
          className="sm-float-enter pointer-events-auto flex touch-manipulation items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/92 px-3 py-1.5 shadow-[0_10px_28px_-8px_rgba(15,23,42,0.18)] backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#161922]/92 dark:shadow-[0_14px_32px_-8px_rgba(0,0,0,0.65)]"
          role="group"
          aria-label="选择橡皮擦大小"
        >
          <span className="pr-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            橡皮
          </span>
          {ERASER_SIZES.map((sz, idx) => {
            const selected = eraserSize === sz;
            const visualDiameter = 7 + idx * 4;
            return (
              <button
                key={sz}
                type="button"
                aria-label={`橡皮大小 ${sz}`}
                aria-pressed={selected}
                {...bindTap(() => onEraserSizeChange(sz))}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                  selected
                    ? 'bg-slate-200/90 ring-1 ring-slate-300 dark:bg-white/[0.18] dark:ring-white/25'
                    : 'hover:bg-slate-100 dark:hover:bg-white/[0.08]'
                }`}
              >
                <span
                  className="rounded-full border-[1.5px] border-slate-700 bg-slate-400/20 dark:border-slate-200 dark:bg-white/15"
                  style={{ width: visualDiameter, height: visualDiameter }}
                />
              </button>
            );
          })}
        </div>
      )}

      <div
        className="sm-float-enter pointer-events-auto relative flex max-w-[calc(100%-16px)] touch-manipulation items-center rounded-full border border-slate-200/80 bg-white/88 p-1 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.18)] backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#161922]/90 dark:shadow-[0_16px_40px_-8px_rgba(0,0,0,0.65)]"
        role="toolbar"
        aria-label="圈选、浏览与批注模式切换"
      >
        {/* 滑动高亮胶囊背景(柔和阶调对比,浅色略暗于白、深色略亮于黑) */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/6)] rounded-full bg-slate-200/90 ring-1 ring-slate-300/70 transition-transform duration-260 ease-[cubic-bezier(0.32,0.72,0,1)] dark:bg-white/[0.16] dark:ring-white/[0.14]"
          style={{ transform: `translateX(${activeIndex * 100}%)` }}
        />

        {TOOLS.map((t) => {
          const active = tool === t.key;
          const disabled = Boolean(t.annotation && annotationDisabled);
          return (
            <button
              key={t.key}
              type="button"
              title={disabled ? annotationDisabledReason : t.hint}
              aria-label={disabled ? annotationDisabledReason : t.hint}
              aria-pressed={active}
              disabled={disabled}
              {...bindTap(() => onChange(t.key), disabled)}
              className={`relative z-10 flex w-14 items-center justify-center gap-1 whitespace-nowrap rounded-full py-2 text-xs font-medium transition-colors duration-200 sm:w-16 ${
                disabled
                  ? 'cursor-not-allowed text-slate-300 dark:text-slate-600'
                  : active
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
