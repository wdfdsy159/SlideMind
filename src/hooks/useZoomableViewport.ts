import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { usePinch } from '@use-gesture/react';
import type { SelectionTool } from '../components/reader/SelectionLayer';

export interface GpuResizeFlipParams {
  /** 动画目标容器宽度(px) */
  targetPaneWidth: number;
  /** 动画目标真实 scale */
  targetScale: number;
  /**
   * 'opening': 外层容器宽度保持原宽 W，动画结束后再收缩为 W - S；
   * 'closing': 外层容器宽度已在首帧扩展为 W，需先反向补偿回旧视口中心再播放放大动画。
   */
  mode: 'opening' | 'closing';
  /** GPU 过渡时长(ms) */
  durationMs: number;
}

export interface LiveResizeController {
  /** 在调用外层布局变更前主动冻结最新未变换视口快照 */
  prepare: () => void;
  /** 启动纯 GPU Compositor 线程 FLIP 缩放过渡(动画全程零布局回流、满帧率运行) */
  startGpuFlip: (params: GpuResizeFlipParams) => void;
  /** 未触发 scale state 变化时主动清零变换 */
  cancel: () => void;
}

interface UseZoomableViewportOptions {
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  scale: number;
  minScale?: number;
  maxScale?: number;
  tool: SelectionTool;
  resizeControllerRef?: MutableRefObject<LiveResizeController | null>;
  programmaticScrollUntilRef: MutableRefObject<number>;
  onPinchCommit: (nextScale: number) => void;
}

interface ViewportSnapshot {
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}

interface PinchFocalPair {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

/**
 * PDF / Word 阅读器共用的双指捏合缩放预览、侧栏纯 GPU 满帧 FLIP 联动与缩放焦点精确锚定 Hook。
 */
export function useZoomableViewport({
  scrollRef,
  scale,
  minScale = 0.4,
  maxScale = 4,
  tool,
  resizeControllerRef,
  programmaticScrollUntilRef,
  onPinchCommit,
}: UseZoomableViewportOptions) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const prevScaleRef = useRef(scale);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const boundsRef = useRef({ minScale, maxScale });
  boundsRef.current = { minScale, maxScale };
  const onPinchCommitRef = useRef(onPinchCommit);
  onPinchCommitRef.current = onPinchCommit;

  const viewportSnapRef = useRef<ViewportSnapshot | null>(null);
  const pinchFocalRef = useRef<PinchFocalPair | null>(null);
  const resizeActiveRef = useRef(false);
  const pinchSessionRef = useRef<{
    active: boolean;
    baseMovement: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    lastRatio: number;
  }>({
    active: false,
    baseMovement: 1,
    startX: 0,
    startY: 0,
    curX: 0,
    curY: 0,
    lastRatio: 1,
  });

  const clearStageTransform = useCallback(() => {
    const stage = stageRef.current;
    if (stage) {
      stage.style.transition = '';
      stage.style.transform = '';
      stage.style.transformOrigin = '';
      stage.style.willChange = '';
    }
    const el = scrollRef.current;
    if (el && el.style.overflowX === 'hidden') {
      el.style.overflowX = '';
    }
  }, [scrollRef]);

  const captureViewportSnap = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const stage = stageRef.current;
    const layoutW = stage ? stage.offsetWidth : el.scrollWidth;
    const layoutH = stage ? stage.offsetHeight : el.scrollHeight;
    if (layoutW <= 0 || layoutH <= 0) return;
    viewportSnapRef.current = {
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      scrollWidth: layoutW,
      scrollHeight: layoutH,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
    };
  }, [scrollRef]);

  const isPinchingOrAnimating = useCallback(
    () => pinchSessionRef.current.active || resizeActiveRef.current,
    [],
  );

  // 暴露给外层 AI 侧栏开关的纯 GPU Compositor 线程 FLIP 控制器(全程零回流，跑满屏幕原生 120/144/240Hz)
  useLayoutEffect(() => {
    if (!resizeControllerRef) return;
    resizeControllerRef.current = {
      prepare: () => {
        if (!resizeActiveRef.current) {
          clearStageTransform();
          captureViewportSnap();
        }
      },
      startGpuFlip: ({ targetPaneWidth, targetScale, mode, durationMs }) => {
        const el = scrollRef.current;
        const stage = stageRef.current;
        if (!el || !stage || pinchSessionRef.current.active) return;

        if (!viewportSnapRef.current) {
          captureViewportSnap();
        }
        const snap = viewportSnapRef.current;
        const baseScale = scaleRef.current;
        if (!snap || baseScale <= 0) return;

        resizeActiveRef.current = true;
        if (snap.scrollWidth <= snap.clientWidth) {
          el.style.overflowX = 'hidden';
        }

        const sEnd = targetScale / baseScale;
        const startX = snap.clientWidth / 2;
        const startY = snap.clientHeight / 2;
        const curH = el.clientHeight;
        const curStageLayoutW = stage.offsetWidth || el.clientWidth;

        // 起始焦点在当前未变换 stage 内的局部坐标
        const dxFromCenter = snap.scrollLeft + startX - snap.scrollWidth / 2;
        const stagePointX = curStageLayoutW / 2 + dxFromCenter;
        const stagePointY = snap.scrollTop + startY;

        // 计算目标态(targetPaneWidth, targetScale)下的精确终点位移，与 useLayoutEffect 落地公式 100% 同构
        const rawContentW =
          snap.scrollWidth > snap.clientWidth
            ? 40 + (snap.scrollWidth - 40) * sEnd
            : (snap.clientWidth - 48) * sEnd + 40;
        const simScrollW = Math.max(targetPaneWidth, Math.round(rawContentW));
        const simCenterX = simScrollW / 2;
        const desiredLeft = simCenterX + dxFromCenter * sEnd - targetPaneWidth / 2;
        const clampedLeft = Math.min(
          Math.max(0, simScrollW - targetPaneWidth),
          Math.max(0, desiredLeft),
        );
        const targetViewportX = simCenterX + dxFromCenter * sEnd - clampedLeft;
        const txEnd = targetViewportX + el.scrollLeft - sEnd * stagePointX;

        const padTop = 24;
        const padBottom = 112;
        const contentY = Math.max(0, snap.scrollTop + startY - padTop);
        const simScrollH =
          padTop + padBottom + Math.max(0, snap.scrollHeight - padTop - padBottom) * sEnd;
        const simMaxTop = Math.max(0, simScrollH - curH);
        const desiredTop = padTop + contentY * sEnd - curH / 2;
        const clampedTop = Math.min(simMaxTop, Math.max(0, desiredTop));
        const targetViewportY = padTop + contentY * sEnd - clampedTop;
        const tyEnd = targetViewportY + el.scrollTop - sEnd * stagePointY;

        // FLIP Invert 起始帧：closing 时容器已在首帧变宽，需将 stage 反向平移回旧中心(0px 视觉跳变)
        const txStart = mode === 'closing' ? startX + el.scrollLeft - stagePointX : 0;
        const tyStart = mode === 'closing' ? startY + el.scrollTop - stagePointY : 0;

        stage.style.willChange = 'transform';
        stage.style.transformOrigin = '0 0';
        stage.style.transition = 'none';
        stage.style.transform = `translate3d(${txStart}px, ${tyStart}px, 0) scale(1)`;

        // 单次提交起始矩阵后交由浏览器 GPU 合成线程全程插值，主线程零负载
        void stage.offsetWidth;
        stage.style.transition = `transform ${durationMs}ms cubic-bezier(0.32, 0.72, 0, 1)`;
        stage.style.transform = `translate3d(${txEnd}px, ${tyEnd}px, 0) scale(${sEnd})`;
      },
      cancel: () => {
        resizeActiveRef.current = false;
        clearStageTransform();
        captureViewportSnap();
      },
    };
    return () => {
      resizeControllerRef.current = null;
    };
  }, [resizeControllerRef, scrollRef, captureViewportSnap, clearStageTransform]);

  // 切换到圈选工具时若处于捏合态则立即复位预览
  useEffect(() => {
    if (tool === 'browse' || !pinchSessionRef.current.active) return;
    pinchSessionRef.current.active = false;
    pinchFocalRef.current = null;
    clearStageTransform();
  }, [tool, clearStageTransform]);

  // 缩放提交后在浏览器绘制前按阅读焦点精确锚定，并同步清除 stage 预览变换，杜绝交接跳变
  useLayoutEffect(() => {
    const el = scrollRef.current;
    resizeActiveRef.current = false;
    clearStageTransform();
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
      const startFx = focal ? focal.startX : snap.clientWidth / 2;
      const startFy = focal ? focal.startY : snap.clientHeight / 2;
      const endFx = focal ? focal.endX : el.clientWidth / 2;
      const endFy = focal ? focal.endY : el.clientHeight / 2;

      const newStageW = stageRef.current ? stageRef.current.offsetWidth : el.scrollWidth;
      const newStageH = stageRef.current ? stageRef.current.offsetHeight : el.scrollHeight;
      const oldCenterX = snap.scrollWidth / 2;
      const newCenterX = newStageW / 2;
      const dxFromCenter = snap.scrollLeft + startFx - oldCenterX;
      const rawLeft = newCenterX + dxFromCenter * scaleRatio - endFx;

      const padTop = 24;
      const contentY = Math.max(0, snap.scrollTop + startFy - padTop);
      const rawTop = padTop + contentY * scaleRatio - endFy;

      const maxLeft = Math.max(0, newStageW - el.clientWidth);
      const maxTop = Math.max(0, newStageH - el.clientHeight);
      programmaticScrollUntilRef.current = Date.now() + 220;
      el.scrollLeft = Math.min(maxLeft, Math.max(0, rawLeft));
      el.scrollTop = Math.min(maxTop, Math.max(0, rawTop));
    }
    captureViewportSnap();
  }, [scale, scrollRef, captureViewportSnap, clearStageTransform, programmaticScrollUntilRef]);

  usePinch(
    (state) => {
      const {
        first,
        last,
        canceled,
        movement: [ms],
        da: [dist],
        origin: [ox, oy],
        event,
        type,
      } = state;

      const el = scrollRef.current;
      const stage = stageRef.current;
      if (!el || !stage) return;

      const session = pinchSessionRef.current;

      if (canceled) {
        if (session.active) {
          session.active = false;
          pinchFocalRef.current = null;
          clearStageTransform();
        }
        return;
      }

      if (first) {
        session.active = false;
      }

      const isWheel = type === 'wheel';

      if (!session.active) {
        if (last) return;
        if (!isWheel && dist < 10) return;

        clearStageTransform();
        captureViewportSnap();
        const rect = el.getBoundingClientRect();
        const startX = ox - rect.left;
        const startY = oy - rect.top;
        session.active = true;
        session.baseMovement = ms > 0 ? ms : 1;
        session.startX = startX;
        session.startY = startY;
        session.curX = startX;
        session.curY = startY;
        session.lastRatio = 1;
      }

      if (event.cancelable) {
        event.preventDefault();
      }

      const rect = el.getBoundingClientRect();
      const curX = ox - rect.left;
      const curY = oy - rect.top;
      const rawRatio = (ms > 0 ? ms : 1) / session.baseMovement;
      const curScale = scaleRef.current;
      const { minScale: minS, maxScale: maxS } = boundsRef.current;
      const clampedRatio = Math.min(maxS / curScale, Math.max(minS / curScale, rawRatio));

      session.curX = curX;
      session.curY = curY;
      session.lastRatio = clampedRatio;

      if (!last) {
        const snap = viewportSnapRef.current;
        const baseLeft = snap ? snap.scrollLeft : el.scrollLeft;
        const baseTop = snap ? snap.scrollTop : el.scrollTop;
        const tx = curX + el.scrollLeft - clampedRatio * (baseLeft + session.startX);
        const ty = curY + el.scrollTop - clampedRatio * (baseTop + session.startY);

        stage.style.transition = 'none';
        stage.style.willChange = 'transform';
        stage.style.transformOrigin = '0 0';
        stage.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${clampedRatio})`;
        return;
      }

      session.active = false;
      const nextScale =
        Math.round(Math.min(maxS, Math.max(minS, curScale * clampedRatio)) * 100) / 100;

      if (nextScale === curScale) {
        clearStageTransform();
        const snap = viewportSnapRef.current;
        if (snap) {
          const newStageW = stageRef.current ? stageRef.current.offsetWidth : el.scrollWidth;
          const newStageH = stageRef.current ? stageRef.current.offsetHeight : el.scrollHeight;
          const maxLeft = Math.max(0, newStageW - el.clientWidth);
          const maxTop = Math.max(0, newStageH - el.clientHeight);
          programmaticScrollUntilRef.current = Date.now() + 180;
          el.scrollLeft = Math.min(
            maxLeft,
            Math.max(0, snap.scrollLeft + session.startX - curX),
          );
          el.scrollTop = Math.min(
            maxTop,
            Math.max(0, snap.scrollTop + session.startY - curY),
          );
        }
        captureViewportSnap();
        return;
      }

      pinchFocalRef.current = {
        startX: session.startX,
        startY: session.startY,
        endX: curX,
        endY: curY,
      };
      onPinchCommitRef.current(nextScale);
    },
    {
      target: scrollRef,
      enabled: tool === 'browse',
      pointer: { touch: true },
      from: () => [1, 0],
      eventOptions: { passive: false },
    },
  );

  return {
    stageRef,
    captureViewportSnap,
    isPinchingOrAnimating,
  };
}
