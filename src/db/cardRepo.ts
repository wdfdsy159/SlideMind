import { db } from './database';
import { generateId } from '../lib/id';
import type { StudyCard } from '../types/database';

/** 卡片草稿:仓储层补 id / 计数 / createdAt 后落库 */
export type StudyCardDraft = Omit<StudyCard, 'id' | 'knownCount' | 'wrongCount' | 'createdAt'>;

/** 一套题(同一 setId 的卡片集合,供列表按套展示) */
export interface CardSet {
  setId: string;
  setName: string;
  docId: string;
  cards: StudyCard[];
  createdAt: number;
}

/** 批量写入一批卡片:setId 同一批共用,计数归零,返回写入条数 */
export async function addCards(drafts: StudyCardDraft[]): Promise<number> {
  if (drafts.length === 0) return 0;
  const now = Date.now();
  const records: StudyCard[] = drafts.map((d) => ({
    ...d,
    id: generateId(),
    knownCount: 0,
    wrongCount: 0,
    createdAt: now,
  }));
  await db.cards.bulkAdd(records);
  return records.length;
}

/** 取整篇文档的全部卡片(按生成时间升序) */
export async function getCardsByDoc(docId: string): Promise<StudyCard[]> {
  return db.cards.where('docId').equals(docId).sortBy('createdAt');
}

/** 取整篇文档的卡片条数(供工具栏角标) */
export async function countCardsByDoc(docId: string): Promise<number> {
  return db.cards.where('docId').equals(docId).count();
}

/** 按 setId 分组,供列表按套展示(内存分组,不另建表) */
export async function getCardSets(docId: string): Promise<CardSet[]> {
  const cards = await getCardsByDoc(docId);
  const map = new Map<string, StudyCard[]>();
  for (const c of cards) {
    const list = map.get(c.setId);
    if (list) list.push(c);
    else map.set(c.setId, [c]);
  }
  return [...map.entries()]
    .map(([setId, list]) => ({
      setId,
      setName: list[0]?.setName ?? '未命名',
      docId,
      cards: list,
      createdAt: list[0]?.createdAt ?? 0,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** 取某一套的全部卡片 */
export async function getCardsBySet(docId: string, setId: string): Promise<StudyCard[]> {
  return db.cards
    .where('[docId+setId]')
    .equals([docId, setId])
    .sortBy('createdAt');
}

/**
 * 批量导入卡片:按 id 去重,已存在的 id 跳过,返回实际新增条数。
 * 调用方需先经 parseCardImport 校验。
 */
export async function importCards(records: StudyCard[]): Promise<number> {
  if (records.length === 0) return 0;
  const ids = records.map((r) => r.id);
  const existing = await db.cards.where('id').anyOf(ids).primaryKeys();
  const existingSet = new Set(existing as string[]);
  const fresh = records.filter((r) => !existingSet.has(r.id));
  if (fresh.length === 0) return 0;
  await db.cards.bulkPut(fresh);
  return fresh.length;
}

/** 更新一张卡片(记得/忘了计数、最后复习时间),不碰 id / docId / createdAt */
export async function updateCard(
  id: string,
  patch: Partial<Pick<StudyCard, 'knownCount' | 'wrongCount' | 'lastReviewedAt'>>,
): Promise<void> {
  await db.cards.update(id, patch);
}

/** 删除一张卡片 */
export async function deleteCard(id: string): Promise<void> {
  await db.cards.delete(id);
}

/** 删除整套卡片 */
export async function deleteCardsBySet(docId: string, setId: string): Promise<void> {
  await db.cards.where('[docId+setId]').equals([docId, setId]).delete();
}

/** 按 docId 删除整篇文档的全部卡片(级联删除时调用) */
export async function deleteCardsByDoc(docId: string): Promise<void> {
  await db.cards.where('docId').equals(docId).delete();
}
