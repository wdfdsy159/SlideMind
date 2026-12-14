import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** 递归复制目录(避开 Node fs.cpSync 在中文路径上的 Windows EIO) */
function copyDirSafe(src: string, dest: string) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    if (statSync(srcPath).isDirectory()) {
      copyDirSafe(srcPath, destPath);
    } else {
      writeFileSync(destPath, readFileSync(srcPath));
    }
  }
}

/**
 * 构建/开发启动前校验 public/pdfjs/{cmaps,standard_fonts} 是否就绪;
 * 若缺失则自动从 node_modules/pdfjs-dist 拷贝,防止中文课件渲染空白或提取文本乱码。
 */
function ensurePdfjsAssetsPlugin(): Plugin {
  const syncAssets = () => {
    const root = process.cwd();
    const pdfjsRoot = join(root, 'node_modules', 'pdfjs-dist');
    if (!existsSync(pdfjsRoot)) return;
    for (const dir of ['cmaps', 'standard_fonts'] as const) {
      const src = join(pdfjsRoot, dir);
      const dest = join(root, 'public', 'pdfjs', dir);
      if (existsSync(src) && (!existsSync(dest) || readdirSync(dest).length === 0)) {
        copyDirSafe(src, dest);
      }
    }
  };
  return {
    name: 'ensure-pdfjs-assets',
    buildStart: syncAssets,
    configureServer: syncAssets,
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    ensurePdfjsAssetsPlugin(),
    // React 快速刷新
    react(),
    // Tailwind CSS v4 官方 Vite 插件(CSS-first,无需 tailwind.config.js)
    tailwindcss(),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          pdfjs: ['pdfjs-dist/legacy/build/pdf.mjs'],
          docx: ['mammoth', 'docx-preview'],
          pptx: ['pptx-preview', 'jszip'],
          markdown: ['react-markdown', 'remark-gfm', 'remark-math', 'rehype-katex', 'katex'],
        },
      },
    },
  },
});
