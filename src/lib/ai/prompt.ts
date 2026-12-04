/**
 * 全本分析的消息组装与提示词(模块 C)。
 * 与具体模型解耦:统一 OpenAI Chat 格式,多模态用 content 数组。
 */
import type { ChatContentPart, ChatMessage } from '../api/client';
import { loadCustomAnalysisPrompt } from '../api/config';
import { stripThinkingContent } from '../markdown';

/** 历史圈选消息精简结构(用于多轮上下文拼接,严禁携带历史 Base64 图片) */
export interface SelectionHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  page?: number;
  imageThumb?: string;
}

/** 圈选多轮历史保留上限(最近 N 条消息,防长对话上下文超限) */
const MAX_SELECTION_HISTORY_MESSAGES = 16;

/** 扫描页截图上限:避免长书 + 大量扫描页时请求数据量爆炸 */
export const MAX_SCANNED_PAGE_IMAGES = 8;

export interface ScannedPageImage {
  page: number;
  dataUrl: string;
}

/** 全本分析 system 提示词:固定三段结构,便于右侧栏阅读 */
export const ANALYSIS_SYSTEM_PROMPT = `你是一名专业的 PDF 全本分析助手,服务于学习场景。请基于用户提供的全书内容,用中文输出结构化的 Markdown 分析报告,必须包含以下三个部分(使用指定的二级标题):

## 📖 核心摘要
用 5~8 条要点概括全书核心内容与结论。

## 🗂 章节大纲
按书中结构列出各章节主题与要点(可推断章节边界时用分级列表或表格呈现)。

## 🎯 重难点提炼
提炼概念、公式、论证逻辑中的重难点,并给出理解/记忆建议。

写作要求:忠实原文、不编造内容;数学公式使用 $行内$ 或 $$独立$$ 的 LaTeX 语法;适合对比的内容优先用 Markdown 表格;如涉及结构图、流程图、波形/时序图或几何示意,可输出标准 \`\`\`svg 代码块(必须包含 viewBox、白底与清晰标注),前端会自动渲染为可视化图形。`;

/** 闪卡/测验生成 system 提示词:只输出 JSON,不输出多余文字 */
export const CARD_SYSTEM_PROMPT = `你是一名专业的出题助手,服务于考试复习场景。请基于用户提供的文档内容,生成闪卡、单项选择题和判断题,只输出一个 JSON 对象,不要输出任何解释、前缀、后缀或 Markdown 代码围栏。

输出格式(严格遵守):
{
  "flashcards": [{ "front": "问题", "back": "答案", "sourcePage": 3 }],
  "choices": [{ "q": "题干", "options": ["A", "B", "C", "D"], "answerIndex": 1, "explanation": "解析" }],
  "judgements": [{ "q": "题干", "answer": true, "explanation": "解析" }]
}

出题要求:
- 数量:闪卡 10 张、选择题 10 道、判断题 5 道;不要多出,不要少出;
- 忠实原文,不编造内容;不知道出处页码时 sourcePage 留空,不要硬编页码;
- 闪卡正面是问题、背面是简短答案;选择题 4 个选项,只有一个正确答案,选项之间不要有明显长短或表述倾向;
- 判断题只考明确可判对错的陈述,不要考有争议或表述模糊的内容;
- 题目覆盖文档的不同章节/知识点,不要集中在同一段;
- 全部用中文出题,解析一句话点明依据即可。`;

/** 圈选问答 system 提示词:围绕截图区域精准作答 */
export const SELECTION_SYSTEM_PROMPT = `你是 PDF 学习助手。用户会提供一页 PDF 的截图(其中框选/圈选了一个区域)或直接针对当前页提问。请针对用户的具体问题作答:
- 用中文与 Markdown;数学公式使用 $行内$ 或 $$独立$$ 的 LaTeX 语法;
- 优先依据截图区域与页面文本作答,不要编造不存在的内容;
- 当遇到画图题、几何题、电路图、受力分析图、波形/时序图、函数图像或结构示意图时,请主动输出标准 \`\`\`svg 代码块(包含清晰 viewBox、白底、完整坐标/文字标注),应用会自动将其渲染为直观的可视化图形;
- 回答简洁、直击要点,必要时分点说明或使用表格。`;

/**
 * 组装圈选问答消息:历史多轮纯文本上下文 + 当前裁剪图 + 用户问题 + 当前页文本上下文。
 *
 * 防 Token 爆炸策略:
 *  - 历史消息(history)中绝不附带任何 Base64 图片,仅保留纯文本;
 *  - 若历史用户消息原本带过截图(imageThumb),在文字前添加 `[用户此前发送过一张截图]` 占位;
 *  - 仅当前最新这一条提问附带 `image_url` 高清裁剪图。
 *
 * @param page          选区所在页码
 * @param pageText      该页提取文本(可能为空:扫描页)
 * @param imageDataUrl  高清裁剪图(送视觉模型)
 * @param question      当前最新提问
 * @param history       此前历史问答记录(可选;仅提取纯文本,不上传历史图片)
 */
export function buildSelectionMessages(
  page: number,
  pageText: string,
  imageDataUrl: string | null,
  question: string,
  history: SelectionHistoryMessage[] = [],
): ChatMessage[] {
  const contextNote =
    pageText.trim().length > 0
      ? `当前 PDF 第 ${page} 页文本内容:\n${pageText}`
      : imageDataUrl
        ? `当前 PDF 第 ${page} 页无可提取文本(疑似扫描/纯图页),请主要依据截图作答。`
        : `当前 PDF 第 ${page} 页无可提取文本(疑似扫描/纯图页)。`;

  const historyMessages: ChatMessage[] = [];
  const recentHistory = history.slice(-MAX_SELECTION_HISTORY_MESSAGES);
  for (const msg of recentHistory) {
    if (msg.role === 'user') {
      const prefix = msg.imageThumb
        ? msg.page !== undefined
          ? `[用户此前发送过一张截图（第 ${msg.page} 页）]\n`
          : '[用户此前发送过一张截图]\n'
        : '';
      historyMessages.push({
        role: 'user',
        content: `${prefix}${msg.content}`,
      });
    } else {
      const cleaned = stripThinkingContent(msg.content);
      // 跳过纯中断/错误提示,避免污染多轮上下文
      if (
        !cleaned ||
        cleaned === '已停止本次回答。' ||
        cleaned.startsWith('回答中断：')
      ) {
        continue;
      }
      historyMessages.push({
        role: 'assistant',
        content: cleaned,
      });
    }
  }

  const userContent: string | ChatContentPart[] = imageDataUrl
    ? [
        {
          type: 'text',
          text: `${contextNote}\n\n用户在截图中框选了一个区域,针对该区域的问题是:${question}`,
        },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ]
    : `${contextNote}\n\n用户当前正在阅读第 ${page} 页，直接打字提问：${question}`;

  return [
    { role: 'system', content: SELECTION_SYSTEM_PROMPT },
    ...historyMessages,
    {
      role: 'user',
      content: userContent,
    },
  ];
}

/** 获取当前生效的全本解读系统提示词(优先使用用户在设置中自定义的内容) */
export function getActiveAnalysisSystemPrompt(): string {
  return loadCustomAnalysisPrompt() ?? ANALYSIS_SYSTEM_PROMPT;
}

/**
 * 组装全本分析消息:
 * @param context  buildFullBookContext 产出的全书文本
 * @param images   needsImage(扫描/纯图)页的降采样截图
 */
export function buildAnalysisMessages(
  context: string,
  images: ScannedPageImage[],
): ChatMessage[] {
  const scannedNote =
    images.length > 0
      ? `\n\n注意:第 ${images.map((i) => i.page).join('、')} 页文本极少,判定为扫描/纯图页,消息末尾附有这些页面的截图,请结合截图内容进行分析。`
      : '';

  const parts: ChatContentPart[] = [
    {
      type: 'text',
      text: `以下是一份 PDF 全书的逐页文本([Page N] 标注页码)。${scannedNote}\n\n${context}\n\n请开始输出全本分析报告。`,
    },
  ];
  // 截图按页序追加:文字标签 + 图片成对出现,模型可对应页码
  for (const img of images) {
    parts.push({ type: 'text', text: `第 ${img.page} 页(扫描/纯图页)截图:` });
    parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
  }

  return [
    { role: 'system', content: getActiveAnalysisSystemPrompt() },
    { role: 'user', content: parts },
  ];
}
