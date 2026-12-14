import { memo, useRef, type MutableRefObject } from 'react';
import type { AnalysisStatus, DocumentRecord } from '../../types/database';
import { formatDateTime, formatFileSize } from '../../lib/format';
import {
  IconCheck,
  IconFileText,
  IconFolder,
  IconGripVertical,
  IconLock,
  IconTrash,
} from '../common/Icons';

const STATUS_DOT: Record<
  AnalysisStatus,
  { label: string; dotClass: string; textClass: string } | null
> = {
  none: null,
  running: {
    label: '解读中',
    dotClass: 'bg-indigo-500 animate-pulse',
    textClass: 'text-indigo-600 dark:text-indigo-400',
  },
  done: {
    label: '已解读',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-600 dark:text-emerald-400',
  },
  error: {
    label: '失败',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-600 dark:text-rose-400',
  },
};

interface DocumentCardProps {
  doc: DocumentRecord;
  thumbnailUrl?: string;
  folderName?: string;
  onOpen: (docId: string, originRect?: DOMRect) => void;
  onDelete: (doc: DocumentRecord) => void;
  onMoveFolder?: (doc: DocumentRecord) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (docId: string) => void;
  canDragSort?: boolean;
  dragging?: boolean;
  onCardPointerDown?: (e: React.PointerEvent, docId: string) => void;
  onDragHandlePointerDown?: (e: React.PointerEvent, docId: string) => void;
  suppressClickRef?: MutableRefObject<boolean>;
}

/**
 * 极简画册式文档卡片(memo 化 + 批量缩略图 + 长按多选与实时跟手拖拽):
 *  - 长按卡片进入多选模式并自动勾选当前卡片；继续按住拖动可实时跟手换位排序；
 *  - 多选模式下右上角展示 touch-action:none 拖拽手柄，安卓平板一按即拖零冲突；
 *  - 点击卡片时回传视口 DOMRect，驱动类 VIVO OriginOS 卡片放大进入阅读器转场。
 */
const DocumentCard = memo(function DocumentCard({
  doc,
  thumbnailUrl,
  folderName,
  onOpen,
  onDelete,
  onMoveFolder,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  canDragSort = false,
  dragging = false,
  onCardPointerDown,
  onDragHandlePointerDown,
  suppressClickRef,
}: DocumentCardProps) {
  const articleRef = useRef<HTMLElement>(null);
  const status = STATUS_DOT[doc.analysisStatus];
  const displayName = doc.name.replace(/\.(pdf|docx|pptx)$/i, '');

  const handlePrimaryClick = () => {
    if (suppressClickRef?.current) return;
    if (selectionMode) {
      onToggleSelect?.(doc.id);
    } else {
      onOpen(doc.id, articleRef.current?.getBoundingClientRect());
    }
  };

  const draggingStyle: React.CSSProperties | undefined = dragging
    ? {
        zIndex: 35,
        willChange: 'transform',
        transition: 'none',
      }
    : undefined;

  return (
    <article
      ref={articleRef}
      data-doc-id={doc.id}
      onPointerDown={(e) => onCardPointerDown?.(e, doc.id)}
      onContextMenu={(e) => e.preventDefault()}
      style={draggingStyle}
      className={`${dragging ? '' : 'sm-card-contain'} group relative flex select-none flex-col overflow-hidden rounded-2xl transition-transform transition-shadow duration-200 ease-out ${
        dragging
          ? 'bg-white opacity-95 shadow-[0_20px_48px_-10px_rgba(15,23,42,0.28)] ring-2 ring-indigo-500 dark:bg-[#191d28] dark:ring-indigo-400'
          : selected
            ? 'bg-white ring-2 ring-slate-900 shadow-md dark:bg-[#151821] dark:ring-white'
            : 'bg-white ring-1 ring-slate-200/75 hover:-translate-y-0.5 hover:shadow-[0_12px_32px_-12px_rgba(15,23,42,0.12)] hover:ring-slate-300/90 dark:bg-[#13161f] dark:ring-white/[0.07] dark:hover:ring-white/[0.15]'
      }`}
    >
      <button
        type="button"
        onClick={handlePrimaryClick}
        aria-label={selectionMode ? `选择 ${doc.name}` : `打开 ${doc.name}`}
        className="flex flex-1 flex-col text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.985] transition-transform duration-150"
      >
        {/* 封面纸张展台 */}
        <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-slate-100/75 p-3.5 dark:bg-white/[0.025]">
          {thumbnailUrl ? (
            <img
              src={thumbnailUrl}
              alt=""
              loading="lazy"
              decoding="async"
              className="max-h-full max-w-full rounded-[4px] bg-white object-contain shadow-[0_4px_14px_rgba(15,23,42,0.09)] ring-1 ring-black/[0.05] transition-transform duration-300 ease-out group-hover:scale-[1.025]"
              draggable={false}
            />
          ) : (
            <div className="flex h-20 w-16 items-center justify-center rounded-lg bg-white/80 text-slate-300 shadow-xs ring-1 ring-slate-200/60 dark:bg-white/[0.05] dark:text-slate-600 dark:ring-white/10">
              <IconFileText size={24} />
            </div>
          )}

          {/* 所属分类夹角标 */}
          {folderName && (
            <span className="absolute bottom-2.5 left-2.5 flex max-w-[70%] items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 shadow-xs ring-1 ring-black/[0.05] backdrop-blur-xs dark:bg-slate-900/85 dark:text-slate-300 dark:ring-white/10">
              <IconFolder size={10} className="shrink-0 text-indigo-500 dark:text-indigo-400" />
              <span className="truncate">{folderName}</span>
            </span>
          )}

          {/* 加密标识 */}
          {doc.password && (
            <span
              className="absolute bottom-2.5 right-2.5 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-slate-500 shadow-xs backdrop-blur-xs dark:bg-slate-900/85 dark:text-slate-400"
              title="已保存解锁密码"
            >
              <IconLock size={12} />
            </span>
          )}

          {/* 多选勾选指示器 */}
          {selectionMode && (
            <span
              className={`absolute left-3 top-3 flex h-6 w-6 items-center justify-center rounded-full transition-all duration-150 ${
                selected
                  ? 'scale-100 bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-950'
                  : 'bg-white/90 text-transparent ring-1 ring-slate-300 backdrop-blur-xs dark:bg-slate-900/80 dark:ring-white/25'
              }`}
              aria-hidden="true"
            >
              <IconCheck size={13} />
            </span>
          )}
        </div>

        {/* 文本元信息区 */}
        <div className="flex w-full flex-1 flex-col justify-between gap-2 px-3.5 py-3">
          <h3
            title={doc.name}
            className="line-clamp-2 text-[13.5px] font-medium leading-snug tracking-tight text-slate-800 dark:text-slate-100"
          >
            {displayName}
          </h3>

          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 dark:text-slate-500">
            <span className="truncate">
              {doc.pageCount} 页 · {formatFileSize(doc.size)} · {formatDateTime(doc.addedAt)}
            </span>
            {status && (
              <span className={`flex shrink-0 items-center gap-1 font-medium ${status.textClass}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
                {status.label}
              </span>
            )}
          </div>
        </div>
      </button>

      {/* 多选模式下显示专属拖拽排序手柄(touch-action:none,安卓一按即拖 100% 不与页面滚动冲突) */}
      {selectionMode && canDragSort && onDragHandlePointerDown && (
        <button
          type="button"
          data-drag-handle="true"
          data-card-action="true"
          aria-label={`拖动排序 ${doc.name}`}
          title="按住拖动排序"
          onPointerDown={(e) => {
            e.stopPropagation();
            onDragHandlePointerDown(e, doc.id);
          }}
          style={{ touchAction: 'none' }}
          className="absolute right-2.5 top-2.5 flex h-8 w-8 cursor-grab items-center justify-center rounded-full bg-white/92 text-slate-600 shadow-sm ring-1 ring-slate-200/80 backdrop-blur-xs transition-colors hover:bg-slate-900 hover:text-white active:cursor-grabbing dark:bg-slate-900/85 dark:text-slate-300 dark:ring-white/15 dark:hover:bg-white dark:hover:text-slate-950"
        >
          <IconGripVertical size={15} />
        </button>
      )}

      {/* 非多选模式右上角快捷操作:移入分类夹 + 删除 */}
      {!selectionMode && (
        <div className="absolute right-2.5 top-2.5 flex items-center gap-1 opacity-85 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
          {onMoveFolder && (
            <button
              type="button"
              data-card-action="true"
              aria-label={`分类 ${doc.name}`}
              title="移入分类夹"
              onClick={() => onMoveFolder(doc)}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/88 text-slate-500 shadow-xs ring-1 ring-slate-200/70 backdrop-blur-xs transition-all duration-150 hover:bg-indigo-50 hover:text-indigo-600 hover:ring-indigo-200 active:scale-95 dark:bg-slate-900/80 dark:text-slate-400 dark:ring-white/10 dark:hover:bg-indigo-950/70 dark:hover:text-indigo-400"
            >
              <IconFolder size={13} />
            </button>
          )}
          <button
            type="button"
            data-card-action="true"
            aria-label={`删除 ${doc.name}`}
            title="删除文档"
            onClick={() => onDelete(doc)}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-white/88 text-slate-400 shadow-xs ring-1 ring-slate-200/70 backdrop-blur-xs transition-all duration-150 hover:bg-rose-50 hover:text-rose-600 hover:ring-rose-200 active:scale-95 dark:bg-slate-900/80 dark:text-slate-400 dark:ring-white/10 dark:hover:bg-rose-950/70 dark:hover:text-rose-400"
          >
            <IconTrash size={13.5} />
          </button>
        </div>
      )}
    </article>
  );
});

export default DocumentCard;
