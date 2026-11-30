import { useEffect, useState } from 'react';

/**
 * 轻量级纯 GPU 进出场动画挂载控制 Hook:
 *  - open=true 时立即挂载,下一帧切为 visible=true 触发丝滑进入;
 *  - open=false 时先切为 visible=false 播放退出动画,durationMs 后再真正卸载 DOM,
 *    避免所有弹窗/浮层突然闪烁消失。
 */
export function useAnimatedPresence(open: boolean, durationMs = 210) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [open, durationMs]);

  return { mounted, visible };
}
