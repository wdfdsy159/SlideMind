/**
 * 闪卡生成 JSON 解析与校验(纯函数,无任何导入,可 node 直跑单测)。
 * 生成器(cardGenerator.ts)引用本模块,逻辑同一份。
 */
import type { StudyCardDraft } from '../../db/cardRepo';

/** 每批默认数量:闪卡 10 + 选择 10 + 判断 5,共 25 张封顶 */
export const CARD_BATCH_LIMITS = { flashcards: 10, choices: 10, judgements: 5 } as const;

/* ==================== JSON 解析与校验(纯函数,可单测) ==================== */

/** AI 返回的原始 JSON 结构(未校验) */
export interface RawCardSetJson {
  flashcards?: unknown;
  choices?: unknown;
  judgements?: unknown;
}

/** 校验后的一批卡片草稿 + 跳过的非法卡数 */
export interface ParsedCardSet {
  cards: StudyCardDraft[];
  skipped: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function asSourcePage(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : undefined;
}

/**
 * 移除推理模型输出中的 <think>...</think> 思考过程(兼容大小写与未闭合标签)。
 * cardSetParse.ts 保持零运行时导入以便 node 直跑单测,因此内置轻量实现。
 */
function stripThinkBlocks(raw: string): string {
  return raw
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<think\b[^>]*>[\s\S]*$/gi, '')
    .trim();
}

/**
 * 去掉推理模型的 <think>...</think> 思考过程与 AI 常包的 Markdown 代码围栏(```json ... ```),
 * 若围栏外仍有少量客套文字则尝试提取最外层 JSON 对象后再 JSON.parse。
 * 解析失败时把清理后文本截前 200 字放进错误提示,不静默丢弃。
 */
export function extractCardSetJson(raw: string): RawCardSetJson {
  const withoutThink = stripThinkBlocks(raw);
  const fencedMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = (fencedMatch ? fencedMatch[1] : withoutThink).trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    // 兜底:若模型在 JSON 前后附带了说明文字,尝试截取最外层 { ... } 再解析
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        // 保持下方统一报错
      }
    }
  }

  if (!isRecord(parsed)) {
    const preview = (candidate || raw.trim()).slice(0, 200);
    throw new Error(`生成结果不是合法 JSON,无法出题(原文前 200 字):${preview}`);
  }
  return parsed;
}

/**
 * 校验一批卡片:非法卡整张跳过并计数,合法卡才落库。
 *  - flashcard 必须有 front/back;
 *  - choice 必须 4 个选项且 answerIndex 在 0-3 内;
 *  - judgement 必须有布尔答案。
 * 多给了截断到上限,少给了不补。
 */
export function parseCardSet(
  raw: RawCardSetJson,
  docId: string,
  setId: string,
  setName: string,
): ParsedCardSet {
  const cards: StudyCardDraft[] = [];
  let skipped = 0;

  const pushFlashcards = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list.slice(0, CARD_BATCH_LIMITS.flashcards)) {
      if (!isRecord(item)) {
        skipped += 1;
        continue;
      }
      const front = asNonEmptyString(item.front);
      const back = asNonEmptyString(item.back);
      if (!front || !back) {
        skipped += 1;
        continue;
      }
      cards.push({
        docId,
        setId,
        setName,
        kind: 'flashcard',
        front,
        back,
        sourcePage: asSourcePage(item.sourcePage),
      });
    }
  };

  const pushChoices = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list.slice(0, CARD_BATCH_LIMITS.choices)) {
      if (!isRecord(item)) {
        skipped += 1;
        continue;
      }
      const front = asNonEmptyString(item.q);
      const options = Array.isArray(item.options)
        ? item.options.map((o) => asNonEmptyString(o))
        : [];
      const answerIndex = typeof item.answerIndex === 'number' ? item.answerIndex : -1;
      if (
        !front ||
        options.length !== 4 ||
        options.some((o) => o === undefined) ||
        !Number.isInteger(answerIndex) ||
        answerIndex < 0 ||
        answerIndex > 3
      ) {
        skipped += 1;
        continue;
      }
      cards.push({
        docId,
        setId,
        setName,
        kind: 'choice',
        front,
        options: options as string[],
        answerIndex,
        explanation: asOptionalString(item.explanation),
        sourcePage: asSourcePage(item.sourcePage),
      });
    }
  };

  const pushJudgements = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list.slice(0, CARD_BATCH_LIMITS.judgements)) {
      if (!isRecord(item)) {
        skipped += 1;
        continue;
      }
      const front = asNonEmptyString(item.q);
      const answerBool = typeof item.answer === 'boolean' ? item.answer : undefined;
      if (!front || answerBool === undefined) {
        skipped += 1;
        continue;
      }
      cards.push({
        docId,
        setId,
        setName,
        kind: 'judgement',
        front,
        answerBool,
        explanation: asOptionalString(item.explanation),
        sourcePage: asSourcePage(item.sourcePage),
      });
    }
  };

  pushFlashcards(raw.flashcards);
  pushChoices(raw.choices);
  pushJudgements(raw.judgements);
  return { cards, skipped };
}
