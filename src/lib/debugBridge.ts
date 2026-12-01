/**
 * 【仅 DEV 构建生效】调试桥。
 * 把数据层 / 导入管线 / 流式请求挂到 window.__slidemind,
 * 用途:浏览器与安卓真机(WebView 远程控制台)联调,以及无文件选择器的
 * 自动化验证。生产构建(tree-shake + import.meta.env.DEV 短路)完全裁掉。
 */
import { db } from '../db/database';
import { importPdfBlob } from './pdf/importPdf';
import { loadApiConfig } from './api/config';
import { streamChatCompletion } from './api/client';

export function installDebugBridge(): void {
  if (!import.meta.env.DEV) return;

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
      }),
    },
  });
  console.info('[SlideMind] 调试桥已挂载:window.__slidemind(importPdfFromUrl / importPdfBlob / streamChat / countsFor / db)');
}
