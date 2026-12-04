import { db } from './database';
import { generateId } from '../lib/id';
import type { Annotation } from '../types/database';

/** 批注草稿:仓储层补 id / createdAt / updatedAt 后落库 */
export type AnnotationDraft = Omit<Annotation, 'id' | 'createdAt' | 'updatedAt'>;

/** 批注可选颜色(高亮与墨迹共用一套) */
export const ANNOTATION_COLORS = ['#FACC15', '#4ADE80', '#60A5FA', '#F472B6', '#EF4444'] as const;

/** 手写墨迹可选线宽(页面坐标单位) */
export const INK_STROKE_WIDTHS = [1.5, 2.5, 4] as const;

/** 橡皮擦可选直径(CSS 像素):渲染与擦除半径按当前缩放自动换算 */
export const ERASER_SIZES = [12, 22, 36, 54] as const;

/** 新高亮默认颜色:黄色 */
export const DEFAULT_HIGHLIGHT_COLOR = '#FACC15';
/** 新墨迹默认颜色:红色 */
export const DEFAULT_INK_COLOR = '#EF4444';
/** 新墨迹默认线宽(页面坐标单位) */
export const DEFAULT_INK_STROKE_WIDTH = 2.5;
/** 橡皮擦默认直径(CSS 像素) */
export const DEFAULT_ERASER_SIZE = 22;

/** 新增一条批注:可传预设 id 以支持零闪烁乐观渲染,返回写入 id */
export async function addAnnotation(draft: AnnotationDraft, customId?: string): Promise<string> {
  const now = Date.now();
  const record: Annotation = {
    ...draft,
    id: customId ?? generateId(),
    createdAt: now,
    updatedAt: now,
  };
  await db.annotations.add(record);
  return record.id;
}

/** 单事务批量新增多条批注(用于跨页手写一次落库多页分段) */
export async function addAnnotationsBatch(
  items: Array<{ draft: AnnotationDraft; id?: string }>,
): Promise<void> {
  if (items.length === 0) return;
  const now = Date.now();
  const records: Annotation[] = items.map((item, i) => ({
    ...item.draft,
    id: item.id ?? generateId(),
    createdAt: now + i,
    updatedAt: now + i,
  }));
  await db.annotations.bulkAdd(records);
}

export interface EraseDiffPayload {
  /** 完全擦空的批注 id */
  deletedIds: string[];
  /** 被局部擦除但仍有剩余的批注(覆盖更新 points / rects) */
  updated: Array<{
    id: string;
    patch: Partial<Pick<Annotation, 'points' | 'rects'>>;
  }>;
  /** 一条墨迹从中间被擦断后拆分出的新段 */
  added: Annotation[];
}

/** 单事务提交一次橡皮擦拖拽产生的全部增删改,杜绝高频落库卡顿与闪烁 */
export async function applyEraseDiff(diff: EraseDiffPayload): Promise<void> {
  if (diff.deletedIds.length === 0 && diff.updated.length === 0 && diff.added.length === 0) {
    return;
  }
  const now = Date.now();
  await db.transaction('rw', db.annotations, async () => {
    const ops: Array<Promise<unknown>> = [];
    if (diff.deletedIds.length > 0) {
      ops.push(db.annotations.bulkDelete(diff.deletedIds));
    }
    for (const u of diff.updated) {
      ops.push(db.annotations.update(u.id, { ...u.patch, updatedAt: now }));
    }
    if (diff.added.length > 0) {
      ops.push(db.annotations.bulkPut(diff.added));
    }
    await Promise.all(ops);
  });
}

/** 按 [docId+page] 复合索引取某一页的全部批注 */
export async function getAnnotationsByPage(docId: string, page: number): Promise<Annotation[]> {
  return db.annotations.where('[docId+page]').equals([docId, page]).toArray();
}

/** 按可见页批量取批注(供 PdfCanvas nearPages 虚拟化读取) */
export async function getAnnotationsByPages(
  docId: string,
  pages: number[],
): Promise<Annotation[]> {
  if (pages.length === 0) return [];
  return db.annotations
    .where('[docId+page]')
    .anyOf(pages.map((p) => [docId, p]))
    .toArray();
}

/** 取整篇文档的全部批注(供批注列表面板按页分组展示) */
export async function getAnnotationsByDoc(docId: string): Promise<Annotation[]> {
  return db.annotations.where('docId').equals(docId).sortBy('createdAt');
}

/** 取整篇文档的批注条数(供工具栏角标) */
export async function countAnnotationsByDoc(docId: string): Promise<number> {
  return db.annotations.where('docId').equals(docId).count();
}

/**
 * 批量导入批注:按 id 去重,已存在的 id 跳过,返回实际新增条数。
 * 调用方需先经 parseAnnotationImport 校验。
 */
export async function importAnnotations(records: Annotation[]): Promise<number> {
  if (records.length === 0) return 0;
  const ids = records.map((r) => r.id);
  const existing = await db.annotations.where('id').anyOf(ids).primaryKeys();
  const existingSet = new Set(existing as string[]);
  const fresh = records.filter((r) => !existingSet.has(r.id));
  if (fresh.length === 0) return 0;
  await db.annotations.bulkPut(fresh);
  return fresh.length;
}

/** 更新一条批注(改颜色/笔记/坐标),同步刷新 updatedAt */
export async function updateAnnotation(
  id: string,
  patch: Partial<Omit<Annotation, 'id' | 'docId' | 'createdAt' | 'updatedAt'>>,
): Promise<void> {
  await db.annotations.update(id, { ...patch, updatedAt: Date.now() });
}

/** 删除一条批注 */
export async function deleteAnnotation(id: string): Promise<void> {
  await db.annotations.delete(id);
}

/** 按 docId 删除整篇文档的全部批注(级联删除时调用) */
export async function deleteAnnotationsByDoc(docId: string): Promise<void> {
  await db.annotations.where('docId').equals(docId).delete();
}
