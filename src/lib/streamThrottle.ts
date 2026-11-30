/**
 * 流式 AI 输出 UI 渲染节流器（默认 60ms）：
 * 防止高频 SSE 逐字触发全量 Markdown + KaTeX 重排阻塞移动端/平板主线程。
 */
export interface StreamPatch {
  content?: string;
  reasoning?: string;
  thinking?: boolean;
}

export function createStreamThrottler(
  onFlush: (patch: StreamPatch) => void,
  intervalMs = 60,
) {
  let pendingContent: string | null = null;
  let pendingReasoning: string | null = null;
  let pendingThinking: boolean | null = null;
  let timer: number | null = null;

  const flush = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    const patch: StreamPatch = {};
    let hasData = false;
    if (pendingThinking !== null) {
      patch.thinking = pendingThinking;
      hasData = true;
    }
    if (pendingContent !== null) {
      patch.content = pendingContent;
      hasData = true;
    }
    if (pendingReasoning !== null) {
      patch.reasoning = pendingReasoning;
      hasData = true;
    }
    pendingContent = null;
    pendingReasoning = null;
    pendingThinking = null;
    if (hasData) onFlush(patch);
  };

  const schedule = () => {
    if (timer !== null) return;
    timer = window.setTimeout(flush, intervalMs);
  };

  return {
    pushContent(fullContent: string) {
      pendingThinking = false;
      pendingContent = fullContent;
      schedule();
    },
    pushReasoning(fullReasoning: string) {
      pendingThinking = true;
      pendingReasoning = fullReasoning;
      schedule();
    },
    flush,
    cancel() {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      pendingContent = null;
      pendingReasoning = null;
      pendingThinking = null;
    },
  };
}
