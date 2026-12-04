import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { Annotation } from '../../types/database';
import {
  getAnnotationsByDoc,
  importAnnotations,
} from '../../db/annotationRepo';
import {
  exportAnnotationsJson,
  exportAnnotationsMarkdown,
  parseAnnotationImport,
} from '../../lib/pdf/annotationExport';
import { IconDownload, IconFileText, IconUpload, IconX } from '../common/Icons';

interface AnnotationListPanelProps {
  docId: string;
  docName: string;
  open: boolean;
  onClose: () => void;
  /** 点击一条:跳到对应页并闪烁该批注 */
  onJumpToAnnotation: (ann: Annotation) => void;
}

const TYPE_LABEL: Record<Annotation['type'], string> = {
  highlight: '高亮',
  ink: '墨迹',
};

/**
 * 批注列表面板:按页码分组列出当前文档全部批注;
 * 顶部提供 JSON / Markdown 导出与 JSON 导入入口。
 * 仅在 open=true 时订阅全文档查询,关闭态零 IndexedDB 开销。
 */
export default function AnnotationListPanel({
  docId,
  docName,
  open,
  onClose,
  onJumpToAnnotation,
}: AnnotationListPanelProps) {
  const annotations = useLiveQuery(
    () => (open ? getAnnotationsByDoc(docId) : Promise.resolve(undefined)),
    [docId, open],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<number, Annotation[]>();
    for (const a of annotations ?? []) {
      const list = map.get(a.page);
      if (list) list.push(a);
      else map.set(a.page, [a]);
    }
    return [...map.entries()].sort((x, y) => x[0] - y[0]);
  }, [annotations]);

  const total = annotations?.length ?? 0;

  if (!open) return null;

  const handleImportFile = async (file: File) => {
    setImportStatus(null);
    try {
      const text = await file.text();
      const result = parseAnnotationImport(text, docId);
      if (result.error) {
        setImportStatus(`导入失败：${result.error}`);
        return;
      }
      const added = await importAnnotations(result.valid);
      setImportStatus(
        `导入完成：新增 ${added} 条${result.skipped > 0 ? `，跳过 ${result.skipped} 条` : ''}${
          result.valid.length - added > 0 ? `（${result.valid.length - added} 条已存在）` : ''
        }`,
      );
    } catch {
      setImportStatus('导入失败：无法读取文件');
    }
  };

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-label="批注列表">
      <div className="absolute inset-0 bg-slate-950/30" onClick={onClose} aria-hidden="true" />
      <div className="sm-float-enter absolute top-0 right-0 bottom-0 flex w-[min(360px,92vw)] flex-col bg-white pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl dark:bg-[#11141c]">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.08]">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            批注{total > 0 ? `（${total}）` : ''}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭批注列表"
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            <IconX size={15} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200/80 px-4 py-2.5 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => exportAnnotationsJson(docId, docName, annotations ?? [])}
            className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
          >
            <IconDownload size={13} />
            导出 JSON
          </button>
          <button
            type="button"
            onClick={() => exportAnnotationsMarkdown(docName, annotations ?? [])}
            className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
          >
            <IconFileText size={13} />
            导出 .md
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
          >
            <IconUpload size={13} />
            导入 JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void handleImportFile(f);
            }}
          />
        </div>

        {importStatus && (
          <div className="shrink-0 border-b border-slate-200/80 bg-amber-50 px-4 py-2 text-xs text-amber-700 dark:border-white/[0.08] dark:bg-amber-950/40 dark:text-amber-300">
            {importStatus}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {total === 0 ? (
            <p className="pt-8 text-center text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              还没有批注。
              <br />
              切到「高亮」框选一段内容，或切到「手写」直接在页面上书写。
            </p>
          ) : (
            grouped.map(([page, list]) => (
              <div key={page} className="mb-4">
                <div className="mb-1.5 text-xs font-medium text-slate-400 dark:text-slate-500">
                  第 {page} 页
                </div>
                <ul className="space-y-1.5">
                  {list.map((ann) => (
                    <li key={ann.id}>
                      <button
                        type="button"
                        onClick={() => onJumpToAnnotation(ann)}
                        className="flex w-full items-center gap-2.5 rounded-xl border border-slate-200/70 bg-slate-50/60 px-3 py-2 text-left transition-colors hover:border-slate-300 hover:bg-slate-100/70 dark:border-white/[0.07] dark:bg-white/[0.03] dark:hover:border-white/[0.14] dark:hover:bg-white/[0.06]"
                      >
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                          style={{ backgroundColor: ann.color }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                            {TYPE_LABEL[ann.type]}
                            {ann.note?.trim() ? ` · ${ann.note.trim()}` : ''}
                          </span>
                          <span className="block text-[11px] text-slate-400 dark:text-slate-500">
                            {new Date(ann.createdAt).toLocaleString('zh-CN', {
                              month: 'numeric',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
