import { useEffect, useRef, useState } from 'react';
import type { Annotation } from '../../types/database';
import { ANNOTATION_COLORS } from '../../db/annotationRepo';
import { IconTrash, IconX } from '../common/Icons';

interface AnnotationMenuProps {
  /** 被点按的批注 */
  ann: Annotation;
  /** 点按位置(视口 client 坐标),菜单据此定位 */
  x: number;
  y: number;
  onClose: () => void;
  onChangeColor: (color: string) => void;
  onSaveNote: (note: string) => void;
  onDelete: () => void;
}

const MENU_WIDTH = 264;

/**
 * 浏览模式点按批注弹出的小菜单:改颜色 / 写笔记 / 删除。
 * fixed 定位在点按处附近,自动钳制在视口内;点空白处或按 Esc 关闭。
 */
export default function AnnotationMenu({
  ann,
  x,
  y,
  onClose,
  onChangeColor,
  onSaveNote,
  onDelete,
}: AnnotationMenuProps) {
  const [note, setNote] = useState(ann.note ?? '');
  const [color, setColor] = useState(ann.color);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    setNote(ann.note ?? '');
    setColor(ann.color);
  }, [ann.id, ann.note, ann.color]);

  // 菜单挂载后按实际高度钳制到视口内
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(8, x - MENU_WIDTH / 2), window.innerWidth - MENU_WIDTH - 8);
    const top = Math.min(y + 10, window.innerHeight - h - 8);
    setPos({ left, top: Math.max(8, top) });
  }, [x, y]);

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickColor = (c: string) => {
    setColor(c);
    onChangeColor(c);
  };

  const commitNote = () => {
    onSaveNote(note.trim());
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-label="批注操作">
      <div className="absolute inset-0" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        className="sm-float-enter absolute rounded-2xl border border-slate-200/80 bg-white/97 p-3 shadow-[0_16px_40px_-8px_rgba(15,23,42,0.25)] backdrop-blur-xl dark:border-white/[0.1] dark:bg-[#161922]/97 dark:shadow-[0_16px_40px_-8px_rgba(0,0,0,0.7)]"
        style={{ left: pos.left, top: pos.top, width: MENU_WIDTH }}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
            {ann.type === 'highlight' ? '高亮批注' : '墨迹批注'} · 第 {ann.page} 页
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
          >
            <IconX size={13} />
          </button>
        </div>

        <div className="mb-2 flex items-center gap-2">
          {ANNOTATION_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`改为 ${c}`}
              onClick={() => pickColor(c)}
              className={`h-6 w-6 rounded-full ring-2 ring-offset-2 ring-offset-white transition-transform hover:scale-110 dark:ring-offset-[#161922] ${
                color === c ? 'ring-slate-800 dark:ring-white' : 'ring-transparent'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>

        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              commitNote();
            }
          }}
          placeholder="写一句笔记…"
          rows={2}
          className="mb-2 w-full resize-none rounded-xl border border-slate-200 bg-slate-50/80 px-2.5 py-2 text-xs leading-relaxed text-slate-700 outline-none placeholder:text-slate-400 focus:border-slate-400 focus:bg-white dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-slate-200 dark:placeholder:text-slate-500 dark:focus:border-white/25 dark:focus:bg-white/[0.06]"
        />
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onDelete}
            className="flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 active:scale-95 dark:text-rose-400 dark:hover:bg-rose-950/50"
          >
            <IconTrash size={13} />
            删除
          </button>
          <button
            type="button"
            onClick={commitNote}
            className="rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-95 dark:bg-white dark:text-slate-950"
          >
            保存笔记
          </button>
        </div>
      </div>
    </div>
  );
}
