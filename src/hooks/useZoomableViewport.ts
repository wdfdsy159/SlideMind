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
  /** 注册一次 stage transform 过渡结束回调（用于过渡真正跑完再提交 scale；新动画开始或 cancel 时自动失效） */
  onFlipEnd: (cb: () => void) => void;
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
  /** stage 各子块（PDF 每页一个）在快照时刻的高度（getBoundingClientRect，小数精确），用于逐块投影，边距/间距不参与缩放 */
  slots: number[];
  /** stage 上边距（实测值，PDF/DOCX 均为 py-6 的 24px） */
  padTop: number;
  /** stage 子块之间的间距（flex row-gap 实测值；PDF 20px，DOCX 0） */
  rowGap: number;
}

interface PinchFocalPair {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface AnchorInput {
  /** 目标态 stage 宽/高（FLIP 传投影尺寸，落定传真实 offsetWidth/offsetHeight） */
  stageW: number;
  stageH: number;
  /** 目标态容器宽/高 */
  paneW: number;
  paneH: number;
  /** 切换前冻结的视口快照（FLIP 与落定传同一份） */
  snap: ViewportSnapshot;
  /** 缩放比 = 目标 scale / 旧 scale */
  scaleRatio: number;
  /** 焦点（捏合提交时传 pinchFocal，侧栏切换时不传 → 视口中心） */
  focal?: PinchFocalPair | null;
}

export interface AnchorResult {
  scrollLeft: number;
  scrollTop: number;
}

/**
 * FLIP 预览与落定共用的唯一锚定公式：给定目标态 stage/容器尺寸，算出让焦点
 * （视口中心或捏合焦点）保持在原屏幕位置所需的滚动值。
 * FLIP 侧传「投影尺寸」，落定侧传「真实尺寸」——只要投影准确，两处返回值一致，交接 0px 跳变。
 */
export function computeAnchor({
  stageW,
  stageH,
  paneW,
  paneH,
  snap,
  scaleRatio,
  focal,
}: AnchorInput): AnchorResult {
  const startFx = focal ? focal.startX : snap.clientWidth / 2;
  const startFy = focal ? focal.startY : snap.clientHeight / 2;
  const endFx = focal ? focal.endX : paneW / 2;
  const endFy = focal ? focal.endY : paneH / 2;

  const oldCenterX = snap.scrollWidth / 2;
  const newCenterX = stageW / 2;
  const dxFromCenter = snap.scrollLeft + startFx - oldCenterX;
  const rawLeft = newCenterX + dxFromCenter * scaleRatio - endFx;

  // 纵向用逐块投影（间距/边距不缩放），不要直接拿 contentY 乘缩放比——
  // contentY 里含着焦点上方的页间距，直接乘会把间距也放大，长文档底部能差出上百像素
  const focalOldY = snap.scrollTop + startFy;
  const rawTop = projectStageY(focalOldY, snap, scaleRatio) - endFy;

  const maxLeft = Math.max(0, stageW - paneW);
  const maxTop = Math.max(0, stageH - paneH);
  return {
    scrollLeft: Math.min(maxLeft, Math.max(0, rawLeft)),
    scrollTop: Math.min(maxTop, Math.max(0, rawTop)),
  };
}

/**
 * 投影单个子块的高度：块高按 Math.round 取整（与 PdfCanvas 里 widthPx/heightPx = Math.round(baseSize × scale) 一致），
 * 否则每页 0.4px 的取整误差会在长文档里累积成好几像素；非整数高度（如 DOCX 文本块）保持小数精确。
 */
function projectSlotHeight(h: number, scaleRatio: number): number {
  const projected = h * scaleRatio;
  return Math.abs(h - Math.round(h)) < 0.01 ? Math.round(projected) : projected;
}

/**
 * 把旧 stage 坐标系里的纵坐标投影到目标缩放比下的新 stage 坐标。
 * 子块自身高度乘缩放比，子块之间的间距与上下边距保持原值。
 */
export function projectStageY(oldY: number, snap: ViewportSnapshot, scaleRatio: number): number {
  const slots = snap.slots;
  const padTop = snap.padTop;
  const rowGap = snap.rowGap;
  if (!slots || slots.length === 0) {
    return padTop + Math.max(0, oldY - padTop) * scaleRatio;
  }
  let oldTop = padTop;
  let newTop = padTop;
  for (let i = 0; i < slots.length; i++) {
    const h = slots[i];
    const oldBottom = oldTop + h;
    const newBottom = newTop + projectSlotHeight(h, scaleRatio);
    if (oldY < oldBottom) {
      if (oldY < oldTop) {
        // 在本块之前的间隙/顶部边距里：该段不缩放
        return newTop + (oldY - oldTop);
      }
      return newTop + (oldY - oldTop) * scaleRatio;
    }
    oldTop = oldBottom + rowGap;
    newTop = newBottom + rowGap;
  }
  // 在最后一个子块之后的底部边距里：偏移量不缩放
  return newTop + (oldY - oldTop);
}

/** 用快照里的逐块高度投影目标态 stage 总高度（= 末块底边投影值 + 下边距） */
export function projectStageHeight(snap: ViewportSnapshot, scaleRatio: number, padBottom: number): number {
  const slots = snap.slots;
  const padTop = snap.padTop;
  const rowGap = snap.rowGap;
  if (!slots || slots.length === 0) {
    return padTop + padBottom + Math.max(0, snap.scrollHeight - padTop - padBottom) * scaleRatio;
  }
  let newTop = padTop;
  for (let i = 0; i < slots.length; i++) {
    newTop += projectSlotHeight(slots[i], scaleRatio);
    if (i < slots.length - 1) newTop += rowGap;
  }
  return newTop + padBottom;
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

  const flipEndHandlerRef = useRef<((e: TransitionEvent) => void) | null>(null);

  const clearFlipEndHandler = useCallback(() => {
    const stage = stageRef.current;
    const handler = flipEndHandlerRef.current;
    if (stage && handler) stage.removeEventListener('transitionend', handler);
    flipEndHandlerRef.current = null;
  }, []);

  const captureViewportSnap = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const stage = stageRef.current;
    const layoutW = stage ? stage.offsetWidth : el.scrollWidth;
    const layoutH = stage ? stage.offsetHeight : el.scrollHeight;
    if (layoutW <= 0 || layoutH <= 0) return;
    // 逐块高度（小数精确）+ 边距/间距：锚定投影时只有块高乘缩放比，间距与边距保持原值
    let slots: number[] = [];
    let padTop = 24;
    let rowGap = 0;
    if (stage) {
      const cs = getComputedStyle(stage);
      padTop = parseFloat(cs.paddingTop) || 0;
      rowGap = parseFloat(cs.rowGap) || 0;
      const kids = [...stage.children].filter((child) => child.hasAttribute('data-page'));
      const els = kids.length > 0 ? kids : [...stage.children];
      slots = els.map((child) => child.getBoundingClientRect().height);
    }
    viewportSnapRef.current = {
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      scrollWidth: layoutW,
      scrollHeight: layoutH,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      slots,
      padTop,
      rowGap,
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
        // 新动画开始，上一轮未触发的过渡结束回调一律失效
        clearFlipEndHandler();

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

        // 投影目标态 stage 尺寸：边距/间距不跟缩放走，只有内容乘缩放比。
        // 高度用快照里的逐块高度投影（见 projectStageHeight）；宽度取最宽一页画布。
        const cs = getComputedStyle(stage);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const padB = parseFloat(cs.paddingBottom) || 0;
        // 内容宽取最宽一页画布（各页等宽时即内容宽）；DOCX 无画布时退化为 stage 内容宽
        let contentW = 0;
        stage.querySelectorAll('canvas').forEach((c) => {
          contentW = Math.max(contentW, c.offsetWidth);
        });
        if (contentW <= 0) contentW = Math.max(0, snap.scrollWidth - padL - padR);
        const simScrollW = Math.max(
          targetPaneWidth,
          Math.round(contentW * sEnd + padL + padR),
        );
        const simScrollH = Math.round(projectStageHeight(snap, sEnd, padB));

        // 与落定共用同一个 computeAnchor：FLIP 传投影尺寸，落定传真实尺寸。
        // 投影准确时两处返回值一致，交接 0px 跳变。
        const anchor = computeAnchor({
          stageW: simScrollW,
          stageH: simScrollH,
          paneW: targetPaneWidth,
          paneH: curH,
          snap,
          scaleRatio: sEnd,
        });
        const clampedLeft = anchor.scrollLeft;
        const clampedTop = anchor.scrollTop;
        const simCenterX = simScrollW / 2;
        const targetViewportX = simCenterX + dxFromCenter * sEnd - clampedLeft;
        const txEnd = targetViewportX + el.scrollLeft - sEnd * stagePointX;

        // 焦点在新 stage 里的纵坐标（逐块投影，间距不缩放），与落定共用同一个 projectStageY
        const focalNewY = projectStageY(snap.scrollTop + startY, snap, sEnd);
        const targetViewportY = focalNewY - clampedTop;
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
      onFlipEnd: (cb) => {
        const stage = stageRef.current;
        if (!stage) return;
        clearFlipEndHandler();
        const onEnd = (e: TransitionEvent) => {
          if (e.propertyName !== 'transform') return;
          clearFlipEndHandler();
          cb();
        };
        flipEndHandlerRef.current = onEnd;
        stage.addEventListener('transitionend', onEnd);
      },
      cancel: () => {
        resizeActiveRef.current = false;
        clearFlipEndHandler();
        clearStageTransform();
        captureViewportSnap();
      },
    };
    return () => {
      clearFlipEndHandler();
      resizeControllerRef.current = null;
    };
  }, [resizeControllerRef, scrollRef, captureViewportSnap, clearStageTransform, clearFlipEndHandler]);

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
      const newStageW = stageRef.current ? stageRef.current.offsetWidth : el.scrollWidth;
      const newStageH = stageRef.current ? stageRef.current.offsetHeight : el.scrollHeight;
      // 与 FLIP 共用同一个 computeAnchor（FLIP 传投影尺寸，这里传真实尺寸）
      const anchor = computeAnchor({
        stageW: newStageW,
        stageH: newStageH,
        paneW: el.clientWidth,
        paneH: el.clientHeight,
        snap,
        scaleRatio,
        focal,
      });
      programmaticScrollUntilRef.current = Date.now() + 220;
      el.scrollLeft = anchor.scrollLeft;
      el.scrollTop = anchor.scrollTop;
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
