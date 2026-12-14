const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** 判断文件是否为 PowerPoint (.pptx) 演示文稿（零依赖纯函数，避免在首屏入口静态引入 jszip/pptx-preview） */
export function isPptxFile(file: { name: string; type?: string }): boolean {
  return file.type === PPTX_MIME || file.name.toLowerCase().endsWith('.pptx');
}
