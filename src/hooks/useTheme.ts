import { useCallback, useSyncExternalStore } from 'react';

/**
 * 全局同步明暗主题 hook(基于 useSyncExternalStore):
 *  - 书库与阅读器等多个挂载实例共享同一份内存状态,任何一处切换立即全应用同步;
 *  - 首次访问跟随系统(prefers-color-scheme),手动切换后持久化 localStorage('slidemind.theme');
 *  - 状态变更时立即同步 <html>.dark 类。
 */
export type ThemeChoice = 'light' | 'dark';

const THEME_KEY = 'slidemind.theme';

function readInitialTheme(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let currentTheme: ThemeChoice = readInitialTheme();
const listeners = new Set<() => void>();

function applyDomTheme(theme: ThemeChoice) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

applyDomTheme(currentTheme);

function setGlobalTheme(next: ThemeChoice, persist = true) {
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* ignore */
    }
  }
  if (currentTheme === next) {
    applyDomTheme(next);
    return;
  }
  currentTheme = next;
  applyDomTheme(next);
  for (const listener of listeners) listener();
}

// 跟随系统主题变化(仅当用户未手动锁定偏好时)
if (typeof window !== 'undefined') {
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener('change', (e) => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') return;
    } catch {
      /* ignore */
    }
    setGlobalTheme(e.matches ? 'dark' : 'light', false);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): ThemeChoice {
  return currentTheme;
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const toggle = useCallback(() => {
    setGlobalTheme(currentTheme === 'dark' ? 'light' : 'dark', true);
  }, []);

  return { theme, toggle };
}
