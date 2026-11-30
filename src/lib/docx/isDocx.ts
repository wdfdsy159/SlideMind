const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 判断文件是否为 Word (.docx) 文档（零依赖纯函数，避免在首屏入口静态引入 mammoth） */
export function isDocxFile(file: { name: string; type?: string }): boolean {
  return file.type === DOCX_MIME || file.name.toLowerCase().endsWith('.docx');
}
