import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import type { DocumentRecord } from '../../types/database';
import {
  deleteDocumentCascade,
  listDocuments,
  listFolders,
  listThumbnailsMap,
  reorderDocuments,
} from '../../db/documentRepo';
import { cleanupDocAnalysis } from '../../lib/ai/analysisManager';
import { useAnimatedPresence } from '../../hooks/useAnimatedPresence';
import DocumentCard from './DocumentCard';
import FolderPickerDialog from './FolderPickerDialog';
import ConfirmDialog from '../common/ConfirmDialog';
import {
  IconAlert,
  IconBookOpen,
  IconFolder,
  IconFolderPlus,
  IconSettings,
  IconSparkles,
  IconUpload,
} from '../common/Icons';

const MultiDocTaskDialog = lazy(() => import('./MultiDocTaskDialog'));

interface LibraryViewProps {
  onOpenDoc: (docId: string, originRect?: DOMRect) => void;
  onTriggerImport: () => void;
  onNotify?: (text: string) => void;
  apiConfigured: boolean;
  onOpenSettings: () => void;
  onOpenGuideDoc: () => void;
  onOpenWelcome: () => void;
  searchQuery: string;
  onClearSearch: () => void;
  multiSelect: boolean;
  onEnterMultiSelect: () => void;
  onExitMultiSelect: () => void;
}

const FOLDER_ALL = '__all__';
const FOLDER_UNCATEGORIZED = '__uncategorized__';

export default function LibraryView({
  onOpenDoc,
  onTriggerImport,
  onNotify,
  apiConfigured,
  onOpenSettings,
  onOpenGuideDoc,
  onOpenWelcome,
  searchQuery,
  onClearSearch,
  multiSelect,
  onEnterMultiSelect,
  onExitMultiSelect,
}: LibraryViewProps) {
  const documents = useLiveQuery(() => listDocuments(), []);
  const folders = useLiveQuery(() => listFolders(), []) ?? [];
  const thumbnailsMap = useLiveQuery(() => listThumbnailsMap(), []);

  const [activeFolder, setActiveFolder] = useState<string>(FOLDER_ALL);
  const [folderDialog, setFolderDialog] = useState<{
    open: boolean;
    docIds: string[];
    currentFolderId?: string;
    exitSelectionAfter?: boolean;
  }>({ open: false, docIds: [] });

  const [pendingDelete, setPendingDelete] = useState<DocumentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [taskOpen, setTaskOpen] = useState(false);

  // 长按进入多选 + 零重渲染跟手拖拽排序状态
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const dragElRef = useRef<HTMLElement | null>(null);
  const flipCleanupsRef = useRef(
    new WeakMap<HTMLElement, { timer: number; onEnd: () => void }>(),
  );
  const longPressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number; docId: string; pointerId: number } | null>(
    null,
  );
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const prevRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const draggedOldCenterRef = useRef<{ x: number; y: number } | null>(null);
  const lastSwapAtRef = useRef(0);
  const dragMovedRef = useRef(false);
  const draggingIdRef = useRef<string | null>(null);
  const dragOrderRef = useRef<string[] | null>(null);
  const suppressClickRef = useRef(false);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;

  // 退出多选模式时清空选中集合
  useEffect(() => {
    if (!multiSelect) {
      setSelectedIds(new Set());
    }
  }, [multiSelect]);

  // 若当前选中的分类夹已被删除,自动回到「全部」
  useEffect(() => {
    if (activeFolder === FOLDER_ALL || activeFolder === FOLDER_UNCATEGORIZED) return;
    if (folders.length > 0 && !folders.some((f) => f.id === activeFolder)) {
      setActiveFolder(FOLDER_ALL);
    } else if (folders.length === 0) {
      setActiveFolder(FOLDER_ALL);
    }
  }, [folders, activeFolder]);

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of folders) map.set(f.id, f.name);
    return map;
  }, [folders]);

  const { folderCounts, uncategorizedCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let uncat = 0;
    for (const d of documents ?? []) {
      if (d.folderId && folderNameMap.has(d.folderId)) {
        counts.set(d.folderId, (counts.get(d.folderId) ?? 0) + 1);
      } else {
        uncat += 1;
      }
    }
    return { folderCounts: counts, uncategorizedCount: uncat };
  }, [documents, folderNameMap]);

  const canDragSort = searchQuery.trim().length === 0 && activeFolder === FOLDER_ALL;
  const canDragSortRef = useRef(canDragSort);
  canDragSortRef.current = canDragSort;

  const filteredDocs = useMemo(() => {
    if (!documents) return undefined;

    let base = documents;
    if (dragOrder && activeFolder === FOLDER_ALL && !searchQuery.trim()) {
      const map = new Map(documents.map((d) => [d.id, d]));
      const ordered: DocumentRecord[] = [];
      for (const id of dragOrder) {
        const item = map.get(id);
        if (item) ordered.push(item);
      }
      for (const d of documents) {
        if (!dragOrder.includes(d.id)) ordered.push(d);
      }
      base = ordered;
    }

    if (activeFolder === FOLDER_UNCATEGORIZED) {
      base = base.filter((d) => !d.folderId || !folderNameMap.has(d.folderId));
    } else if (activeFolder !== FOLDER_ALL) {
      base = base.filter((d) => d.folderId === activeFolder);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      base = base.filter((d) => d.name.toLowerCase().includes(q));
    }
    return base;
  }, [documents, searchQuery, dragOrder, activeFolder, folderNameMap]);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressStartRef.current = null;
  }, []);

  /** 启动指定卡片的跟手拖拽排序（直接操作被拖卡片 transform，零 React 重渲染） */
  const beginDrag = useCallback((docId: string, startX: number, startY: number) => {
    const docs = documentsRef.current;
    if (!docs || !canDragSortRef.current) return;
    const order = docs.map((d) => d.id);
    draggingIdRef.current = docId;
    dragOrderRef.current = order;
    dragOriginRef.current = { x: startX, y: startY };
    dragPointerRef.current = { x: startX, y: startY };
    dragOffsetRef.current = { x: 0, y: 0 };
    dragMovedRef.current = false;
    suppressClickRef.current = true;
    const cardEl =
      gridRef.current?.querySelector<HTMLElement>(`[data-doc-id="${CSS.escape(docId)}"]`) ?? null;
    dragElRef.current = cardEl;
    if (cardEl) {
      cardEl.style.transform = 'translate3d(0px, 0px, 0) scale(1.045)';
    }
    setDraggingId(docId);
    setDragOrder(order);
  }, []);

  /** 长按卡片:340ms 自动进入多选并勾选当前卡片,同时进入跟手拖拽待命(按住继续拖即排序,松手则停留在多选) */
  const handleCardPointerDown = useCallback(
    (e: React.PointerEvent, docId: string) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement)?.closest('[data-card-action="true"]')) return;
      if (multiSelect) return;

      clearLongPress();
      const startX = e.clientX;
      const startY = e.clientY;
      pressStartRef.current = { x: startX, y: startY, docId, pointerId: e.pointerId };

      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const currentStart = pressStartRef.current;
        if (!currentStart || currentStart.docId !== docId) return;
        suppressClickRef.current = true;
        onEnterMultiSelect();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.add(docId);
          return next;
        });
        navigator.vibrate?.(25);
        if (canDragSortRef.current) {
          beginDrag(docId, currentStart.x, currentStart.y);
        }
      }, 340);
    },
    [multiSelect, clearLongPress, onEnterMultiSelect, beginDrag],
  );

  /** 多选模式下按住右上角拖拽手柄:0ms 立即开始跟手拖拽(touch-action:none 彻底免疫安卓滚动抢占) */
  const handleDragHandlePointerDown = useCallback(
    (e: React.PointerEvent, docId: string) => {
      if (e.button !== 0 || !canDragSortRef.current) return;
      e.preventDefault();
      clearLongPress();
      navigator.vibrate?.(15);
      beginDrag(docId, e.clientX, e.clientY);
    },
    [clearLongPress, beginDrag],
  );

  // 换位后浏览器绘制前执行 FLIP:
  // 1) 拖拽卡片反补槽位位移差,始终像素级锁定在手指原始按压点(绝不跳边);
  // 2) 其余被挤开的卡片平滑滑移避让(280ms iOS/OriginOS 流体曲线)。
  useLayoutEffect(() => {
    const prevRects = prevRectsRef.current;
    const container = gridRef.current;
    if (!prevRects || !container) return;
    prevRectsRef.current = null;

    const activeId = draggingIdRef.current;
    const oldDraggedCenter = draggedOldCenterRef.current;
    draggedOldCenterRef.current = null;

    const cards = container.querySelectorAll<HTMLElement>('[data-doc-id]');
    const dodgers: Array<{ el: HTMLElement; dx: number; dy: number }> = [];

    for (const el of cards) {
      const id = el.dataset.docId;
      if (!id) continue;
      const curr = el.getBoundingClientRect();

      if (id === activeId && oldDraggedCenter && dragOriginRef.current && dragPointerRef.current) {
        const curOff = dragOffsetRef.current;
        const newNaturalCenterX = curr.left + curr.width / 2 - curOff.x;
        const newNaturalCenterY = curr.top + curr.height / 2 - curOff.y;
        const slotDeltaX = newNaturalCenterX - oldDraggedCenter.x;
        const slotDeltaY = newNaturalCenterY - oldDraggedCenter.y;

        dragOriginRef.current = {
          x: dragOriginRef.current.x + slotDeltaX,
          y: dragOriginRef.current.y + slotDeltaY,
        };
        const nextOff = {
          x: dragPointerRef.current.x - dragOriginRef.current.x,
          y: dragPointerRef.current.y - dragOriginRef.current.y,
        };
        dragOffsetRef.current = nextOff;
        dragElRef.current = el;
        el.style.transform = `translate3d(${nextOff.x}px, ${nextOff.y}px, 0) scale(1.045)`;
        continue;
      }

      const prev = prevRects.get(id);
      if (!prev) continue;
      const dx = prev.left - curr.left;
      const dy = prev.top - curr.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        dodgers.push({ el, dx, dy });
      }
    }

    if (dodgers.length === 0) return;

    const cleanups = flipCleanupsRef.current;
    // 批量先置于旧位置(无过渡)，并清理上一次未完成的 FLIP 定时器防止连续换位互相覆盖
    for (const { el, dx, dy } of dodgers) {
      const prevCleanup = cleanups.get(el);
      if (prevCleanup) {
        window.clearTimeout(prevCleanup.timer);
        el.removeEventListener('transitionend', prevCleanup.onEnd);
        cleanups.delete(el);
      }
      el.style.transition = 'none';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
    // 单次强制回流提交起始帧
    void container.offsetHeight;
    // 批量播放丝滑避让动画
    for (const { el } of dodgers) {
      el.style.transition = 'transform 280ms cubic-bezier(0.32, 0.72, 0, 1)';
      el.style.transform = 'translate3d(0, 0, 0)';
      const cleanup = () => {
        const current = cleanups.get(el);
        if (current && current.onEnd === cleanup) {
          window.clearTimeout(current.timer);
          cleanups.delete(el);
        }
        el.removeEventListener('transitionend', cleanup);
        el.style.transition = '';
        el.style.transform = '';
      };
      el.addEventListener('transitionend', cleanup, { once: true });
      const timer = window.setTimeout(cleanup, 320);
      cleanups.set(el, { timer, onEnd: cleanup });
    }
  }, [dragOrder]);

  useEffect(() => {
    const updateDragAt = (clientX: number, clientY: number) => {
      const activeId = draggingIdRef.current;
      const currentOrder = dragOrderRef.current;
      const origin = dragOriginRef.current;
      if (!activeId || !currentOrder || !origin) return;

      dragPointerRef.current = { x: clientX, y: clientY };
      const dx = clientX - origin.x;
      const dy = clientY - origin.y;
      if (Math.hypot(dx, dy) > 6) {
        dragMovedRef.current = true;
      }
      dragOffsetRef.current = { x: dx, y: dy };
      // 直接更新被拖卡片 transform，避免每帧触发整个书库 React 重渲染
      if (dragElRef.current) {
        dragElRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.045)`;
      }

      // 冷却 110ms 防止在两卡交界处抖动来回换位
      const now = performance.now();
      if (now - lastSwapAtRef.current < 110) return;

      const container = gridRef.current;
      if (!container) return;
      const cards = container.querySelectorAll<HTMLElement>('[data-doc-id]');
      let hoverId: string | null = null;
      for (const el of cards) {
        const id = el.dataset.docId;
        if (!id || id === activeId) continue;
        const rect = el.getBoundingClientRect();
        if (
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          hoverId = id;
          break;
        }
      }
      if (!hoverId) return;

      const fromIdx = currentOrder.indexOf(activeId);
      const toIdx = currentOrder.indexOf(hoverId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

      // 换位前快照所有卡片位置与拖拽卡当前自然槽位中心,供 useLayoutEffect 做零跳边 + 避让 FLIP
      const snapshot = new Map<string, DOMRect>();
      for (const el of cards) {
        const id = el.dataset.docId;
        if (!id) continue;
        const r = el.getBoundingClientRect();
        snapshot.set(id, r);
        if (id === activeId) {
          draggedOldCenterRef.current = {
            x: r.left + r.width / 2 - dx,
            y: r.top + r.height / 2 - dy,
          };
        }
      }
      prevRectsRef.current = snapshot;
      lastSwapAtRef.current = now;

      const next = [...currentOrder];
      next.splice(fromIdx, 1);
      next.splice(toIdx, 0, activeId);
      dragOrderRef.current = next;
      setDragOrder(next);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!draggingIdRef.current && pressStartRef.current) {
        const dx = e.clientX - pressStartRef.current.x;
        const dy = e.clientY - pressStartRef.current.y;
        if (Math.hypot(dx, dy) > 16) {
          clearLongPress();
        }
        return;
      }
      if (!draggingIdRef.current) return;
      updateDragAt(e.clientX, e.clientY);
    };

    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (!draggingIdRef.current && pressStartRef.current) {
        const dx = t.clientX - pressStartRef.current.x;
        const dy = t.clientY - pressStartRef.current.y;
        if (Math.hypot(dx, dy) > 16) {
          clearLongPress();
        }
        return;
      }
      if (!draggingIdRef.current) return;
      if (e.cancelable) e.preventDefault();
      updateDragAt(t.clientX, t.clientY);
    };

    const finishDrag = () => {
      clearLongPress();
      const activeId = draggingIdRef.current;
      const finalOrder = dragOrderRef.current;
      const didMove = dragMovedRef.current;

      if (!activeId) {
        if (suppressClickRef.current) {
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 150);
        }
        return;
      }

      if (dragElRef.current) {
        dragElRef.current.style.transform = '';
        dragElRef.current = null;
      }
      draggingIdRef.current = null;
      dragOrderRef.current = null;
      dragOriginRef.current = null;
      dragMovedRef.current = false;
      setDraggingId(null);

      if (finalOrder && didMove) {
        void reorderDocuments(finalOrder).finally(() => {
          setDragOrder(null);
        });
      } else {
        setDragOrder(null);
      }

      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 160);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('touchend', finishDrag);
    window.addEventListener('touchcancel', finishDrag);
    return () => {
      clearLongPress();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('touchend', finishDrag);
      window.removeEventListener('touchcancel', finishDrag);
    };
  }, [clearLongPress]);

  const toggleSelect = useCallback((docId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);

  const exitMultiSelect = useCallback(() => {
    setSelectedIds(new Set());
    onExitMultiSelect();
  }, [onExitMultiSelect]);

  // 多选模式下点击书库旁边空白处自动退出多选
  useEffect(() => {
    if (!multiSelect) return;
    const onGlobalClick = (e: MouseEvent) => {
      if (suppressClickRef.current || draggingIdRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-doc-id]') ||
        target.closest('[data-multiselect-keep="true"]') ||
        target.closest('header') ||
        target.closest('[role="dialog"]') ||
        target.closest('[role="alertdialog"]')
      ) {
        return;
      }
      exitMultiSelect();
    };
    window.addEventListener('click', onGlobalClick);
    return () => window.removeEventListener('click', onGlobalClick);
  }, [multiSelect, exitMultiSelect]);

  const handleMoveSingleDoc = useCallback((doc: DocumentRecord) => {
    setFolderDialog({
      open: true,
      docIds: [doc.id],
      currentFolderId: doc.folderId,
      exitSelectionAfter: false,
    });
  }, []);

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setActionError('');
    try {
      cleanupDocAnalysis(pendingDelete.id);
      await deleteDocumentCascade(pendingDelete.id);
      setSelectedIds((prev) => {
        if (!prev.has(pendingDelete.id)) return prev;
        const next = new Set(prev);
        next.delete(pendingDelete.id);
        return next;
      });
      setPendingDelete(null);
    } catch (e) {
      setActionError(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDeleting(false);
    }
  };

  const selectedDocs = useMemo(
    () => (documents ?? []).filter((d) => selectedIds.has(d.id)),
    [documents, selectedIds],
  );
  const showBottomBar = multiSelect && selectedIds.size > 0;
  const bottomBarAnim = useAnimatedPresence(showBottomBar, 220);
  const allFilteredSelected =
    filteredDocs !== undefined &&
    filteredDocs.length > 0 &&
    filteredDocs.every((d) => selectedIds.has(d.id));

  return (
    <section aria-label="文档库" className="pb-24">
      {actionError && (
        <div className="mb-5 flex items-center gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/80 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          <IconAlert size={15} />
          <span>{actionError}</span>
        </div>
      )}

      {/* 分类夹横向筛选胶囊栏 */}
      {documents && documents.length > 0 && (
        <div
          data-multiselect-keep="true"
          className="mb-5 flex items-center gap-2 overflow-x-auto pb-1"
        >
          <button
            type="button"
            onClick={() => setActiveFolder(FOLDER_ALL)}
            className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-all duration-200 active:scale-[0.97] ${
              activeFolder === FOLDER_ALL
                ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
                : 'border border-slate-200/85 bg-white/80 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
            }`}
          >
            <span>全部</span>
            <span className="tabular-nums opacity-70">{documents.length}</span>
          </button>

          {folders.map((folder) => {
            const active = activeFolder === folder.id;
            const count = folderCounts.get(folder.id) ?? 0;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => setActiveFolder(folder.id)}
                className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-all duration-200 active:scale-[0.97] ${
                  active
                    ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
                    : 'border border-slate-200/85 bg-white/80 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
                }`}
              >
                <IconFolder
                  size={13}
                  className={active ? 'text-indigo-600 dark:text-indigo-300' : 'text-indigo-500/80 dark:text-indigo-400'}
                />
                <span className="max-w-32 truncate">{folder.name}</span>
                <span className="tabular-nums opacity-70">{count}</span>
              </button>
            );
          })}

          {folders.length > 0 && uncategorizedCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveFolder(FOLDER_UNCATEGORIZED)}
              className={`flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-all duration-200 active:scale-[0.97] ${
                activeFolder === FOLDER_UNCATEGORIZED
                  ? 'bg-slate-200/85 text-slate-900 ring-1 ring-slate-300/75 dark:bg-white/[0.15] dark:text-white dark:ring-1 dark:ring-white/[0.14]'
                  : 'border border-slate-200/85 bg-white/80 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
              }`}
            >
              <span>未分类</span>
              <span className="tabular-nums opacity-70">{uncategorizedCount}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setFolderDialog({ open: true, docIds: [] })}
            className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-dashed border-slate-300/90 px-3 text-xs font-medium text-slate-500 transition-colors hover:border-slate-400 hover:bg-white hover:text-slate-800 active:scale-[0.97] dark:border-white/15 dark:text-slate-400 dark:hover:border-white/30 dark:hover:bg-white/[0.05] dark:hover:text-slate-200"
          >
            <IconFolderPlus size={13.5} />
            <span>{folders.length > 0 ? '管理分类夹' : '新建分类夹'}</span>
          </button>
        </div>
      )}

      {filteredDocs === undefined ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[4/4.3] rounded-2xl bg-white/70 ring-1 ring-slate-200/60 sm-shimmer dark:bg-white/[0.03] dark:ring-white/[0.06]"
            />
          ))}
        </div>
      ) : documents && documents.length === 0 ? (
        <div className="mx-auto mt-6 w-full max-w-2xl space-y-5">
          {/* 主导入引导卡片 */}
          <div className="rounded-3xl border border-dashed border-slate-300/90 bg-white/70 px-6 py-10 text-center shadow-xs transition-colors dark:border-white/15 dark:bg-white/[0.025] sm:px-10 sm:py-12">
            <span className="mx-auto flex h-13 w-13 items-center justify-center rounded-2xl bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-950">
              <IconUpload size={22} />
            </span>
            <h2 className="mt-4 text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              书库还是空的，导入你的第一份文档吧
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              支持 PDF 课件、学术论文、Word (.docx) 与 PowerPoint (.pptx) 文档，全部保存在本机离线可读。桌面端可直接把文件拖入窗口。
            </p>

            {/* 主次行动按钮 */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={onTriggerImport}
                className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition-all hover:bg-slate-800 active:scale-[0.97] dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
              >
                <IconUpload size={14} />
                <span>导入 PDF / Word 文档</span>
              </button>

              <button
                type="button"
                onClick={onOpenGuideDoc}
                className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/90 bg-indigo-50/75 px-4 py-2.5 text-xs font-medium text-indigo-700 transition-all hover:bg-indigo-100/80 active:scale-[0.97] dark:border-indigo-500/25 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
              >
                <IconBookOpen size={14} />
                <span>打开内置使用指南</span>
              </button>

              {!apiConfigured && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 transition-all hover:border-slate-300 hover:bg-slate-50 active:scale-[0.97] dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200 dark:hover:bg-white/[0.1]"
                >
                  <IconSettings size={14} />
                  <span>配置 AI 接口</span>
                </button>
              )}
            </div>
          </div>

          {/* 三步快速上手指引 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-slate-200/75 bg-white/75 p-4 dark:border-white/[0.07] dark:bg-white/[0.025]">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-700 dark:bg-white/[0.08] dark:text-slate-200">
                1
              </span>
              <h3 className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                导入课件或论文
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                点击右上角「+」或上方按钮批量导入 .pdf / .docx / .pptx，长按卡片可拖动排序或归入分类夹。
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/75 bg-white/75 p-4 dark:border-white/[0.07] dark:bg-white/[0.025]">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-700 dark:bg-white/[0.08] dark:text-slate-200">
                2
              </span>
              <h3 className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                连接你的 AI 模型
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                在设置中填入 OpenAI 兼容接口（支持 DeepSeek、Qwen、GLM、Kimi 与思考强度调节）。
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/75 bg-white/75 p-4 dark:border-white/[0.07] dark:bg-white/[0.025]">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-700 dark:bg-white/[0.08] dark:text-slate-200">
                3
              </span>
              <h3 className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                全本解读 & 圈选问答
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                打开文档即可一键生成全本提纲，或用底部「框选 / 套索」圈出公式图表直接提问。
              </p>
            </div>
          </div>

          <div className="text-center">
            <button
              type="button"
              onClick={onOpenWelcome}
              className="text-xs font-medium text-slate-400 transition-colors hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-300"
            >
              重新查看新手欢迎引导 →
            </button>
          </div>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {searchQuery.trim()
              ? `未找到包含「${searchQuery}」的文档`
              : '该分类夹下暂无文档'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (searchQuery.trim()) onClearSearch();
              else setActiveFolder(FOLDER_ALL);
            }}
            className="mt-3 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-300"
          >
            {searchQuery.trim() ? '清除搜索' : '查看全部文档'}
          </button>
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-center justify-between">
            <p className="text-xs font-medium text-slate-400 dark:text-slate-500">
              {draggingId
                ? '拖动卡片到目标位置松手即可保存顺序'
                : multiSelect
                  ? `已选 ${selectedIds.size} 份 · 点选文档、拖动 ⋮⋮ 排序，点击空白处退出`
                  : canDragSort
                    ? `共 ${filteredDocs.length} 份文档 · 长按卡片进入多选或拖动排序`
                    : `当前视图共 ${filteredDocs.length} 份文档`}
            </p>
            {multiSelect && (
              <button
                type="button"
                data-multiselect-keep="true"
                onClick={() =>
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (allFilteredSelected) {
                      for (const d of filteredDocs) next.delete(d.id);
                    } else {
                      for (const d of filteredDocs) next.add(d.id);
                    }
                    return next;
                  })
                }
                className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              >
                {allFilteredSelected ? '取消全选' : '全选当前'}
              </button>
            )}
          </div>

          <div
            ref={gridRef}
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
            style={draggingId ? { touchAction: 'none' } : undefined}
          >
            {filteredDocs.map((doc) => (
              <DocumentCard
                key={doc.id}
                doc={doc}
                thumbnailUrl={thumbnailsMap?.get(doc.id)}
                folderName={
                  activeFolder === FOLDER_ALL && doc.folderId
                    ? folderNameMap.get(doc.folderId)
                    : undefined
                }
                onOpen={onOpenDoc}
                onDelete={setPendingDelete}
                onMoveFolder={handleMoveSingleDoc}
                selectionMode={multiSelect}
                selected={selectedIds.has(doc.id)}
                onToggleSelect={toggleSelect}
                canDragSort={canDragSort}
                dragging={draggingId === doc.id}
                onCardPointerDown={handleCardPointerDown}
                onDragHandlePointerDown={handleDragHandlePointerDown}
                suppressClickRef={suppressClickRef}
              />
            ))}
          </div>
        </>
      )}

      {/* 底部多选悬浮胶囊栏(Portal 到 body,随浅色/深色主题自适应蒙版毛玻璃质感) */}
      {bottomBarAnim.mounted &&
        createPortal(
          <div
            data-multiselect-keep="true"
            className={`fixed bottom-[calc(1.5rem+var(--safe-bottom))] left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/85 bg-white/72 p-1.5 pl-4 shadow-[0_12px_36px_-8px_rgba(15,23,42,0.14),0_2px_10px_rgba(15,23,42,0.05)] ring-1 ring-slate-900/[0.06] backdrop-blur-2xl backdrop-saturate-150 transition-all duration-260 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform dark:border-white/[0.12] dark:bg-[#141822]/72 dark:shadow-[0_16px_42px_-8px_rgba(0,0,0,0.65)] dark:ring-black/40 ${
              bottomBarAnim.visible
                ? 'translate-y-0 scale-100 opacity-100'
                : 'pointer-events-none translate-y-5 scale-95 opacity-0'
            }`}
          >
            <span className="whitespace-nowrap pr-1.5 text-xs font-medium text-slate-700 dark:text-slate-200">
              已选 {selectedIds.size} 份
            </span>
            <button
              type="button"
              onClick={() =>
                setFolderDialog({
                  open: true,
                  docIds: Array.from(selectedIds),
                  exitSelectionAfter: true,
                })
              }
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-900/[0.06] px-3.5 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-900/[0.05] transition-all hover:bg-slate-900/[0.11] hover:text-slate-950 active:scale-[0.97] dark:bg-white/[0.08] dark:text-slate-200 dark:ring-white/[0.08] dark:hover:bg-white/[0.15] dark:hover:text-white"
            >
              <IconFolder size={14} />
              <span>移入分类夹</span>
            </button>
            <button
              type="button"
              onClick={() => setTaskOpen(true)}
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-900/90 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:bg-slate-900 active:scale-[0.97] dark:bg-white/92 dark:text-slate-950 dark:hover:bg-white"
            >
              <IconSparkles size={14} />
              <span>AI 任务</span>
            </button>
            <button
              type="button"
              onClick={exitMultiSelect}
              className="shrink-0 whitespace-nowrap rounded-full px-3 py-2 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-900/[0.06] hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              完成
            </button>
          </div>,
          document.body,
        )}

      <Suspense fallback={null}>
        <MultiDocTaskDialog
          open={taskOpen && selectedDocs.length > 0}
          docs={selectedDocs}
          onClose={() => {
            setTaskOpen(false);
            exitMultiSelect();
          }}
        />
      </Suspense>

      <FolderPickerDialog
        open={folderDialog.open}
        folders={folders}
        folderCounts={folderCounts}
        docIds={folderDialog.docIds}
        currentFolderId={folderDialog.currentFolderId}
        onMoved={(folderName, count) => {
          onNotify?.(
            folderName
              ? `已将 ${count} 份文档移入「${folderName}」`
              : `已将 ${count} 份文档移出分类夹`,
          );
          if (folderDialog.exitSelectionAfter) {
            exitMultiSelect();
          }
        }}
        onClose={() => setFolderDialog((prev) => ({ ...prev, open: false }))}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="移除这份文档？"
        message={
          <>
            「<span className="font-medium text-slate-900 dark:text-slate-100">{pendingDelete?.name}</span>」
            的本地文件、AI 解读报告与全部圈选问答记录将被一并清除，无法恢复。
          </>
        }
        confirmLabel="彻底删除"
        danger
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
      />
    </section>
  );
}
