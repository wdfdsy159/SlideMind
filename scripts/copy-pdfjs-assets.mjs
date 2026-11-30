/**
 * 把 pdfjs-dist 的 CMap 与标准字体资源复制到 public/pdfjs/,
 * 供 getDocument 的 cMapUrl / standardFontDataUrl 本地加载:
 *  - 未内嵌 CMap 的中文教材/课件(CID 字体)与标准 14 字体外文论文,
 *    渲染与文本提取都依赖这些资源;
 *  - 走本地静态资源,离线可用,严禁 CDN。
 * 运行:npm run copy:pdfjs-assets(已随库提交产物,新装 pdfjs-dist 后需重跑)
 *
 * 实现说明:不用 fs.cpSync —— 其内部走 \\?\ 扩展路径,在含中文路径的 Windows 目录
 * 上会触发 Windows EIO;改用 readdir + readFileSync/writeFileSync 手动递归复制。
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsDist = join(root, 'node_modules', 'pdfjs-dist');
const outDir = join(root, 'public', 'pdfjs');

if (!existsSync(pdfjsDist)) {
  console.error('[copy] 未找到 node_modules/pdfjs-dist,请先 npm install');
  process.exit(1);
}

/** 递归复制目录(兼容中文路径;bcmap/字体均为二进制,统一按 Buffer 原样读写) */
function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    if (statSync(srcPath).isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      writeFileSync(destPath, readFileSync(srcPath));
    }
  }
}

copyDir(join(pdfjsDist, 'cmaps'), join(outDir, 'cmaps'));
copyDir(join(pdfjsDist, 'standard_fonts'), join(outDir, 'standard_fonts'));

const cmapCount = readdirSync(join(outDir, 'cmaps')).length;
const fontCount = readdirSync(join(outDir, 'standard_fonts')).length;
console.log(`[copy] 完成:cmaps ${cmapCount} 个文件,standard_fonts ${fontCount} 个文件 → public/pdfjs/`);
