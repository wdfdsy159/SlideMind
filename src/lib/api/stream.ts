/**
 * SSE(Server-Sent Events)流式解析器。
 *
 * 关键逻辑(务必理解后再改动):
 *  - fetch 的 response.body 是逐块到达的字节流,一次 read() 的 chunk
 *    可能包含半行、多行甚至跨事件粘包,所以必须用 buffer 缓存并按 '\n' 切行;
 *  - TextDecoder 必须开 { stream: true },否则多字节中文(3 字节)被
 *    从中间截断时会解码成乱码;
 *  - 流正常结束(streamDone)后还要做两件收尾:
 *    1. decoder.decode() 无参冲刷,取出多字节序列的最后残留;
 *    2. 处理 buffer 中最后一行【不带换行符】的 data 事件(部分网关不发结尾换行)。
 */

/** 消费一条 SSE `data:` 负载(已去掉前缀) */
export type SseDataHandler = (payload: string) => void;

/**
 * 逐行消费 SSE 流。
 * @param body fetch 返回的可读字节流
 * @param onData 每解析到一条 data 负载回调一次
 * @returns 是否遇到了 [DONE] 结束标记
 */
export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onData: SseDataHandler,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let done = false;

  // 在部分安卓 WebView 中,fetch 建立流后 signal.abort() 可能延迟中断 reader.read(),
  // 主动监听 abort 并 cancel() reader 以立刻释放底层连接。
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  /** 从缓冲中切出所有完整行并派发;返回是否遇到 [DONE] */
  const dispatchCompleteLines = (): boolean => {
    let hitDone = false;
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
      buffer = buffer.slice(newlineIndex + 1);
      // 只处理 data 行(event:/comment:/心跳行直接跳过)
      if (!line.startsWith('data:')) continue;
      const payload = line.slice('data:'.length).trim();
      if (!payload) continue;
      if (payload === '[DONE]') {
        hitDone = true;
        break;
      }
      onData(payload);
    }
    return hitDone;
  };

  try {
    // 循环读字节块 → 解码追加到缓冲 → 切行派发
    for (;;) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { done: streamDone, value } = await reader.read();
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (streamDone) break;
      // { stream: true }:保留不完整的多字节序列,等下一块拼齐再解码
      buffer += decoder.decode(value, { stream: true });
      if (dispatchCompleteLines()) {
        done = true;
        return true;
      }
    }

    // 收尾 1:冲刷 decoder 内残留的多字节序列
    buffer += decoder.decode();
    // 收尾 2:处理最后一行没有换行符的 data 事件(部分网关不发结尾 \n)。
    // dispatchCompleteLines 只按 '\n' 切行,无换行的尾行永远进不了循环 ——
    // 先补一个换行符让它能被切出(空 buffer 不补,避免误派发空 data)
    if (buffer.trim().length > 0) buffer += '\n';
    done = dispatchCompleteLines();
    return done;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // 正常结束/异常中断(如上层解析到流内 error 抛出)都释放连接
    await reader.cancel().catch(() => undefined);
  }
}
