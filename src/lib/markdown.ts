/**
 * Markdown 预处理与思考过程解析工具:
 *  1. preprocessMathDelimiters:将大模型常见的 \( ... \) 转为 $ ... $、\[ ... \] 转为 $$ ... $$,
 *     同时严格跳过围栏代码块(``` / ~~~)与行内代码(`...`),避免误伤代码中的反斜杠;
 *  2. parseThinkingContent / stripThinkingContent:兼容正文中的 <think>...</think> 标签
 *     (含流式输出尚未闭合的 <think>...),将思考过程与正式回答分离。
 */

/**
 * 预处理 LaTeX 定界符:\(...\) → $...$,\[...\] → $$...$$。
 * 线性扫描,O(n) 复杂度,跳过围栏代码块与行内代码。
 */
export function preprocessMathDelimiters(markdown: string): string {
  if (!markdown || (!markdown.includes('\\(') && !markdown.includes('\\['))) {
    return markdown;
  }

  let out = '';
  let i = 0;
  const len = markdown.length;

  while (i < len) {
    // 1. 检测行首围栏代码块(``` 或 ~~~,允许最多 3 个前导空格或引用符号 >)
    if (i === 0 || markdown[i - 1] === '\n') {
      const fenceMatch = markdown.slice(i).match(/^(?:[ ]{0,3}(?:>[ ]?)*)(`{3,}|~{3,})/);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const firstLineEnd = markdown.indexOf('\n', i);
        if (firstLineEnd === -1) {
          out += markdown.slice(i);
          break;
        }
        let cursor = firstLineEnd + 1;
        let closeEnd = len;
        while (cursor < len) {
          const nextNl = markdown.indexOf('\n', cursor);
          const lineEnd = nextNl === -1 ? len : nextNl;
          const line = markdown.slice(cursor, lineEnd);
          const closeRe = new RegExp(`^(?:[ ]{0,3}(?:>[ ]?)*)${fenceChar}{${fenceLen},}[ \\t\\r]*$`);
          if (closeRe.test(line)) {
            closeEnd = nextNl === -1 ? len : nextNl + 1;
            break;
          }
          cursor = nextNl === -1 ? len : nextNl + 1;
        }
        out += markdown.slice(i, closeEnd);
        i = closeEnd;
        continue;
      }
    }

    // 2. 检测行内代码(`...` 或 ``...``)
    if (markdown[i] === '`') {
      let ticks = 0;
      while (i + ticks < len && markdown[i + ticks] === '`') ticks += 1;
      const closeIdx = findClosingBackticks(markdown, i + ticks, ticks);
      if (closeIdx !== -1) {
        out += markdown.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        continue;
      }
      out += markdown.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 3. 反斜杠处理:转义 \\、块级公式 \[...\]、行内公式 \(...\)
    if (markdown[i] === '\\' && i + 1 < len) {
      const next = markdown[i + 1];

      // 双反斜杠原样保留,防止 \\( 被误判为行内公式
      if (next === '\\') {
        out += '\\\\';
        i += 2;
        continue;
      }

      // 块级公式 \[ ... \] → $$ ... $$
      if (next === '[') {
        const closeIdx = findClosingMath(markdown, i + 2, ']');
        if (closeIdx !== -1) {
          const inner = markdown.slice(i + 2, closeIdx).trim();
          if (inner.length > 0) {
            if (out.length > 0 && !out.endsWith('\n')) out += '\n';
            out += `$$\n${inner}\n$$`;
            if (closeIdx + 2 < len && markdown[closeIdx + 2] !== '\n') out += '\n';
            i = closeIdx + 2;
            continue;
          }
        }
      }

      // 行内公式 \( ... \) → $ ... $
      if (next === '(') {
        const closeIdx = findClosingMath(markdown, i + 2, ')', true);
        if (closeIdx !== -1) {
          const inner = markdown.slice(i + 2, closeIdx).trim();
          if (inner.length > 0) {
            out += `$${inner}$`;
            i = closeIdx + 2;
            continue;
          }
        }
      }
    }

    out += markdown[i];
    i += 1;
  }

  return out;
}

/** 查找与起始数量严格一致的闭合反引号位置 */
function findClosingBackticks(str: string, start: number, count: number): number {
  let i = start;
  const len = str.length;
  while (i < len) {
    if (str[i] === '`') {
      let run = 0;
      while (i + run < len && str[i + run] === '`') run += 1;
      if (run === count) return i;
      i += run;
    } else {
      i += 1;
    }
  }
  return -1;
}

/** 查找未转义的 \] 或 \);行内公式不允许跨空行(\n\n)以防未闭合误吞 */
function findClosingMath(
  str: string,
  start: number,
  closeChar: ')' | ']',
  stopAtParagraphBreak = false,
): number {
  let i = start;
  const len = str.length;
  while (i < len) {
    if (stopAtParagraphBreak && str[i] === '\n' && str[i + 1] === '\n') {
      return -1;
    }
    if (str[i] === '\\' && i + 1 < len) {
      if (str[i + 1] === '\\') {
        i += 2;
        continue;
      }
      if (str[i + 1] === closeChar) {
        return i;
      }
      i += 2;
      continue;
    }
    i += 1;
  }
  return -1;
}

export interface ParsedThinking {
  /** 合并后的思考过程纯文本(空字符串表示无思考内容) */
  thinking: string;
  /** 去除 <think>...</think> 后的正式回答 Markdown */
  answer: string;
  /** 是否存在尚未闭合的 <think>(典型场景:流式推理正在思考阶段) */
  isThinkingUnclosed: boolean;
}

/**
 * 分离正文中的 <think>...</think> 思考过程(兼容流式未闭合标签)。
 * 若传入外部 reasoning(来自 delta.reasoning_content),则合并展示。
 */
export function parseThinkingContent(raw: string, externalReasoning = ''): ParsedThinking {
  const thinkParts: string[] = [];
  if (externalReasoning.trim()) {
    thinkParts.push(externalReasoning.trim());
  }

  if (!raw || !raw.includes('<think>')) {
    return {
      thinking: thinkParts.join('\n\n'),
      answer: raw,
      isThinkingUnclosed: false,
    };
  }

  let answer = '';
  let cursor = 0;
  let isThinkingUnclosed = false;

  while (cursor < raw.length) {
    const openIdx = raw.indexOf('<think>', cursor);
    if (openIdx === -1) {
      answer += raw.slice(cursor);
      break;
    }
    answer += raw.slice(cursor, openIdx);
    const contentStart = openIdx + '<think>'.length;
    const closeIdx = raw.indexOf('</think>', contentStart);
    if (closeIdx === -1) {
      const partial = raw.slice(contentStart).trim();
      if (partial) thinkParts.push(partial);
      isThinkingUnclosed = true;
      break;
    }
    const block = raw.slice(contentStart, closeIdx).trim();
    if (block) thinkParts.push(block);
    cursor = closeIdx + '</think>'.length;
  }

  return {
    thinking: thinkParts.join('\n\n'),
    answer: answer.replace(/^\s+/, ''),
    isThinkingUnclosed,
  };
}

/** 移除 <think>...</think> 仅保留正式回答(用于复制与历史对话上下文) */
export function stripThinkingContent(raw: string): string {
  return parseThinkingContent(raw).answer.trim();
}
