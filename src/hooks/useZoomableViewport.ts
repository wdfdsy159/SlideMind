import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, MutableRefObject, Touch, TouchEvent } from 'react';
import type { SelectionTool } from '../components/reader/SelectionLayer';

export interface SmoothAnimState {
  ratio: number;
  dx: number;
  origin: string;
}

interface UseZoomableViewportOptions {
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  scale: number;
  tool: SelectionTool;
  previewScale: number | null;
  smoothAnim: SmoothAnimState | null;
  programmaticScrollUntilRef: MutableRefObject<number>;
  onPinchPreview: (ratio: number | null) => void;
  onPinchCommit: (ratio: number) => void;
}

function touchDist(a: Touch, b: Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

/**
 * PDF / Word 阅读器共用的双指捏合缩放预览、缩放焦点锚定与侧栏同步缩放 Hook。
 */
export function useZoomableViewport({
  scrollRef,
  scale,
  tool,
  previewScale,
  smoothAnim,
  programmaticScrollUntilRef,
  onPinchPreview,
  onPinchCommit,
}: UseZoomableViewportOptions) {
  const prevScaleRef = useRef(scale);
  const viewportSnapRef = useRef<{
    scrollLeft: number;
    scrollTop: number;
    scrollWidth: number;
    scrollHeight: number;
  } | null>(null);
  const pinchFocalRef = useRef<{ focalX: number; focalY: number } | null>(null);
  const [pinchOrigin, setPinchOrigin] = useState('50% 0%');
  const pinchRef = useRef<{ active: boolean; initDist: number; lastRatio: number }>({
    active: false,
    initDist: 0,
    lastRatio: 1,
  });
  const smoothAnimActiveRef = useRef(false);
  smoothAnimActiveRef.current = smoothAnim !== null;

  const captureViewportSnap = useCallback(() => {
    const el = scrollRef.current;
    if (!el || el.scrollWidth <= 0 || el.scrollHeight <= 0) return;
    viewportSnapRef.current = {
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
    };
  }, [scrollRef]);

  const isPinchingOrAnimating = useCallback(
    () => pinchRef.current.active || smoothAnimActiveRef.current,
    [],
  );

  // 缩放提交后在浏览器绘制前按阅读焦点精确锚定，杜绝跳页与横向瞬移
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const oldScale = prevScaleRef.current;
    if (oldScale === scale) {
      captureViewportSnap();
      return;
    }
    prevScaleRef.current = scale;

    const snap = viewportSnapRef.current;
    const focal = pinchFocalRef.current;
    pinchFocalRef.current = null;

    if (snap && snap.scrollWidth > 0 && oldScale > 0) {
      const scaleRatio = scale / oldScale;
      const fx = focal ? focal.focalX : el.clientWidth / 2;
      const fy = focal ? focal.focalY : 0;

      const oldCenterX = snap.scrollWidth / 2;
      const newCenterX = el.scrollWidth / 2;
      const dxFromCenter = snap.scrollLeft + fx - oldCenterX;
      const rawLeft = newCenterX + dxFromCenter * scaleRatio - fx;

      // 扣除顶部固定 24px padding 按真实文档内容比例换算
      const padTop = 24;
      const contentY = Math.max(0, snap.scrollTop + fy - padTop);
      const rawTop = padTop + contentY * scaleRatio - fy;

      const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      programmaticScrollUntilRef.current = Date.now() + 220;
      el.scrollLeft = Math.min(maxLeft, Math.max(0, rawLeft));
      el.scrollTop = Math.min(maxTop, Math.max(0, rawTop));
    }
    captureViewportSnap();
  }, [scale, scrollRef, captureViewportSnap, programmaticScrollUntilRef]);

  const handleTouchStart = useCallback(
    (e: TouchEvent) => {
      if (tool !== 'browse') return;
      if (e.touches.length === 2) {
        const d = touchDist(e.touches[0], e.touches[1]);
        if (d > 10) {
          const el = scrollRef.current;
          if (el) {
            captureViewportSnap();
            const rect = el.getBoundingClientRect();
            const focalX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
            const focalY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
            pinchFocalRef.current = { focalX, focalY };
            setPinchOrigin(
              `${Math.round(el.scrollLeft + focalX)}px ${Math.round(el.scrollTop + focalY)}px`,
            );
          }
          pinchRef.current = { active: true, initDist: d, lastRatio: 1 };
        }
      }
    },
    [tool, scrollRef, captureViewportSnap],
  );

  const handleTouchMove = useCallback(
    (e: TouchEvent) => {
      if (!pinchRef.current.active || e.touches.length < 2) return;
      e.preventDefault();
      const d = touchDist(e.touches[0], e.touches[1]);
      const ratio = d / pinchRef.current.initDist;
      pinchRef.current.lastRatio = ratio;
      onPinchPreview(ratio);
    },
    [onPinchPreview],
  );

  const handleTouchEnd = useCallback(
    (e: TouchEvent) => {
      if (!pinchRef.current.active) return;
      if (e.touches.length < 2) {
        const ratio = pinchRef.current.lastRatio;
        pinchRef.current = { active: false, initDist: 0, lastRatio: 1 };
        onPinchCommit(ratio);
      }
    },
    [onPinchCommit],
  );

  const handleTouchCancel = useCallback(() => {
    if (!pinchRef.current.active) return;
    pinchRef.current = { active: false, initDist: 0, lastRatio: 1 };
    onPinchPreview(null);
  }, [onPinchPreview]);

  const pinching = previewScale !== null && previewScale !== 1;
  const stageStyle: CSSProperties | undefined = smoothAnim
    ? {
        transform: `translate3d(${smoothAnim.dx}px, 0, 0) scale(${smoothAnim.ratio})`,
        transformOrigin: smoothAnim.origin,
        transition: 'transform 360ms cubic-bezier(0.32, 0.72, 0, 1)',
        willChange: 'transform',
      }
    : pinching
      ? {
          transform: `scale(${previewScale})`,
          transformOrigin: pinchOrigin,
          willChange: 'transform',
        }
      : undefined;

  return {
    captureViewportSnap,
    isPinchingOrAnimating,
    touchHandlers: {
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchCancel,
    },
    stageStyle,
  };
}
