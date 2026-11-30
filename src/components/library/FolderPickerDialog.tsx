import { useEffect, useState } from 'react';
import type { FolderRecord } from '../../types/database';
import {
  createFolder,
  deleteFolder,
  moveDocumentsToFolder,
  renameFolder,
} from '../../db/documentRepo';
import Modal from '../common/Modal';
import {
  IconCheck,
  IconEdit,
  IconFolder,
  IconFolderPlus,
  IconTrash,
  IconX,
} from '../common/Icons';

interface FolderPickerDialogProps {
  open: boolean;
  folders: FolderRecord[];
  /** 每个分类夹下的文档数量映射 */
  folderCounts: Map<string, number>;
  /** 待移入的文档 id 列表；为空时作为纯「新建/管理分类夹」弹窗 */
  docIds: string[];
  /** 若仅操作单份文档，可传入当前所属 folderId 以高亮提示 */
  currentFolderId?: string;
  onMoved?: (folderName: string | null, count: number) => void;
  onClose: () => void;
}

export default function FolderPickerDialog({
  open,
  folders,
  folderCounts,
  docIds,
  currentFolderId,
  onMoved,
  onClose,
}: FolderPickerDialogProps) {
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const isMoveMode = docIds.length > 0;

  useEffect(() => {
    if (!open) return;
    setNewName('');
    setEditingId(null);
    setEditingName('');
    setError('');
  }, [open]);

  const handleSelectFolder = async (folder: FolderRecord | null) => {
    if (!isMoveMode || busy) return;
    setBusy(true);
    setError('');
    try {
      await moveDocumentsToFolder(docIds, folder ? folder.id : null);
      onMoved?.(folder ? folder.name : null, docIds.length);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '移动失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    if (folders.some((f) => f.name.toLowerCase() === trimmed.toLowerCase())) {
      setError('已存在同名分类夹');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await createFolder(trimmed);
      setNewName('');
      if (isMoveMode) {
        await moveDocumentsToFolder(docIds, created.id);
        onMoved?.(created.name, docIds.length);
        onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setBusy(false);
    }
  };

  const commitRename = async (folderId: string) => {
    const trimmed = editingName.trim();
    if (!trimmed || busy) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await renameFolder(folderId, trimmed);
      setEditingId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '重命名失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteFolder = async (folder: FolderRecord) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await deleteFolder(folder.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      disableClose={busy}
      closeOnBackdrop
      ariaLabel={isMoveMode ? '移动到分类夹' : '管理分类夹'}
      panelClassName="flex max-h-[82vh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl dark:border-white/10 dark:bg-[#151821]"
    >
        {/* 头部 */}
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-4 dark:border-white/[0.06]">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {isMoveMode ? `移入分类夹（已选 ${docIds.length} 份）` : '管理分类夹'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {isMoveMode
                ? '点击目标分类夹立即归档，或新建一个分类夹'
                : '创建、重命名或解散分类夹（解散不会删除文档）'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
          >
            <IconX size={16} />
          </button>
        </div>

        {/* 新建分类夹输入行 */}
        <div className="border-b border-slate-100 px-6 py-3.5 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <IconFolderPlus
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  if (error) setError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleCreate();
                }}
                placeholder={isMoveMode ? '新建分类夹并移入…' : '输入新分类夹名称…'}
                maxLength={32}
                className="h-9.5 w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-9 pr-3 text-xs text-slate-900 outline-none transition-all focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={busy || newName.trim().length === 0}
              className="h-9.5 shrink-0 rounded-xl bg-slate-900 px-3.5 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
            >
              {isMoveMode ? '新建并移入' : '新建'}
            </button>
          </div>
          {error && <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
        </div>

        {/* 分类夹列表 */}
        <div className="flex-1 space-y-1.5 overflow-y-auto px-4 py-3">
          {isMoveMode && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSelectFolder(null)}
              className={`flex w-full items-center justify-between rounded-2xl px-3.5 py-2.5 text-left text-xs transition-colors ${
                currentFolderId === undefined && docIds.length === 1
                  ? 'bg-slate-100 text-slate-900 dark:bg-white/[0.09] dark:text-white'
                  : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-white/[0.05]'
              }`}
            >
              <span className="flex items-center gap-2.5 font-medium">
                <IconFolder size={15} className="text-slate-400" />
                <span>移出分类夹（归入未分类）</span>
              </span>
              {currentFolderId === undefined && docIds.length === 1 && (
                <IconCheck size={14} className="text-slate-700 dark:text-slate-200" />
              )}
            </button>
          )}

          {folders.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
              还没有分类夹，在上方输入名称即可创建
            </div>
          ) : (
            folders.map((folder) => {
              const count = folderCounts.get(folder.id) ?? 0;
              const isCurrent = isMoveMode && docIds.length === 1 && currentFolderId === folder.id;
              const isEditing = editingId === folder.id;

              return (
                <div
                  key={folder.id}
                  className={`group flex items-center gap-2 rounded-2xl px-3 py-2 transition-colors ${
                    isCurrent
                      ? 'bg-slate-100 dark:bg-white/[0.09]'
                      : 'hover:bg-slate-50 dark:hover:bg-white/[0.05]'
                  }`}
                >
                  {isEditing ? (
                    <div className="flex flex-1 items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            void commitRename(folder.id);
                          } else if (e.key === 'Escape') {
                            setEditingId(null);
                          }
                        }}
                        maxLength={32}
                        className="h-8 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none dark:border-white/20 dark:bg-[#1c202c] dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => void commitRename(folder.id)}
                        className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-white dark:text-slate-950"
                      >
                        保存
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy || !isMoveMode}
                        onClick={() => void handleSelectFolder(folder)}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 py-0.5 text-left ${
                          isMoveMode ? 'cursor-pointer' : 'cursor-default'
                        }`}
                      >
                        <IconFolder
                          size={16}
                          className="shrink-0 text-indigo-500/90 dark:text-indigo-400"
                        />
                        <span className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">
                          {folder.name}
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                          {count}
                        </span>
                        {isCurrent && (
                          <IconCheck
                            size={14}
                            className="ml-auto shrink-0 text-indigo-600 dark:text-indigo-400"
                          />
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(folder.id);
                            setEditingName(folder.name);
                          }}
                          aria-label={`重命名 ${folder.name}`}
                          title="重命名"
                          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                        >
                          <IconEdit size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteFolder(folder)}
                          aria-label={`删除分类夹 ${folder.name}`}
                          title="解散分类夹（保留文档）"
                          className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                        >
                          <IconTrash size={13} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
    </Modal>
  );
}
