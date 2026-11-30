import { useEffect, useRef } from 'react';

type BackHandler = () => boolean | void;

const backStack: BackHandler[] = [];

/**
 * 注册一个物理返回键拦截器（LIFO 栈顶优先）：
 * 回调返回 false 表示未消费事件并继续向下传递；返回 true / void 表示已消费。
 */
export function pushBackHandler(handler: BackHandler): () => void {
  backStack.push(handler);
  return () => {
    const idx = backStack.lastIndexOf(handler);
    if (idx >= 0) backStack.splice(idx, 1);
  };
}

/** 触发栈顶返回处理器，返回 true 表示已被应用内部消费 */
export function dispatchBackStack(): boolean {
  for (let i = backStack.length - 1; i >= 0; i -= 1) {
    const handled = backStack[i]();
    if (handled !== false) return true;
  }
  return false;
}

/** React 组件声明式接入返回键拦截栈 */
export function useBackHandler(active: boolean, onBack: () => boolean | void) {
  const ref = useRef(onBack);
  ref.current = onBack;

  useEffect(() => {
    if (!active) return;
    return pushBackHandler(() => ref.current());
  }, [active]);
}
