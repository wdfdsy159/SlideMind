/**
 * 开发用本地 OpenAI 兼容 Mock 服务器。
 *
 * 用途:不消耗真实 Token 联调阶段 2 的三个能力——
 *   1. baseUrl 归一化(监听 /v1/*,配 http://localhost:8787/v1 正好命中);
 *   2. GET /models 拉取模型列表;
 *   3. POST /chat/completions 的 SSE 流式解析。
 *
 * 行为设计:
 *   - 鉴权:仅接受 `Authorization: Bearer test-key`,否则 401(验证错误分类);
 *   - CORS:返回 `Access-Control-Allow-Origin: *`,模拟"服务端允许跨域"
 *     的正常场景(浏览器联调可通;被 CORS 拦截的反例场景无法本地模拟,
 *     需真机阶段 5 用 CapacitorHttp 验证);
 *   - 流式:按 30ms 间隔逐块推送 markdown 文本,最后发 [DONE]。
 *
 * 启动:npm run mock(端口 8787,Key 固定为 test-key)
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.MOCK_PORT ?? 8787);
const VALID_KEY = process.env.MOCK_KEY ?? 'test-key';

/** 统一 JSON 响应 + CORS 头 */
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

const MOCK_ANSWER =
  '这是一段 **Mock 流式回答**,用于验证 SSE 解析。\n\n' +
  '- 支持 Markdown 列表项\n' +
  '- 行内公式:$E = mc^2$\n\n' +
  '阶段 2 联调通过后,阶段 3/4 的分析与问答将复用同一封装。';

const server = createServer((req, res) => {
  // CORS 预检(浏览器跨域 POST + Authorization 会先发 OPTIONS)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // 鉴权:错误的 Key → 401(供"错误分类"联调)
  const auth = req.headers.authorization ?? '';
  if (auth !== `Bearer ${VALID_KEY}`) {
    sendJson(res, 401, { error: { message: 'Invalid API key provided (mock)' } });
    return;
  }

  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  // GET /v1/models — 模型列表
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    sendJson(res, 200, {
      object: 'list',
      data: [
        { id: 'mock-gpt-4o', object: 'model' },
        { id: 'mock-gpt-4o-mini', object: 'model' },
        { id: 'mock-vision-pro', object: 'model' },
      ],
    });
    return;
  }

  // POST /v1/chat/completions — 对话补全(支持 stream:true 的 SSE)
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(raw || '{}');
      } catch {
        /* 忽略非法 body,按非流式处理 */
      }
      // 请求摘要日志:便于联调时确认多模态消息结构是否正确
      const userMsg = parsed.messages?.find((m) => m.role === 'user');
      const parts = Array.isArray(userMsg?.content) ? userMsg.content : null;
      const imageParts = parts ? parts.filter((p) => p.type === 'image_url').length : 0;
      const textLen = typeof userMsg?.content === 'string'
        ? userMsg.content.length
        : (parts ?? []).filter((p) => p.type === 'text').reduce((sum, p) => sum + (p.text?.length ?? 0), 0);
      console.log(
        `[mock] chat: model=${parsed.model} stream=${Boolean(parsed.stream)} ` +
          `textChars=${textLen} imageParts=${imageParts}`,
      );
      const stream = Boolean(parsed.stream);

      if (!stream) {
        sendJson(res, 200, {
          id: 'mock-chat-1',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: MOCK_ANSWER }, finish_reason: 'stop' }],
        });
        return;
      }

      // SSE 流式:每 30ms 推 1~4 个字符,模拟真实打字机节奏
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      const chunks = MOCK_ANSWER.match(/[\s\S]{1,4}/g) ?? [];
      let i = 0;
      const timer = setInterval(() => {
        if (i >= chunks.length) {
          res.write('data: [DONE]\n\n');
          clearInterval(timer);
          res.end();
          return;
        }
        const payload = {
          id: 'mock-chat-1',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: chunks[i] }, finish_reason: null }],
        };
        i += 1;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }, 30);
    });
    return;
  }

  // 其余路径:404(供"Base URL 填错 → 404 分类"联调)
  sendJson(res, 404, { error: { message: `unknown path: ${url.pathname} (mock)` } });
});

server.listen(PORT, () => {
  console.log(`[mock] OpenAI 兼容服务器: http://localhost:${PORT}/v1  (Key: ${VALID_KEY})`);
});
