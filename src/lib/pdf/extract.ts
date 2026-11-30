/**
 * 全本逐页文本提取(模块 C 基础)。
 * 提取结果经 putPageTexts 落库(自动 needsImage 30 字标记),
 * 供"全本分析上下文"与"圈选问答的当前页上下文"两处复用。
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getPageTexts, putPageTexts, type PageTextInput } from '../../db/documentRepo';
import type { PageTextRecord } from '../../types/database';

/**
 * 提取单页纯文本(供全本提取与圈选问答兜底复用)。
 * 提取完毕后立即调用 page.cleanup() 释放单页解析缓存,防止百页级教材提取时内存持续上涨。
 */
export async function extractSinglePageText(
  pdf: PDFDocumentProxy,
  pageNumber: number,
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  try {
    const content = await page.getTextContent();
    let text = '';
    let prev: { startX: number; endX: number; y: number } | null = null;
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      const width = item.width ?? 0;
      if (prev) {
        const sameLine = Math.abs(y - prev.y) < 2;
        const gap = x - prev.endX;
        if (sameLine && gap > 1 && !text.endsWith(' ') && !item.str.startsWith(' ')) {
          text += ' ';
        }
      }
      text += item.str;
      if (item.hasEOL) {
        text += '\n';
        prev = null;
        continue;
      }
      prev = { startX: x, endX: x + width, y };
    }
    return text.trim();
  } finally {
    page.cleanup();
  }
}

/**
 * 提取全本每页纯文本并落库(支持 AbortSignal 中途立即终止)。
 */
export async function extractAllPageTexts(
  docId: string,
  pdf: PDFDocumentProxy,
  signal?: AbortSignal,
): Promise<PageTextRecord[]> {
  const pages: PageTextInput[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const text = await extractSinglePageText(pdf, pageNumber);
    pages.push({ page: pageNumber, text });
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await putPageTexts(docId, pages);
  return getPageTexts(docId);
}

export const MAX_CONTEXT_CHARS = 60000;

export function buildFullBookContext(
  records: PageTextRecord[],
  maxChars: number = MAX_CONTEXT_CHARS,
): string {
  const full = records.map((r) => `[Page ${r.page}]\n${r.text}`).join('\n\n');
  if (full.length <= maxChars) return full;
  const head = full.slice(0, Math.floor(maxChars * 0.6));
  const tail = full.slice(-Math.floor(maxChars * 0.4));
  return `${head}\n\n……[全书文本过长,中间部分已截断]……\n\n${tail}`;
}
