/**
 * 文档数据仓库层。
 * 业务组件不得直接操作 db 裸表,统一经由本模块读写,
 * 便于维护事务一致性(尤其是级联删除)与后续缓存/分页策略。
 */
import { db } from './database';
import { generateId } from '../lib/id';
import type {
  AnalysisRecord,
  AnalysisStatus,
  DocumentRecord,
  FolderRecord,
  MessageRecord,
  PdfBlobRecord,
  PageTextRecord,
  SnapshotRecord,
} from '../types/database';

/** 内存级当前页快照热缓存:保证点卡片进阅读器的首帧 0ms 同步拿到快照,无异步闪烁 */
const snapshotMemoryCache = new Map<string, SnapshotRecord>();

/** 单页文本少于该字数即视为"疑似扫描/纯图页"(阶段 3 分析时需截图给多模态模型) */
export const SHORT_TEXT_THRESHOLD = 30;

/** 判断单页提取文本是否过短(纯图/扫描页判定) */
export function isShortPageText(text: string): boolean {
  return text.trim().length < SHORT_TEXT_THRESHOLD;
}

/* ==================== 文档元数据 + PDF 文件 ==================== */

export interface AddDocumentInput {
  /** 可选:固定 id(自检等需要幂等的场景);缺省自动生成 uuid */
  id?: string;
  name: string;
  size: number;
  pageCount: number;
  blob: Blob;
  /** 封面缩略图 dataURL(JPEG Base64) */
  thumbnail: string;
  /** 文件类型:默认 pdf,兼容 docx / pptx */
  fileType?: 'pdf' | 'docx' | 'pptx';
  /** 可选:加密 PDF 的打开密码(仅本地保存,便于自动重开) */
  password?: string;
  /** 可选:原始文件字节的 SHA-256 指纹 */
  hash?: string;
  /** 可选:指纹算法,缺省为 sha256 */
  hashAlgorithm?: 'sha256';
}

/**
 * 导入文档:单事务内同时写入 documents / blobs / thumbnails 三张表,
 * 保证"列表中出现卡片 = 二进制与缩略图必然存在",杜绝半写状态。
 * @returns 新文档 id
 */
export async function addDocumentWithFile(input: AddDocumentInput): Promise<string> {
  const now = Date.now();
  const doc: DocumentRecord = {
    id: input.id ?? generateId(),
    name: input.name,
    size: input.size,
    pageCount: input.pageCount,
    addedAt: now,
    updatedAt: now,
    analysisStatus: 'none',
    ...(input.fileType ? { fileType: input.fileType } : {}),
    ...(input.password ? { password: input.password } : {}),
    ...(input.hash ? { hash: input.hash, hashAlgorithm: input.hashAlgorithm ?? 'sha256' } : {}),
  };
  await db.transaction('rw', [db.documents, db.blobs, db.thumbnails], async () => {
    await db.documents.add(doc);
    await db.blobs.add({ docId: doc.id, blob: input.blob });
    await db.thumbnails.add({ docId: doc.id, dataUrl: input.thumbnail });
  });
  return doc.id;
}

/** 文档库列表:优先按自定义拖拽排序(sortOrder 升序),新导入未排序文档按时间倒序排在最前 */
export async function listDocuments(): Promise<DocumentRecord[]> {
  const all = await db.documents.toArray();
  return all.sort((a, b) => {
    const aHas = typeof a.sortOrder === 'number';
    const bHas = typeof b.sortOrder === 'number';
    if (aHas && bHas) return a.sortOrder! - b.sortOrder!;
    if (!aHas && !bHas) return b.addedAt - a.addedAt;
    // 未显式排序的新导入文档置顶
    return aHas ? 1 : -1;
  });
}

/** 批量持久化文档库拖拽后的新顺序 */
export async function reorderDocuments(orderedIds: string[]): Promise<void> {
  await db.transaction('rw', db.documents, async () => {
    await Promise.all(
      orderedIds.map((id, index) => db.documents.update(id, { sortOrder: index })),
    );
  });
}

export function getDocument(id: string): Promise<DocumentRecord | undefined> {
  return db.documents.get(id);
}

/** 按原始字节指纹查找已有文档 */
export function findDocumentByHash(hash: string): Promise<DocumentRecord | undefined> {
  return db.documents.where('hash').equals(hash).first();
}

/** 为旧文档补写指纹(不更新 updatedAt,避免打乱书库排序) */
export async function updateDocumentHash(docId: string, hash: string): Promise<void> {
  await db.documents.update(docId, { hash, hashAlgorithm: 'sha256' });
}

/** 读取 PDF 原始二进制(阅读器渲染入口) */
export function getPdfBlob(id: string): Promise<PdfBlobRecord | undefined> {
  return db.blobs.get(id);
}

/** 批量读取全部封面缩略图(单事务消除书库 N+1 IndexedDB 查询) */
export async function listThumbnailsMap(): Promise<Map<string, string>> {
  const all = await db.thumbnails.toArray();
  const map = new Map<string, string>();
  for (const item of all) {
    map.set(item.docId, item.dataUrl);
  }
  return map;
}

/* ==================== 阅读器退出快照 ==================== */

/** 空闲预热全部页面快照到内存缓存,确保冷启动后首次重进文档也能 0ms 同步渲染快照 */
export async function prewarmPageSnapshots(): Promise<void> {
  try {
    const all = await db.snapshots.toArray();
    for (const item of all) {
      const existing = snapshotMemoryCache.get(item.docId);
      if (!existing || existing.updatedAt <= item.updatedAt) {
        snapshotMemoryCache.set(item.docId, item);
      }
    }
  } catch {
    /* ignore */
  }
}

/** 同步读取内存中的页面快照(供 ReaderView 挂载首帧使用) */
export function getCachedPageSnapshot(docId: string): SnapshotRecord | undefined {
  return snapshotMemoryCache.get(docId);
}

/** 异步读取页面快照(内存未命中时回退查询 IndexedDB) */
export async function getPageSnapshot(docId: string): Promise<SnapshotRecord | undefined> {
  const cached = snapshotMemoryCache.get(docId);
  if (cached) return cached;
  const record = await db.snapshots.get(docId);
  if (record) {
    snapshotMemoryCache.set(docId, record);
  }
  return record;
}

/** 保存退出时的当前页快照(同步写入内存缓存 + 异步持久化至 IndexedDB) */
export async function savePageSnapshot(record: SnapshotRecord): Promise<void> {
  snapshotMemoryCache.set(record.docId, record);
  await db.snapshots.put(record);
}

/* ==================== 分类夹管理 ==================== */

/** 按创建时间升序读取全部分类夹 */
export async function listFolders(): Promise<FolderRecord[]> {
  const all = await db.folders.toArray();
  return all.sort((a, b) => (a.sortOrder ?? a.createdAt) - (b.sortOrder ?? b.createdAt));
}

/** 新建分类夹 */
export async function createFolder(name: string): Promise<FolderRecord> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('分类夹名称不能为空');
  const record: FolderRecord = {
    id: generateId(),
    name: trimmed,
    createdAt: Date.now(),
  };
  await db.folders.add(record);
  return record;
}

/** 重命名分类夹 */
export async function renameFolder(folderId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('分类夹名称不能为空');
  await db.folders.update(folderId, { name: trimmed });
}

/** 删除分类夹(单事务:仅解散分类,夹内文档自动归回「未分类」绝不误删) */
export async function deleteFolder(folderId: string): Promise<void> {
  await db.transaction('rw', [db.folders, db.documents], async () => {
    await db.folders.delete(folderId);
    const docs = await db.documents.where('folderId').equals(folderId).toArray();
    if (docs.length > 0) {
      await Promise.all(
        docs.map((d) => db.documents.update(d.id, { folderId: undefined })),
      );
    }
  });
}

/** 批量将文档移入指定分类夹(folderId=null 表示移出分类夹归入未分类) */
export async function moveDocumentsToFolder(
  docIds: string[],
  folderId: string | null,
): Promise<void> {
  if (docIds.length === 0) return;
  const now = Date.now();
  await db.transaction('rw', db.documents, async () => {
    await Promise.all(
      docIds.map((id) =>
        db.documents.update(id, {
          folderId: folderId ?? undefined,
          updatedAt: now,
        }),
      ),
    );
  });
}

/** 更新全本分析状态(none → running → done / error) */
export async function setAnalysisStatus(docId: string, status: AnalysisStatus): Promise<void> {
  await db.documents.update(docId, { analysisStatus: status, updatedAt: Date.now() });
}

/**
 * 保存加密 PDF 的有效打开密码(随文档落库,重新打开免输)。
 * 统一走仓库层,保证 updatedAt 同步更新(组件不直接操作裸表)。
 */
export async function saveDocumentPassword(docId: string, password: string): Promise<void> {
  await db.documents.update(docId, { password, updatedAt: Date.now() });
}

/* ==================== 全本 AI 分析 ==================== */

/**
 * 分析完成后持久化结果并同步文档状态(单事务):
 * analyses 覆盖写入 + documents.analysisStatus 置为 done。
 */
export async function saveAnalysis(
  docId: string,
  markdown: string,
  model: string,
  stats?: AnalysisRecord['stats'],
): Promise<void> {
  await db.transaction('rw', [db.analyses, db.documents], async () => {
    const record: AnalysisRecord = {
      docId,
      markdown,
      model,
      finishedAt: Date.now(),
      ...(stats ? { stats } : {}),
    };
    await db.analyses.put(record);
    await db.documents.update(docId, { analysisStatus: 'done', updatedAt: Date.now() });
  });
}

export function getAnalysis(docId: string): Promise<AnalysisRecord | undefined> {
  return db.analyses.get(docId);
}

/* ==================== 逐页文本(阶段 3 使用) ==================== */

export interface PageTextInput {
  page: number;
  text: string;
}

/**
 * 批量写入某文档逐页文本;
 * 自动按 30 字阈值标记 needsImage(疑似纯图/扫描页)。
 * 重新提取时整段覆盖(bulkPut 按复合主键 upsert)。
 */
export async function putPageTexts(docId: string, pages: PageTextInput[]): Promise<void> {
  const records: PageTextRecord[] = pages.map((p) => ({
    docId,
    page: p.page,
    text: p.text,
    needsImage: isShortPageText(p.text) ? 1 : 0,
  }));
  await db.pageTexts.bulkPut(records);
}

/** 按页码升序读取某文档全部页文本(拼接全本上下文用) */
export function getPageTexts(docId: string): Promise<PageTextRecord[]> {
  return db.pageTexts.where('docId').equals(docId).sortBy('page');
}

/* ==================== 问答记录 ==================== */

/** 追加消息的入参:id 与 createdAt 由本层自动补全 */
export type AppendMessageInput = Omit<MessageRecord, 'id' | 'createdAt'>;

/**
 * 追加一条问答/分析消息(自动补 createdAt)。
 * @returns 自增主键 id
 */
export function appendMessage(msg: AppendMessageInput): Promise<number> {
  const record: MessageRecord = { ...msg, createdAt: Date.now() };
  return db.messages.add(record);
}

/** 读取某文档的圈选/页内问答历史（按时间升序） */
export function listSelectionMessages(docId: string): Promise<MessageRecord[]> {
  return db.messages
    .where('docId')
    .equals(docId)
    .filter((m) => m.kind === 'selection')
    .sortBy('createdAt');
}

/** 读取跨文档综合任务历史（按时间升序） */
export function listMultiDocMessages(): Promise<MessageRecord[]> {
  return db.messages
    .where('docId')
    .equals('')
    .filter((m) => m.kind === 'multi')
    .sortBy('createdAt');
}

/* ==================== 级联删除(删除功能核心) ==================== */

/**
 * 彻底删除一份文档:单事务内清理其在全部 9 张表中的数据,
 * 释放 IndexedDB 空间。UI 层调用前必须先做二次确认。
 * 事务保证"要么全删干净,要么整体回滚",不会出现半删状态。
 */
export async function deleteDocumentCascade(docId: string): Promise<void> {
  snapshotMemoryCache.delete(docId);
  await db.transaction(
    'rw',
    [
      db.documents,
      db.blobs,
      db.thumbnails,
      db.snapshots,
      db.pageTexts,
      db.analyses,
      db.messages,
      db.annotations,
      db.cards,
    ],
    async () => {
      await Promise.all([
        db.documents.delete(docId),
        db.blobs.delete(docId),
        db.thumbnails.delete(docId),
        db.snapshots.delete(docId),
        // 一对多表:按 docId 二级索引范围删除
        db.pageTexts.where('docId').equals(docId).delete(),
        db.analyses.delete(docId),
        db.messages.where('docId').equals(docId).delete(),
        db.annotations.where('docId').equals(docId).delete(),
        db.cards.where('docId').equals(docId).delete(),
      ]);
    },
  );
  // 同步清理该文档在 localStorage 中的阅读页码与精确进度记忆,杜绝孤儿键累积
  try {
    localStorage.removeItem(`slidemind.page.${docId}`);
    localStorage.removeItem(`slidemind.pos.${docId}`);
  } catch {
    /* ignore */
  }
}
