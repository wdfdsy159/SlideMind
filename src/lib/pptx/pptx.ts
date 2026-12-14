/**
 * PowerPoint (.pptx) 解析、逐页文本提取、缩略图生成与导入管线:
 *  - 使用 JSZip 离线解压 OOXML，按 ppt/presentation.xml 真实顺序遍历每张幻灯片;
 *  - 提取每页正文与演讲者备注写入 pageTexts，与 PDF / DOCX 共用全本 AI 解读、闪卡与多文档任务链路;
 *  - 视觉渲染由 PptxViewer (pptx-preview) 接管。
 */
import JSZip from 'jszip';
import { addDocumentWithFile, putPageTexts, type PageTextInput } from '../../db/documentRepo';
export { isPptxFile } from './isPptx';

export interface ParsedPptx {
  slideCount: number;
  plainText: string;
  pages: PageTextInput[];
  /** 每页提取的简短标题（用于大纲或缩略图展示） */
  slideTitles: string[];
}

/** 解码常见 XML 实体 */
function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)));
}

/** 从幻灯片或备注 XML 中提取纯文本（按 <a:p> 段落换行） */
function extractTextFromSlideXml(xml: string): string {
  const paragraphs: string[] = [];
  const pMatches = xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g);
  for (const pm of pMatches) {
    const pBody = pm[1];
    const parts: string[] = [];
    // 提取 <a:t> 文本与 <a:br/> 软换行
    const tokenMatches = pBody.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g);
    for (const tm of tokenMatches) {
      if (tm[1] !== undefined) {
        parts.push(decodeXmlEntities(tm[1]));
      } else {
        parts.push('\n');
      }
    }
    const line = parts.join('').replace(/[ \t]+/g, ' ').trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs.join('\n').trim();
}

/** 解析 ZIP 相对路径（如 ../notesSlides/notesSlide1.xml → ppt/notesSlides/notesSlide1.xml） */
function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const stack = baseDir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') stack.pop();
    else stack.push(seg);
  }
  return stack.join('/');
}

/** 读取 presentation.xml + rels 获取幻灯片真实顺序，失败时按文件名数字兜底 */
async function resolveOrderedSlidePaths(zip: JSZip): Promise<string[]> {
  try {
    const presXml = await zip.file('ppt/presentation.xml')?.async('string');
    const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
    if (presXml && relsXml) {
      const idToTarget = new Map<string, string>();
      for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
        const tag = m[0];
        const id = /\bId="([^"]+)"/.exec(tag)?.[1];
        const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
        if (id && target) {
          idToTarget.set(id, resolveZipPath('ppt', target));
        }
      }
      const ordered: string[] = [];
      for (const m of presXml.matchAll(/<p:sldId\b[^>]*>/g)) {
        const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
        const path = rid ? idToTarget.get(rid) : undefined;
        if (path && zip.file(path)) ordered.push(path);
      }
      if (ordered.length > 0) return ordered;
    }
  } catch {
    /* 降级到按文件名数字排序 */
  }

  return Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number.parseInt(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? '0', 10);
      const nb = Number.parseInt(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? '0', 10);
      return na - nb;
    });
}

/** 读取某张幻灯片关联的演讲者备注文本（若无则返回空串） */
async function extractSlideNotes(zip: JSZip, slidePath: string): Promise<string> {
  const fileName = slidePath.split('/').pop();
  if (!fileName) return '';
  const relsPath = `ppt/slides/_rels/${fileName}.rels`;
  const relsXml = await zip.file(relsPath)?.async('string');
  if (!relsXml) return '';

  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1] ?? '';
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    if (target && type.toLowerCase().includes('notesslide')) {
      const notesPath = resolveZipPath('ppt/slides', target);
      const notesXml = await zip.file(notesPath)?.async('string');
      if (notesXml) {
        return extractTextFromSlideXml(notesXml);
      }
    }
  }
  return '';
}

/** 解析 .pptx Blob 为逐页文本与标题 */
export async function parsePptxBlob(blob: Blob): Promise<ParsedPptx> {
  const arrayBuffer = await blob.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new Error('PPTX 文件为空或已损坏');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(arrayBuffer);
  } catch {
    throw new Error('PPTX 文件格式无效或已损坏（仅支持 .pptx，不支持旧版 .ppt）');
  }

  const slidePaths = await resolveOrderedSlidePaths(zip);
  if (slidePaths.length === 0) {
    throw new Error('未在 PPTX 中找到幻灯片内容');
  }

  const pages: PageTextInput[] = [];
  const slideTitles: string[] = [];

  for (let i = 0; i < slidePaths.length; i += 1) {
    const slidePath = slidePaths[i];
    const xml = (await zip.file(slidePath)?.async('string')) ?? '';
    const bodyText = extractTextFromSlideXml(xml);
    const notesText = await extractSlideNotes(zip, slidePath);
    const combined = notesText ? `${bodyText}\n\n[演讲者备注]\n${notesText}`.trim() : bodyText;

    const firstLine = bodyText.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
    slideTitles.push(firstLine.slice(0, 48) || `第 ${i + 1} 页`);
    pages.push({ page: i + 1, text: combined });
  }

  const plainText = pages
    .map((p) => p.text)
    .filter(Boolean)
    .join('\n\n');

  return {
    slideCount: slidePaths.length,
    plainText,
    pages,
    slideTitles,
  };
}

/** 生成演示文稿风格的 PPTX 书库封面缩略图(JPEG dataURL) */
function renderPptxThumbnail(fileName: string, plainText: string, slideCount: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 纸张底色
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 顶部橙红装饰条（PowerPoint 辨识色）
  ctx.fillStyle = '#ea580c';
  ctx.fillRect(0, 0, canvas.width, 8);

  // PPTX 徽章
  ctx.fillStyle = '#fff7ed';
  ctx.fillRect(28, 30, 68, 26);
  ctx.fillStyle = '#ea580c';
  ctx.font = 'bold 13px system-ui, -apple-system, sans-serif';
  ctx.fillText('PPTX', 44, 48);

  // 幻灯片页数角标
  ctx.fillStyle = '#94a3b8';
  ctx.font = '12px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${slideCount} 页幻灯片`, 108, 48);

  // 标题
  const title = fileName.replace(/\.pptx$/i, '');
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
  ctx.fillStyle = '#fed7aa';
  ctx.fillRect(28, y, 304, 1.5);
  y += 24;

  // 正文摘要预览
  ctx.fillStyle = '#475569';
  ctx.font = '13.5px system-ui, -apple-system, sans-serif';
  const snippet = plainText.replace(/\s+/g, ' ').trim().slice(0, 400);
  const bodyLines = wrapText(ctx, snippet || '（PowerPoint 演示文稿）', 304, 13);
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

/** 导入一份 .pptx 文件到书库并预先写入逐页文本 */
export async function importPptxBlob(name: string, blob: Blob, hash?: string): Promise<string> {
  const parsed = await parsePptxBlob(blob);
  const thumbnail = renderPptxThumbnail(name, parsed.plainText, parsed.slideCount);
  const docId = await addDocumentWithFile({
    name,
    size: blob.size,
    pageCount: parsed.slideCount,
    blob,
    thumbnail,
    fileType: 'pptx',
    ...(hash ? { hash } : {}),
  });
  await putPageTexts(docId, parsed.pages);
  return docId;
}
