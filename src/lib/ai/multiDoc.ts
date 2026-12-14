/**
 * 多文档 AI 任务(用户在文档库勾选多份 PDF,下指令让 AI 处理)。
 *
 * 上下文策略(控制 Token 体积):
 *  - 每份文档优先使用已缓存的「全本分析报告」(信息密度最高,体量小);
 *  - 无分析则用全书原始文本(逐份截断);
 *  - 加密文档没有密码时降级为占位说明,不中断整体任务;
 *  - 总量超上限时按顺序截断,并提示模型内容可能不完整。
 */
import { getDocument, getPdfBlob, getAnalysis, getPageTexts, putPageTexts } from '../../db/documentRepo';
import { openPdfFromBlob } from '../pdf/render';
import { extractAllPageTexts, buildFullBookContext } from '../pdf/extract';
import { isDocxFile, parseDocxBlob } from '../docx/docx';
import { isPptxFile } from '../pptx/isPptx';
import type { ChatMessage } from '../api/client';

/** 多文档任务的 system 提示词 */
export const MULTI_DOC_SYSTEM_PROMPT = `你是多文档学习助手。用户会提供一份或多份 PDF 文档的内容(分析报告或原文节选)以及一条指令。请:
- 用中文与 Markdown 输出;数学公式使用 $行内$ 或 $$独立$$ LaTeX;
- 忠实于所给材料,不编造;材料之间需要对比/汇总时用表格或分节呈现;
- 若某份文档内容不完整或缺失,在结论中如实说明。`;

export interface MultiDocContextItem {
  /** 文档名 */
  name: string;
  /** 送给模型的内容(分析报告或文本节选) */
  content: string;
  /** 内容来源:analysis = 缓存的分析报告;text = 原文节选;empty = 无法读取 */
  source: 'analysis' | 'text' | 'empty';
}

export interface MultiDocGatherOptions {
  /** 单文档上限:分析报告 8000 字 / 原文 12000 字 */
  perDocCap?: number;
  /** 全部文档总上限(超限按顺序截断) */
  totalCap?: number;
  /** 中断信号:在聚合/提取大 PDF 阶段点击停止可立即退出 */
  signal?: AbortSignal;
}

/**
 * 聚合所选文档的上下文:
 *  1. 已有全本分析 → 直接用 markdown(轻量高密度);
 *  2. 否则取 pageTexts;若连文本也没提取过 → 现场打开 PDF 提取(加密失败则占位)。
 */
export async function gatherMultiDocContext(
  docIds: string[],
  options: MultiDocGatherOptions = {},
): Promise<MultiDocContextItem[]> {
  const perDocCap = options.perDocCap ?? 12000;
  const { signal } = options;
  const items: MultiDocContextItem[] = [];

  for (const docId of docIds) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const doc = await getDocument(docId);
    if (!doc) continue;

    // 路径 1:缓存的分析报告
    const analysis = await getAnalysis(docId);
    if (analysis?.markdown) {
      items.push({
        name: doc.name,
        content: analysis.markdown.slice(0, Math.round(perDocCap * 0.7)),
        source: 'analysis',
      });
      continue;
    }

    // 路径 2:逐页文本(缺失或【部分提取】时现场整段重提;加密文档无密码则放弃该份)
    try {
      let texts = await getPageTexts(docId);
      if (texts.length < doc.pageCount) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const blobRec = await getPdfBlob(docId);
        if (!blobRec) throw new Error('missing blob');
        if (doc.fileType === 'docx' || isDocxFile({ name: doc.name })) {
          const parsed = await parseDocxBlob(blobRec.blob);
          await putPageTexts(docId, parsed.pages);
          texts = await getPageTexts(docId);
        } else if (doc.fileType === 'pptx' || isPptxFile({ name: doc.name })) {
          const { parsePptxBlob } = await import('../pptx/pptx');
          const parsed = await parsePptxBlob(blobRec.blob);
          await putPageTexts(docId, parsed.pages);
          texts = await getPageTexts(docId);
        } else {
          const pdf = await openPdfFromBlob(blobRec.blob, doc.password);
          try {
            texts = await extractAllPageTexts(docId, pdf, signal);
          } finally {
            await pdf.loadingTask.destroy().catch(() => undefined);
          }
        }
      }
      const hasText = texts.some((t) => t.text.trim().length > 0);
      const full = hasText ? buildFullBookContext(texts, perDocCap) : '';
      items.push({
        name: doc.name,
        content: full.trim().length > 0 ? full : '(该文档无可提取文本,疑似纯图/扫描件)',
        source: hasText ? 'text' : 'empty',
      });
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      items.push({
        name: doc.name,
        content: '(该文档已加密或无法读取,本次任务未包含其内容)',
        source: 'empty',
      });
    }
  }

  // 总量上限:超限按顺序截断
  const totalCap = options.totalCap ?? 60000;
  let used = 0;
  for (const item of items) {
    const remain = totalCap - used;
    if (remain <= 0) {
      item.content = '(因总内容过长被省略)';
      item.source = 'empty';
      continue;
    }
    if (item.content.length > remain) item.content = `${item.content.slice(0, remain)}\n…[内容过长已截断]`;
    used += item.content.length;
  }
  return items;
}

/** 组装多文档任务消息 */
export function buildMultiDocMessages(
  instruction: string,
  items: MultiDocContextItem[],
): ChatMessage[] {
  const list = items.map((it, i) => `${i + 1}. 《${it.name}》`).join('\n');
  const body = items
    .map((it) => `### 📄 ${it.name}\n\n${it.content}`)
    .join('\n\n---\n\n');

  return [
    { role: 'system', content: MULTI_DOC_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `我选择了 ${items.length} 份文档:\n${list}\n\n我的指令:${instruction}\n\n以下是各文档的内容:\n\n${body}`,
    },
  ];
}
