/**
 * 闪卡/测验生成器(模块:卡片生成)。
 *
 * 铁律(见闪卡步骤文档第 0 步):
 *  - 生成只走现有 API 客户端 streamChatCompletion,不另写请求层;
 *  - 卡片只存 AI 返回的 JSON 校验后的字段,不把原文大段塞进卡片;
 *  - 生成是一次性调用,出题数量有上限;不要做流式逐题落库;
 *  - 失败整批回滚:校验全部通过后才一次性落库,失败时不写半套进库。
 */
import { getAnalysis, getPageTexts } from '../../db/documentRepo';
import { addCards } from '../../db/cardRepo';
import { generateId } from '../id';
import { loadApiConfig } from '../api/config';
import { streamChatCompletion } from '../api/client';
import { buildFullBookContext, MAX_CONTEXT_CHARS } from '../pdf/extract';
import { CARD_SYSTEM_PROMPT } from './prompt';
import { extractCardSetJson, parseCardSet } from './cardSetParse';

/** 生成锁:同文档同时只跑一批生成(照 analysisManager 的 controllers 思路) */
const runningGenerations = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) fn();
}

export function subscribeCardGeneration(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isCardGenerationRunning(docId: string): boolean {
  return runningGenerations.has(docId);
}

/** 取消同文档正在跑的生成 */
export function stopCardGeneration(docId: string): void {
  runningGenerations.get(docId)?.abort();
}

/** 生成结果:批次 id / 套名 / 各类张数 / 跳过的非法卡数 */
export interface GenerateCardSetResult {
  setId: string;
  setName: string;
  flashcards: number;
  choices: number;
  judgements: number;
  skipped: number;
}

/* ==================== 题源 ==================== */

/**
 * 组装出题题源:优先取全本解读的 markdown(已结构化);
 * 没有解读时退回原文(buildFullBookContext,上限 60000 字,同全本解读)。
 * 没有解读、且文档是扫描版(无页文本)时直接报错,不硬生成。
 */
export async function buildCardSource(docId: string): Promise<{ source: string; fromAnalysis: boolean }> {
  const analysis = await getAnalysis(docId);
  if (analysis && analysis.markdown.trim().length > 0) {
    return { source: analysis.markdown, fromAnalysis: true };
  }
  const pageTexts = await getPageTexts(docId);
  const hasText = pageTexts.some((p) => p.text.trim().length > 0);
  if (!hasText) {
    throw new Error('这篇文档没有可出题的文本(可能是扫描版且未做全本解读),请先做一次全本解读');
  }
  return { source: buildFullBookContext(pageTexts, MAX_CONTEXT_CHARS), fromAnalysis: false };
}

/* ==================== 生成入口 ==================== */

/** 批次名,如"全本测验 12/4" */
export function buildSetName(d = new Date()): string {
  return `全本测验 ${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * 生成一套卡片:一次 AI 调用出 25 张以内,校验通过后一次性落库。
 * 同文档正在生成时直接拒绝,不并发两批;失败保留旧卡片,不清空。
 */
export async function generateCardSet(docId: string): Promise<GenerateCardSetResult> {
  // 同步加锁:在任何 await 之前占住,杜绝连点生成触发并发任务
  if (runningGenerations.has(docId)) {
    throw new Error('正在生成中,请稍候');
  }
  const config = loadApiConfig();
  if (!config.baseUrl || !config.apiKey || !config.model) {
    throw new Error('请先在「设置 → 模型与接口」中完成配置(Base URL / API Key / 模型名)');
  }
  const controller = new AbortController();
  runningGenerations.set(docId, controller);
  notifyListeners();
  try {
    const { source, fromAnalysis } = await buildCardSource(docId);
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const userContent = fromAnalysis
      ? `以下是文档的全本解读报告,请据此出题:\n\n${source}`
      : `以下是文档的全文(过长时已截断),请据此出题:\n\n${source}`;
    const raw = await streamChatCompletion({
      config,
      messages: [
        { role: 'system', content: CARD_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      signal: controller.signal,
    });
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const setId = generateId();
    const setName = buildSetName();
    const { cards, skipped } = parseCardSet(extractCardSetJson(raw), docId, setId, setName);
    if (cards.length === 0) {
      throw new Error(`AI 返回的题目全部非法,无法落库(跳过 ${skipped} 张)`);
    }
    await addCards(cards);
    return {
      setId,
      setName,
      flashcards: cards.filter((c) => c.kind === 'flashcard').length,
      choices: cards.filter((c) => c.kind === 'choice').length,
      judgements: cards.filter((c) => c.kind === 'judgement').length,
      skipped,
    };
  } finally {
    runningGenerations.delete(docId);
    notifyListeners();
  }
}
