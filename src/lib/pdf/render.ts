/**
 * PDF 渲染工具:文档打开与页面绘制。
 * Worker 配置统一来自 './worker'(勿绕过,否则 Worker 会回退主线程或 CDN)。
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { pdfjsLib } from './worker';

/** 加密 PDF 的密码异常:wrongPassword 区分"需要密码"与"密码错误" */
export class PdfPasswordError extends Error {
  constructor(
    message: string,
    /** true = 用户已给过密码但错误;false = 文档加密且尚未提供密码 */
    readonly wrongPassword: boolean,
  ) {
    super(message);
    this.name = 'PdfPasswordError';
  }
}

/** 损坏/无效/不支持的 PDF 异常 */
export class PdfCorruptedError extends Error {
  constructor(message = 'PDF 文件已损坏或格式无效') {
    super(message);
    this.name = 'PdfCorruptedError';
  }
}

const CORRUPTED_PDF_ERROR_NAMES = new Set([
  'InvalidPDFException',
  'FormatError',
  'MissingPDFException',
  'UnexpectedResponseException',
]);

/** 将 pdfjs 底层异常归一为友好的中文提示(不吞掉真实底层原因) */
export function classifyPdfOpenError(e: unknown): string {
  if (e instanceof PdfCorruptedError) return e.message;
  if (e instanceof PdfPasswordError) return e.message;
  const name = e instanceof Error ? e.name : '';
  const msg = e instanceof Error ? e.message : String(e);
  if (name === 'PasswordException') {
    return '该 PDF 已加密，需要密码才能打开';
  }
  if (/unsupported encryption|encryption|security handler/i.test(msg)) {
    return `暂不支持该 PDF 的加密方式（${msg}）`;
  }
  if (
    CORRUPTED_PDF_ERROR_NAMES.has(name) ||
    /invalid pdf|corrupt|malformed|xref|bad|stream/i.test(msg)
  ) {
    return 'PDF 文件已损坏或格式无效';
  }
  return msg ? `无法解析 PDF（${msg}）` : 'PDF 文件已损坏或无法解析';
}

const PDFJS_ASSET_BASE = `${import.meta.env.BASE_URL}pdfjs/`;

/**
 * 从 Blob 打开 PDF 文档(支持加密 PDF 与本地中文 CMaps)。
 * 打开失败(含密码错误或损坏 PDF)时主动 destroy loadingTask,杜绝 Worker 侧资源残留。
 */
export async function openPdfFromBlob(blob: Blob, password?: string): Promise<PDFDocumentProxy> {
  const data = await blob.arrayBuffer();
  if (data.byteLength === 0) {
    throw new PdfCorruptedError('PDF 文件为空或已损坏');
  }
  const loadingTask = pdfjsLib.getDocument({
    data,
    cMapUrl: `${PDFJS_ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ASSET_BASE}standard_fonts/`,
    useSystemFonts: true,
    ...(password ? { password } : {}),
  });
  try {
    const doc = await loadingTask.promise;
    if (!doc.numPages || doc.numPages < 1) {
      await loadingTask.destroy().catch(() => undefined);
      throw new PdfCorruptedError('PDF 文件不包含有效页面');
    }
    return doc;
  } catch (e) {
    await loadingTask.destroy().catch(() => undefined);
    if (e instanceof PdfCorruptedError) throw e;
    if ((e as Error)?.name === 'PasswordException') {
      const code = (e as { code?: number }).code;
      throw new PdfPasswordError(
        code === 2 ? 'PDF 密码错误,请重新输入' : '该 PDF 已加密,需要密码才能打开',
        code === 2,
      );
    }
    throw new PdfCorruptedError(classifyPdfOpenError(e));
  }
}

/**
 * 渲染某页为 JPEG dataURL 缩略图。
 * 渲染完成后立即调用 page.cleanup() 并清零离屏画布宽高,控制平板内存峰值。
 */
export async function renderPageThumbnail(
  pdf: PDFDocumentProxy,
  pageNumber = 1,
  targetWidth = 240,
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const canvas = document.createElement('canvas');
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const logicalScale = targetWidth / baseViewport.width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: logicalScale * dpr });

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 画布上下文');

    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.75);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
  }
}
