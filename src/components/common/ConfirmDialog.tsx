import { useRef, type ReactNode } from 'react';
import Modal from './Modal';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const lastContentRef = useRef({ title, message });
  if (open) {
    lastContentRef.current = { title, message };
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      disableClose={loading}
      ariaLabel={lastContentRef.current.title}
      exitDurationMs={200}
    >
      <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        {lastContentRef.current.title}
      </h2>
      <div className="mt-2.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        {lastContentRef.current.message}
      </div>
      <div className="mt-6 flex justify-end gap-2.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={loading}
          className="rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={loading}
          className={`rounded-full px-4 py-2 text-xs font-medium text-white transition-all active:scale-[0.97] disabled:opacity-50 ${
            danger
              ? 'bg-rose-600 hover:bg-rose-500'
              : 'bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200'
          }`}
        >
          {loading ? '处理中…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
