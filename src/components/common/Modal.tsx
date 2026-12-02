import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedPresence } from '../../hooks/useAnimatedPresence';
import { useBackHandler } from '../../lib/backStack';

interface ModalProps {
  open: boolean;
  onClose?: () => void;
  /** 是否禁用 Escape / 蒙层 / 物理返回键关闭（如正在提交中） */
  disableClose?: boolean;
  /** 点击遮罩空白处是否关闭（自动防止在弹窗内拖选文字松手到遮罩上误关） */
  closeOnBackdrop?: boolean;
  role?: 'dialog' | 'alertdialog';
  ariaLabel: string;
  /** 内容面板额外样式类（宽度、圆角、内边距等） */
  panelClassName?: string;
  /** 退出动画持续时间(ms)，默认 210 */
  exitDurationMs?: number;
  children: ReactNode;
}

/**
 * 统一 Portal 视口居中弹窗容器：
 * 集中管理进出场动画、document.body 挂载、Escape 快捷键、蒙层防误关及安卓物理返回键拦截栈。
 */
export default function Modal({
  open,
  onClose,
  disableClose = false,
  closeOnBackdrop = false,
  role = 'dialog',
  ariaLabel,
  panelClassName = 'w-full max-w-sm rounded-3xl border border-slate-200/80 bg-white p-6 shadow-2xl dark:border-white/10 dark:bg-[#151821]',
  exitDurationMs = 210,
  children,
}: ModalProps) {
  const { mounted, visible } = useAnimatedPresence(open, exitDurationMs);
  const backdropDownRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || !onClose || disableClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, disableClose]);

  useBackHandler(open && Boolean(onClose), () => {
    if (!disableClose) onCloseRef.current?.();
    return true;
  });

  if (!mounted) return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 px-4 pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))] backdrop-blur-xs transition-opacity duration-220 ease-out ${
        visible ? 'opacity-100' : 'pointer-events-none opacity-0'
      }`}
      role={role}
      aria-modal="true"
      aria-label={ariaLabel}
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (closeOnBackdrop && !disableClose && backdropDownRef.current && e.target === e.currentTarget) {
          onCloseRef.current?.();
        }
        backdropDownRef.current = false;
      }}
    >
      <div
        className={`${panelClassName} transition-all duration-260 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform ${
          visible
            ? 'translate-y-0 scale-100 opacity-100'
            : 'translate-y-3.5 scale-[0.94] opacity-0'
        }`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
