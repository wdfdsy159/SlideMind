import { useEffect, useRef, useState } from 'react';

/** 圈选防误触最小宽高阈值(CSS 像素):小于此值判定为轻点误触,直接取消选区 */
const MIN_SELECTION_SIZE_PX = 20;
/** 高亮防误触最小宽高阈值(CSS 像素):允许标出较矮的单行文字(80%~100% 缩放下单行常为 10~14px) */
const MIN_HIGHLIGHT_WIDTH_PX = 10;
const MIN_HIGHLIGHT_HEIGHT_PX = 6;

export type SelectionTool = 'browse' | 'rect' | 'lasso' | 'highlight' | 'ink' | 'eraser';

export interface CropRectCss {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 套索模式下的自由闭合多边形顶点(相对画布 CSS 坐标),裁剪时仅保留套索内部像素 */
  polygon?: Array<{ x: number; y: number }>;
}

interface SelectionLayerProps {
  tool: SelectionTool;
  onSelectionComplete: (rect: CropRectCss) => void;
  /**
   * 批注高亮完成回调(与 AI 圈选的 onSelectionComplete 严格分开):
   *  tool === 'highlight' 松手后调这里,传回相对当前页的 CSS 坐标矩形,
   *  由调用方换算成基准视口坐标再落库;绝不触发 AI 提问。
   *  ink / eraser 不走本层,由上方的 AnnotationOverlay 处理。
   */
  onAnnotationComplete?: (rect: CropRectCss) => void;
  /** 高亮拖拽预览颜色 */
  highlightColor?: string;
  /** 旋转页等不支持批注的页面上禁用 highlight 拖拽 */
  highlightDisabled?: boolean;
}

type Preview =
  | { type: 'rect'; rect: CropRectCss }
  | { type: 'lasso'; points: Array<{ x: number; y: number }> }
  | null;

/**
 * 单页圈选交互层(适配连续上下滚动):
 *  - browse 模式下放行单指 touch(touch-action: pan-x pan-y),交由浏览器/WebView 原生丝滑惯性滚动;
 *    触控笔(pen)与鼠标(mouse)落笔可直接框选;
 *  - rect / lasso 模式下接管所有指针(touch-action: none),绘制框选/套索区域;
 *  - 绑定 activePointerIdRef 主指针:书写中途手掌落屏/抬起/cancel 不会提前结束框选。
 */
export default function SelectionLayer({
  tool,
  onSelectionComplete,
  onAnnotationComplete,
  highlightColor = '#FACC15',
  highlightDisabled = false,
}: SelectionLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const drawPathRef = useRef<Array<{ x: number; y: number }>>([]);
  const previewRafRef = useRef(0);
  const [preview, setPreview] = useState<Preview>(null);

  /** 事件坐标 → 钳制在当前页画布范围内的局部 CSS 坐标 */
  const getClampedLocalPos = (e: React.PointerEvent) => {
    const rect = layerRef.current!.getBoundingClientRect();
    const x = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
    const y = Math.min(rect.height, Math.max(0, e.clientY - rect.top));
    return { x, y };
  };

  const schedulePreview = (next: Preview) => {
    if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
    previewRafRef.current = requestAnimationFrame(() => {
      previewRafRef.current = 0;
      setPreview(next);
    });
  };

  const clearPreviewNow = () => {
    if (previewRafRef.current) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = 0;
    }
    setPreview(null);
  };

  useEffect(() => {
    return () => {
      if (previewRafRef.current) {
        cancelAnimationFrame(previewRafRef.current);
        previewRafRef.current = 0;
      }
    };
  }, []);

  // 工具切换时清理进行中的框选预览
  useEffect(() => {
    activePointerIdRef.current = null;
    drawStartRef.current = null;
    drawPathRef.current = [];
    clearPreviewNow();
  }, [tool]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;

    // 仅在框选/套索/高亮模式下绘制;浏览模式下放行手指与触控笔,避免误出选区方框;
    // ink / eraser 由上方的 AnnotationOverlay 接管,旋转页上禁用高亮拖拽
    if (
      tool === 'browse' ||
      tool === 'ink' ||
      tool === 'eraser' ||
      (tool === 'highlight' && highlightDisabled)
    ) {
      return;
    }

    // 已有活跃绘制指针时(如触控笔绘制中途手掌触屏),忽略副指针
    if (activePointerIdRef.current !== null) return;

    e.preventDefault();
    const layer = layerRef.current!;
    try {
      layer.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const local = getClampedLocalPos(e);
    activePointerIdRef.current = e.pointerId;
    drawStartRef.current = local;
    drawPathRef.current = [local];
    schedulePreview(
      tool === 'lasso'
        ? { type: 'lasso', points: [local] }
        : { type: 'rect', rect: { x: local.x, y: local.y, w: 0, h: 0 } },
    );
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current || !drawStartRef.current) return;
    const local = getClampedLocalPos(e);
    drawPathRef.current.push(local);
    if (tool === 'lasso') {
      schedulePreview({ type: 'lasso', points: [...drawPathRef.current] });
    } else {
      const start = drawStartRef.current;
      schedulePreview({
        type: 'rect',
        rect: {
          x: Math.min(start.x, local.x),
          y: Math.min(start.y, local.y),
          w: Math.abs(local.x - start.x),
          h: Math.abs(local.y - start.y),
        },
      });
    }
  };

  const finishDraw = (endPos?: { x: number; y: number }) => {
    const start = drawStartRef.current;
    drawStartRef.current = null;
    activePointerIdRef.current = null;
    let rect: CropRectCss | null = null;
    const path = endPos ? [...drawPathRef.current, endPos] : drawPathRef.current;
    if (tool === 'lasso' && path.length >= 3) {
      const xs = path.map((p) => p.x);
      const ys = path.map((p) => p.y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      rect = {
        x,
        y,
        w: Math.max(...xs) - x,
        h: Math.max(...ys) - y,
        polygon: path,
      };
    } else if (tool !== 'lasso' && start && path.length > 0) {
      const last = path[path.length - 1];
      rect = {
        x: Math.min(start.x, last.x),
        y: Math.min(start.y, last.y),
        w: Math.abs(last.x - start.x),
        h: Math.abs(last.y - start.y),
      };
    }
    drawPathRef.current = [];
    clearPreviewNow();
    if (!rect) return;
    // 高亮走批注回调落库,不触发 AI 圈选提问;支持较矮的单行高亮
    if (tool === 'highlight') {
      if (rect.w < MIN_HIGHLIGHT_WIDTH_PX || rect.h < MIN_HIGHLIGHT_HEIGHT_PX) {
        return;
      }
      onAnnotationComplete?.(rect);
      return;
    }
    if (rect.w < MIN_SELECTION_SIZE_PX || rect.h < MIN_SELECTION_SIZE_PX) {
      return;
    }
    onSelectionComplete(rect);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    finishDraw(getClampedLocalPos(e));
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    if (e.pointerId !== activePointerIdRef.current) return;
    activePointerIdRef.current = null;
    drawStartRef.current = null;
    drawPathRef.current = [];
    clearPreviewNow();
  };

  return (
    <div
      ref={layerRef}
      className="absolute inset-0 z-10"
      style={{
        touchAction:
          tool === 'browse' ||
          tool === 'ink' ||
          tool === 'eraser' ||
          (tool === 'highlight' && highlightDisabled)
            ? 'pan-x pan-y'
            : 'none',
        cursor:
          tool === 'browse' || (tool === 'highlight' && highlightDisabled)
            ? 'default'
            : 'crosshair',
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        {preview?.type === 'rect' && (
          <g>
            <rect
              x={preview.rect.x}
              y={preview.rect.y}
              width={preview.rect.w}
              height={preview.rect.h}
              fill={tool === 'highlight' ? highlightColor : 'rgba(79,70,229,0.10)'}
              fillOpacity={tool === 'highlight' ? 0.35 : 1}
              stroke={tool === 'highlight' ? highlightColor : '#4f46e5'}
              strokeWidth="1.5"
              rx="4"
            />
          </g>
        )}
        {preview?.type === 'lasso' && (
          <polygon
            points={preview.points.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="rgba(79,70,229,0.14)"
            stroke="#4f46e5"
            strokeWidth="1.75"
            strokeDasharray="5 3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
    </div>
  );
}
