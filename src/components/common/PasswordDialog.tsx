import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import { IconAlert, IconLock } from './Icons';

interface PasswordDialogProps {
  open: boolean;
  /** 每次重试递增,用于连续输错密码时清空输入框并重新聚焦 */
  resetKey?: number;
  title: string;
  description?: string;
  error?: string;
  /** 是否展示「记住密码（仅存本机）」可选项（默认 false，不强制明文落库） */
  allowRemember?: boolean;
  onCancel?: () => void;
  onSubmit: (password: string, remember: boolean) => void;
}

export default function PasswordDialog({
  open,
  resetKey = 0,
  title,
  description,
  error,
  allowRemember = true,
  onCancel,
  onSubmit,
}: PasswordDialogProps) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setPassword('');
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open, error, resetKey]);

  const submit = () => {
    if (password.length === 0) return;
    onSubmit(password, allowRemember && remember);
  };

  return (
    <Modal open={open} onClose={onCancel} ariaLabel={title} exitDurationMs={200}>
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-white/[0.08] dark:text-slate-200">
          <IconLock size={16} />
        </span>
        <h2 className="truncate text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {title}
        </h2>
      </div>

      {description && (
        <p className="mt-2.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {description}
        </p>
      )}

      <input
        ref={inputRef}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
        placeholder="输入打开密码…"
        autoCapitalize="off"
        autoCorrect="off"
        className="mt-4 h-10 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-sm text-slate-900 outline-none transition-all focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25"
      />

      {allowRemember && (
        <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-slate-500 select-none dark:text-slate-400">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900 dark:border-white/20 dark:accent-white"
          />
          <span>记住密码（仅存本机 IndexedDB，下次免输）</span>
        </label>
      )}

      {error && (
        <div className="mt-2.5 flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
          <IconAlert size={14} />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-5 flex justify-end gap-2.5">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
          >
            取消
          </button>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={password.length === 0}
          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
        >
          解锁
        </button>
      </div>
    </Modal>
  );
}
