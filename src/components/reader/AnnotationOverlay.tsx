import { useEffect, useRef } from 'react';
import type { Annotation, AnnotationPoint } from '../../types/database';
import { DEFAULT_INK_COLOR, DEFAULT_INK_STROKE_WIDTH } from '../../db/annotationRepo';
import {
  clampPageValue,
  cssToPage,
  hitTestAnnotation,
  pageToCss,
} from '../../lib/pdf/coords';
import type { SelectionTool } from './SelectionLayer';

/** 浏览模式点按判定:移动小于该值(CSS 像素)才算点按 */
const TAP_MAX_MOVE_PX = 6;

export interface PendingInkStroke {
  id: string;
  points: AnnotationPoint[];
  color: string;
  strokeWidth: number;
}

interface AnnotationOverlayProps {
  annotations: Annotation[];
  /** 跨页橡皮擦拖动/提交期间由 PdfCanvas 下发的本页内存覆盖列表 */
  erasingOverride?: Annotation[] | null;
  /** 正在本页实时书写的墨迹段(基准视口坐标) */
  liveInkSegments?: AnnotationPoint[][];
  /** 已抬笔但尚未从 IndexedDB 回流的乐观墨迹(基准视口坐标) */
  pendingInkStrokes?: PendingInkStroke[];
  scale: number;
  baseSize: { width: number; height: number };
  /** 护眼深色纸张滤镜是否开启(决定高亮是否使用 multiply 混合模式) */
  paperInverted: boolean;
  /** 当前页已旋转(rotation !== 0):v1 批注只支持未旋转页 */
  rotated: boolean;
  tool: SelectionTool;
  inkColor?: string;
  inkStrokeWidth?: number;
  /** 闪烁目标批注 id(批注列表跳转时短暂高亮) */
  flashId?: string | null;
  /** 闪烁序号:同一条批注重复跳转时靠它重新触发动画 */
  flashSeq?: number;
  /** 浏览模式点按已有批注:打开改色/笔记/删除菜单 */
  onTapAnnotation: (ann: Annotation, clientX: number, clientY: number) => void;
}

/**
 * 单页批注渲染与浏览点按层(位于 SelectionLayer 之上,z-20):
 *  - ink / eraser 手势已上移至 PdfCanvas 舞台层统一接管(支持跨页无缝书写与擦除),
 *    因此本层在 ink / eraser / highlight / rect / lasso 模式下保持 pointer-events: none;
 *  - browse 模式仅在「本页有批注且未旋转」时开启指针事件做单指点按命中检测(打开批注菜单),
 *    双指捏合自动取消点按判定,touch-action 始终放行原生滚动。
 */
export default function AnnotationOverlay({
  annotations,
  erasingOverride = null,
  liveInkSegments,
  pendingInkStrokes,
  scale,
  baseSize,
  paperInverted,
  rotated,
  tool,
  inkColor = DEFAULT_INK_COLOR,
  inkStrokeWidth = DEFAULT_INK_STROKE_WIDTH,
  flashId = null,
  flashSeq = 0,
  onTapAnnotation,
}: AnnotationOverlayProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const tapStartRef = useRef<{ x: number; y: number; id: number } | null>(null);
  /** 浏览模式当前按下的全部指针 id(双指捏合时 >1 立即取消点按,防止捏合误弹菜单) */
  const browsePointersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    tapStartRef.current = null;
    browsePointersRef.current.clear();
  }, [tool]);

  const getLocalPos = (e: React.PointerEvent) => {
    const rect = layerRef.current!.getBoundingClientRect();
    return {
      x: Math.min(rect.width, Math.max(0, e.clientX - rect.left)),
      y: Math.min(rect.height, Math.max(0, e.clientY - rect.top)),
    };
  };

  const toPagePoint = (local: { x: number; y: number }): AnnotationPoint => ({
    x: clampPageValue(cssToPage(local.x, scale), baseSize.width),
    y: clampPageValue(cssToPage(local.y, scale), baseSize.height),
  });

  const displayedAnnotations = erasingOverride ?? annotations;
  const browseInteractive = tool === 'browse' && !rotated && displayedAnnotations.length > 0;

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!browseInteractive || e.button !== 0) return;
    const local = getLocalPos(e);
    browsePointersRef.current.add(e.pointerId);
    if (browsePointersRef.current.size > 1) {
      tapStartRef.current = null;
      return;
    }
    tapStartRef.current = { x: local.x, y: local.y, id: e.pointerId };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!browseInteractive || !tapStartRef.current || e.pointerId !== tapStartRef.current.id) return;
    const local = getLocalPos(e);
    if (Math.hypot(local.x - tapStartRef.current.x, local.y - tapStartRef.current.y) > TAP_MAX_MOVE_PX) {
      tapStartRef.current = null;
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (tool !== 'browse') return;
    browsePointersRef.current.delete(e.pointerId);
    if (tapStartRef.current && e.pointerId === tapStartRef.current.id) {
      const start = tapStartRef.current;
      tapStartRef.current = null;
      const local = getLocalPos(e);
      if (Math.hypot(local.x - start.x, local.y - start.y) > TAP_MAX_MOVE_PX) return;
      const hit = hitTestAnnotation(displayedAnnotations, toPagePoint(local), 8 / scale);
      if (hit) onTapAnnotation(hit, e.clientX, e.clientY);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    browsePointersRef.current.delete(e.pointerId);
    if (tapStartRef.current?.id === e.pointerId) {
      tapStartRef.current = null;
    }
  };

  const renderedIds = pendingInkStrokes && pendingInkStrokes.length > 0
    ? new Set(displayedAnnotations.map((a) => a.id))
    : null;
  const visiblePending =
    pendingInkStrokes && renderedIds
      ? pendingInkStrokes.filter((s) => !renderedIds.has(s.id))
      : null;

  return (
    <div
      ref={layerRef}
      data-annotation-overlay
      className="absolute inset-0 z-20"
      style={{
        pointerEvents: browseInteractive ? 'auto' : 'none',
        touchAction: 'pan-x pan-y',
        cursor: 'default',
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        {displayedAnnotations.map((ann) => {
          const flashing = ann.id === flashId;
          const key = `${ann.id}:${flashing ? flashSeq : 0}`;
          if (ann.type === 'highlight' && ann.rects) {
            return (
              <g key={key} className={flashing ? 'sm-annotation-flash' : undefined}>
                {ann.rects.map((r, i) => (
                  <rect
                    key={i}
                    x={pageToCss(r.x, scale)}
                    y={pageToCss(r.y, scale)}
                    width={pageToCss(r.w, scale)}
                    height={pageToCss(r.h, scale)}
                    fill={ann.color}
                    fillOpacity={paperInverted ? 0.38 : 0.45}
                    style={paperInverted ? undefined : { mixBlendMode: 'multiply' }}
                    stroke={flashing ? '#F59E0B' : 'none'}
                    strokeWidth={flashing ? 2 : 0}
                    rx={2}
                  />
                ))}
              </g>
            );
          }
          if (ann.type === 'ink' && ann.points && ann.points.length >= 2) {
            const pts = ann.points
              .map((p) => `${pageToCss(p.x, scale)},${pageToCss(p.y, scale)}`)
              .join(' ');
            const sw = (ann.strokeWidth ?? DEFAULT_INK_STROKE_WIDTH) * scale;
            return (
              <g key={key} className={flashing ? 'sm-annotation-flash' : undefined}>
                <polyline
                  points={pts}
                  fill="none"
                  stroke={ann.color}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={0.92}
                />
                {flashing && (
                  <polyline
                    points={pts}
                    fill="none"
                    stroke="#F59E0B"
                    strokeWidth={sw + 6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={0.35}
                  />
                )}
              </g>
            );
          }
          return null;
        })}
        {visiblePending &&
          visiblePending.map((s) => (
            <polyline
              key={s.id}
              points={s.points.map((p) => `${pageToCss(p.x, scale)},${pageToCss(p.y, scale)}`).join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth={s.strokeWidth * scale}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.92}
            />
          ))}
        {liveInkSegments &&
          liveInkSegments.map((seg, idx) =>
            seg.length >= 2 ? (
              <polyline
                key={`live-${idx}`}
                points={seg.map((p) => `${pageToCss(p.x, scale)},${pageToCss(p.y, scale)}`).join(' ')}
                fill="none"
                stroke={inkColor}
                strokeWidth={inkStrokeWidth * scale}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.92}
              />
            ) : null,
          )}
      </svg>
    </div>
  );
}
