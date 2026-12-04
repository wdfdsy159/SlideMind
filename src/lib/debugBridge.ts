/**
 * 【仅 DEV 构建生效】调试桥。
 * 把数据层 / 导入管线 / 流式请求挂到 window.__slidemind,
 * 用途:浏览器与安卓真机(WebView 远程控制台)联调,以及无文件选择器的
 * 自动化验证。生产构建(tree-shake + import.meta.env.DEV 短路)完全裁掉。
 */
import { db } from '../db/database';
import { importPdfBlob } from './pdf/importPdf';
import { importDocxBlob } from './docx/docx';
import { loadApiConfig } from './api/config';
import { streamChatCompletion } from './api/client';

const DEV_FIXTURES_SEEDED_KEY = 'slidemind.devFixturesSeeded.v2';

/** DEV 模式首次打开时自动往书库预置一份测试 PDF（含旋转页）与一份测试 Word，方便平板直接体验 */
async function seedDevFixturesOnce(): Promise<void> {
  try {
    if (localStorage.getItem(DEV_FIXTURES_SEEDED_KEY) === '1') return;
  } catch {
    return;
  }
  const existingNames = new Set((await db.documents.toArray()).map((d) => d.name));
  let allOk = true;

  if (!existingNames.has('批注测试样本（含旋转页）.pdf')) {
    try {
      const res = await fetch('/fixtures/annotation-demo.pdf');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await importPdfBlob('批注测试样本（含旋转页）.pdf', await res.blob());
    } catch (err) {
      allOk = false;
      console.error('[SlideMind] 预置测试 PDF 失败:', err);
    }
  }
  if (!existingNames.has('Word 测试文档.docx')) {
    try {
      const res = await fetch('/fixtures/sample.docx');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await importDocxBlob('Word 测试文档.docx', await res.blob());
    } catch (err) {
      allOk = false;
      console.error('[SlideMind] 预置测试 Word 失败:', err);
    }
  }
  if (allOk) {
    try {
      localStorage.setItem(DEV_FIXTURES_SEEDED_KEY, '1');
    } catch {
      /* ignore */
    }
  }
}

export function installDebugBridge(): void {
  if (!import.meta.env.DEV) return;

  void seedDevFixturesOnce();

  Object.assign(window, {
    __slidemind: {
      db,
      /** 从当前 dev server 拉 PDF 并走完整导入管线 */
      importPdfFromUrl: async (url: string, name = 'sample.pdf') => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`拉取失败 HTTP ${res.status}`);
        return importPdfBlob(name, await res.blob());
      },
      importPdfBlob,
      importDocxBlob,
      /** 用当前已保存配置发一次流式问答,返回完整回答(控制台同步打印增量) */
      streamChat: (prompt: string) =>
        streamChatCompletion({
          config: loadApiConfig(),
          messages: [{ role: 'user', content: prompt }],
          onDelta: (d) => console.log('[delta]', d),
        }),
      /** 验证级联删除彻底性:某文档在全部表中的残留计数 */
      countsFor: async (docId: string) => ({
        documents: (await db.documents.get(docId)) ? 1 : 0,
        blobs: (await db.blobs.get(docId)) ? 1 : 0,
        thumbnails: (await db.thumbnails.get(docId)) ? 1 : 0,
        snapshots: (await db.snapshots.get(docId)) ? 1 : 0,
        pageTexts: await db.pageTexts.where('docId').equals(docId).count(),
        analyses: (await db.analyses.get(docId)) ? 1 : 0,
        messages: await db.messages.where('docId').equals(docId).count(),
        annotations: await db.annotations.where('docId').equals(docId).count(),
      }),
    },
  });
  console.info('[SlideMind] 调试桥已挂载:window.__slidemind(importPdfFromUrl / importPdfBlob / importDocxBlob / streamChat / countsFor / db)');
}
