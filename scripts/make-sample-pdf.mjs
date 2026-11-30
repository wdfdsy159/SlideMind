/**
 * 生成最小合法的多页 PDF(供开发联调):
 *   - 2 页、含 Helvetica 标准字体文本(不嵌入字体,pdfjs 可直接解析);
 *   - 第 1 页文本较长,第 2 页故意只有几个单词 —— 阶段 3 提取时
 *     恰好可以验证 needsImage「30 字阈值」的纯图页判定;
 *   - xref 偏移量由脚本按 latin1 字节数精确计算,保证严格合法。
 *
 * 运行:npm run fixtures → 输出 public/fixtures/sample.pdf
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = join(root, 'public', 'fixtures', 'sample.pdf');
mkdirSync(dirname(outPath), { recursive: true });

/** PDF 字符串转义:( ) \ */
const esc = (s) => s.replace(/([\\()])/g, '\\$1');

/** 生成单页内容流:多行文本,自上而下排版 */
const pageStream = (lines) =>
  lines.map((text, i) => `BT /F1 18 Tf 72 ${740 - i * 30} Td (${esc(text)}) Tj ET`).join('\n');

const pageTexts = [
  [
    'SlideMind Sample PDF - Page 1',
    'This page intentionally contains a fairly long paragraph so that',
    'the extracted text length stays above the 30-character threshold,',
    'which means needsImage should be 0 for this page in Phase 3.',
  ],
  [
    // 故意只留 3 个字符:加上页标题后总长仍 < 30,阶段 3 提取时 needsImage 应为 1
    'P2.',
  ],
];

// 对象编号布局:1=Catalog 2=Pages 3..(2+N)=Page N+…=Content 流+最后=字体
const pageCount = pageTexts.length;
const catalogNum = 1;
const pagesNum = 2;
const firstPageNum = 3;
const pageNums = pageTexts.map((_, i) => firstPageNum + i);
const contentStart = firstPageNum + pageCount;
const fontNum = contentStart + pageCount;

const bodies = new Array(fontNum).fill(null);
bodies[catalogNum - 1] = `<< /Type /Catalog /Pages ${pagesNum} 0 R >>`;
bodies[pagesNum - 1] =
  `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>`;

pageTexts.forEach((lines, i) => {
  const stream = pageStream(lines);
  const streamLen = Buffer.byteLength(stream, 'latin1');
  const contentNum = contentStart + i;
  bodies[pageNums[i] - 1] =
    `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 612 792] ` +
    `/Resources << /Font << /F1 ${fontNum} 0 R >> >> /Contents ${contentNum} 0 R >>`;
  bodies[contentNum - 1] = `<< /Length ${streamLen} >>\nstream\n${stream}\nendstream`;
});
bodies[fontNum - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

// 序列化:逐对象记录偏移,生成精确 xref 表
let pdf = '%PDF-1.4\n';
const offsets = [];
bodies.forEach((body, i) => {
  offsets.push(Buffer.byteLength(pdf, 'latin1'));
  pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
});
const xrefStart = Buffer.byteLength(pdf, 'latin1');
pdf += `xref\n0 ${bodies.length + 1}\n`;
pdf += '0000000000 65535 f \n';
offsets.forEach((offset) => {
  pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
});
pdf += `trailer\n<< /Size ${bodies.length + 1} /Root ${catalogNum} 0 R >>\n`;
pdf += `startxref\n${xrefStart}\n%%EOF\n`;

writeFileSync(outPath, Buffer.from(pdf, 'latin1'));
console.log(`[fixtures] 已生成 ${outPath}(${Buffer.byteLength(pdf, 'latin1')} bytes, ${pageCount} 页)`);
