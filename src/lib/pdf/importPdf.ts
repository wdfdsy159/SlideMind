/**
 * PDF 导入管线(模块 B 入口):
 * 解析页数 → 渲染首页缩略图 → documents/blobs/thumbnails 三表事务落库。
 */
import { addDocumentWithFile } from '../../db/documentRepo';
import { classifyPdfOpenError, openPdfFromBlob, PdfCorruptedError, renderPageThumbnail } from './render';

/**
 * 导入一份 PDF 文件。
 * @param name     展示用文件名(通常取 File.name)
 * @param blob     PDF 二进制
 * @param password 加密 PDF 的打开密码(可选;加密文档未带密码时抛 PdfPasswordError)
 * @returns 新文档 id
 */
export async function importPdfBlob(
  name: string,
  blob: Blob,
  password?: string,
  savePassword = false,
  hash?: string,
): Promise<string> {
  const pdf = await openPdfFromBlob(blob, password);
  try {
    const pageCount = pdf.numPages;
    // 封面:第 1 页低分辨率 JPEG(缩略图用途,与阅读器高分渲染无关)
    let thumbnail: string;
    try {
      thumbnail = await renderPageThumbnail(pdf, 1, 240);
    } catch (e) {
      throw new PdfCorruptedError(`首页缩略图渲染失败：${classifyPdfOpenError(e)}`);
    }
    return await addDocumentWithFile({
      name,
      size: blob.size,
      pageCount,
      blob,
      thumbnail,
      ...(password && savePassword ? { password } : {}),
      ...(hash ? { hash } : {}),
    });
  } finally {
    // 无论成败都释放 pdfjs 文档资源(Worker 侧内存)。
    // 注意:pdfjs v5+ 的 destroy() 在 loadingTask 上,不在 PDFDocumentProxy 上
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}
