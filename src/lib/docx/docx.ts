/**
 * Word (.docx) 解析、缩略图生成与导入管线:
 *  - 使用 mammoth 将 .docx 离线转换为干净 HTML(含内嵌图片 Base64 与表格)及纯文本;
 *  - 纯文本按自然段切分为逻辑页写入 pageTexts,使全本 AI 解读、多文档任务、打字提问
 *    与 PDF 完全共用同一套数据链路。
 */
import mammoth from 'mammoth';
import { addDocumentWithFile, putPageTexts, type PageTextInput } from '../../db/documentRepo';
export { isDocxFile } from './isDocx';

export interface ParsedDocx {
  plainText: string;
  pages: PageTextInput[];
}

/** 将纯文本按段落边界切分为逻辑页(约 1200 字/页,至少 1 页) */
function splitTextIntoPages(plainText: string, charsPerPage = 1200): PageTextInput[] {
  const cleaned = plainText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    return [{ page: 1, text: '' }];
  }
  const paragraphs = cleaned.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const pages: PageTextInput[] = [];
  let buf = '';

  for (const para of paragraphs) {
    if (buf.length > 0 && buf.length + para.length + 2 > charsPerPage) {
      pages.push({ page: pages.length + 1, text: buf.trim() });
      buf = para;
    } else {
      buf = buf ? `${buf}\n\n${para}` : para;
    }
  }
  if (buf.trim().length > 0 || pages.length === 0) {
    pages.push({ page: pages.length + 1, text: buf.trim() });
  }
  return pages;
}

/** 解析 .docx Blob 为逻辑分页纯文本（视觉渲染已由 docx-preview 接管，不再调用无用的 convertToHtml） */
export async function parseDocxBlob(blob: Blob): Promise<ParsedDocx> {
  const arrayBuffer = await blob.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new Error('DOCX 文件为空或已损坏');
  }
  const textRes = await mammoth.extractRawText({ arrayBuffer });
  const plainText = textRes.value || '';
  const pages = splitTextIntoPages(plainText);
  return { plainText, pages };
}

/** 生成纸张风格的 DOCX 书库封面缩略图(JPEG dataURL) */
function renderDocxThumbnail(fileName: string, plainText: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 纸张底色
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 顶部淡蓝装饰条
  ctx.fillStyle = '#2563eb';
  ctx.fillRect(0, 0, canvas.width, 8);

  // DOCX 徽章
  ctx.fillStyle = '#eff6ff';
  ctx.fillRect(28, 30, 68, 26);
  ctx.fillStyle = '#2563eb';
  ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
  ctx.fillText('DOCX', 42, 48);

  // 标题
  const title = fileName.replace(/\.docx$/i, '');
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
  const titleLines = wrapText(ctx, title, 304, 2);
  let y = 92;
  for (const line of titleLines) {
    ctx.fillText(line, 28, y);
    y += 28;
  }

  // 分隔线
  y += 6;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(28, y, 304, 1.5);
  y += 24;

  // 正文摘要预览
  ctx.fillStyle = '#475569';
  ctx.font = '13.5px system-ui, -apple-system, sans-serif';
  const snippet = plainText.replace(/\s+/g, ' ').trim().slice(0, 400);
  const bodyLines = wrapText(ctx, snippet || '（Word 文档）', 304, 13);
  for (const line of bodyLines) {
    ctx.fillText(line, 28, y);
    y += 22;
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current.length > 0) {
      lines.push(current);
      if (lines.length >= maxLines) {
        lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
        return lines;
      }
      current = ch;
    } else {
      current = test;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

/** 导入一份 .docx 文件到书库并预先写入分页文本 */
export async function importDocxBlob(name: string, blob: Blob, hash?: string): Promise<string> {
  const parsed = await parseDocxBlob(blob);
  const thumbnail = renderDocxThumbnail(name, parsed.plainText);
  const docId = await addDocumentWithFile({
    name,
    size: blob.size,
    pageCount: parsed.pages.length,
    blob,
    thumbnail,
    fileType: 'docx',
    ...(hash ? { hash } : {}),
  });
  await putPageTexts(docId, parsed.pages);
  return docId;
}
