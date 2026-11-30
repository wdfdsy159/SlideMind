import { useCallback, useRef } from 'react';

/** 判定"处于底部附近"的像素阈值(距离底部小于 50px 视为跟随底部) */
const BOTTOM_THRESHOLD_PX = 50;

/**
 * 流式输出智能防抢滚动条 Hook:
 *  - 通过 onScroll 实时判断用户是否处于底部附近(< 50px);
 *  - 仅当用户在底部附近时,调用 scrollIfPinned() 才会跟随滚动到底部;
 *  - 用户主动向上滚动回看后立即暂停自动滚屏,直到手动滚回底部或调用 pinToBottom()(如发送新消息/重新生成)。
 */
export function useSmartAutoScroll() {
  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedRef.current = distanceToBottom < BOTTOM_THRESHOLD_PX;
  }, []);

  /** 若当前处于底部跟随态,立即滚到底部(流式输出期间用瞬时赋值避免 smooth 动画触发误判) */
  const scrollIfPinned = useCallback(() => {
    const el = containerRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  /** 强制恢复底部跟随并滚到底部(用于用户发送新消息、切换文档或重新开始生成) */
  const pinToBottom = useCallback(() => {
    pinnedRef.current = true;
    const el = containerRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      const target = containerRef.current;
      if (target && pinnedRef.current) {
        target.scrollTop = target.scrollHeight;
      }
    });
  }, []);

  return {
    containerRef,
    handleScroll,
    scrollIfPinned,
    pinToBottom,
  };
}
