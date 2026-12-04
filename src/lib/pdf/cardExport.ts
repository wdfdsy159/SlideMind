import type { StudyCard } from '../../types/database';

/** 卡片 JSON 备份文件结构(带 schema 版本与校验字段,照批注导出风格) */
export interface CardExportFile {
  schemaVersion: 1;
  exportedAt: number;
  docId: string;
  docName?: string;
  cards: StudyCard[];
}

/** 导出文件名用的日期戳(YYYYMMDD-HHmm) */
function fileDateStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'document';
}

/** 组装 JSON 备份对象 */
export function buildCardExport(
  docId: string,
  docName: string,
  cards: StudyCard[],
): CardExportFile {
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    docId,
    docName,
    cards: [...cards].sort((a, b) => a.createdAt - b.createdAt),
  };
}

/** 导出 JSON 备份(浏览器下载) */
export function exportCardsJson(docId: string, docName: string, cards: StudyCard[]): void {
  const file = buildCardExport(docId, docName, cards);
  downloadTextFile(
    `闪卡-${safeFileName(docName)}-${fileDateStamp()}.json`,
    JSON.stringify(file, null, 2),
    'application/json',
  );
}

/** 导出 Markdown(每套一个 .md:选择/判断列题干、选项、答案、解析;闪卡列正反面) */
export function exportCardsMarkdown(
  docId: string,
  docName: string,
  setName: string,
  cards: StudyCard[],
): void {
  const lines: string[] = [`# ${setName}`, '', `来源: ${docName}`, ''];
  const flashcards = cards.filter((c) => c.kind === 'flashcard');
  const choices = cards.filter((c) => c.kind === 'choice');
  const judgements = cards.filter((c) => c.kind === 'judgement');
  if (flashcards.length > 0) {
    lines.push('## 闪卡', '');
    flashcards.forEach((c, i) => {
      lines.push(`### ${i + 1}. ${c.front}`, '', c.back ?? '', '');
      if (c.explanation) lines.push(`解析:${c.explanation}`, '');
    });
  }
  if (choices.length > 0) {
    lines.push('## 选择题', '');
    choices.forEach((c, i) => {
      lines.push(`### ${i + 1}. ${c.front}`, '');
      (c.options ?? []).forEach((o, j) => {
        lines.push(`- ${'ABCD'[j]}. ${o}${j === c.answerIndex ? ' ✅' : ''}`);
      });
      lines.push('');
      if (c.explanation) lines.push(`解析:${c.explanation}`, '');
    });
  }
  if (judgements.length > 0) {
    lines.push('## 判断题', '');
    judgements.forEach((c, i) => {
      lines.push(`### ${i + 1}. ${c.front}`, '', `答案:${c.answerBool ? '正确' : '错误'}`, '');
      if (c.explanation) lines.push(`解析:${c.explanation}`, '');
    });
  }
  void docId;
  downloadTextFile(
    `闪卡-${safeFileName(setName)}-${fileDateStamp()}.md`,
    lines.join('\n'),
    'text/markdown',
  );
}

/** 导入校验结果 */
export interface CardImportResult {
  valid: StudyCard[];
  skipped: number;
  error?: string;
}

function isValidCardPayload(c: Partial<StudyCard>): boolean {
  if (c.kind === 'flashcard') {
    return typeof c.back === 'string' && c.back.trim().length > 0;
  }
  if (c.kind === 'choice') {
    return (
      Array.isArray(c.options) &&
      c.options.length === 4 &&
      c.options.every((o) => typeof o === 'string' && o.trim().length > 0) &&
      typeof c.answerIndex === 'number' &&
      Number.isInteger(c.answerIndex) &&
      c.answerIndex >= 0 &&
      c.answerIndex <= 3
    );
  }
  if (c.kind === 'judgement') {
    return typeof c.answerBool === 'boolean';
  }
  return false;
}

/**
 * 校验导入文件:只认本文档的卡片,校验 docId / kind / front 及各类型关键字段;
 * 非法卡跳过并计数。调用方再经 importCards 按 id 去重落库。
 */
export function parseCardImport(text: string, docId: string): CardImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { valid: [], skipped: 0, error: '不是合法的 JSON 文件' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { valid: [], skipped: 0, error: '文件结构不对,不是卡片备份' };
  }
  const file = parsed as { docId?: unknown; cards?: unknown };
  if (file.docId !== docId) {
    return { valid: [], skipped: 0, error: '这份备份不属于当前文档' };
  }
  if (!Array.isArray(file.cards)) {
    return { valid: [], skipped: 0, error: '文件里没有卡片列表' };
  }
  const valid: StudyCard[] = [];
  let skipped = 0;
  for (const item of file.cards) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      skipped += 1;
      continue;
    }
    const c = item as Partial<StudyCard>;
    if (
      typeof c.id !== 'string' ||
      typeof c.setId !== 'string' ||
      typeof c.setName !== 'string' ||
      (c.kind !== 'flashcard' && c.kind !== 'choice' && c.kind !== 'judgement') ||
      typeof c.front !== 'string' ||
      c.front.trim().length === 0 ||
      typeof c.createdAt !== 'number' ||
      !isValidCardPayload(c)
    ) {
      skipped += 1;
      continue;
    }
    valid.push({
      ...c,
      docId,
      knownCount: typeof c.knownCount === 'number' ? c.knownCount : 0,
      wrongCount: typeof c.wrongCount === 'number' ? c.wrongCount : 0,
    } as StudyCard);
  }
  return { valid, skipped };
}
