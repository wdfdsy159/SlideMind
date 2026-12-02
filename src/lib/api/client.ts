/**
 * OpenAI 兼容 API 客户端。
 *
 * 三大能力(全部面向"用户自带 API"场景):
 *  1. streamChatCompletion — 对话补全,SSE 流式增量回调(阶段 3/4 的分析、问答共用);
 *  2. fetchModelList       — 拉取 /models 模型列表(设置弹窗下拉);
 *  3. testConnectivity     — 连通性测试,成功/失败都给明确中文结论。
 *
 * CORS 说明:浏览器/WebView 里直接 fetch 第三方 API 可能被 CORS 拦截,
 * 打包为安卓 App 后开启 CapacitorHttp(阶段 5)由原生层请求,彻底规避;
 * 降级策略详见 docs/ARCHITECTURE.md §5.3。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { StreamUsageStats } from '../../types/database';
import {
  buildChatCompletionsUrl,
  buildModelsUrl,
  type ApiConfig,
} from './config';
import { resolveThinkingParams } from './thinking';
import { consumeSseStream } from './stream';

/** 估算中英文混合文本的 token 数量(服务端未返回 usage 时的回退统计) */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  const other = text.length - cjk;
  return Math.max(1, Math.round(cjk * 0.75 + other * 0.3));
}

/** 估算输入消息列表的 prompt tokens(图片按 ~256 tokens 估算) */
function estimateMessagesPromptTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      total += estimateTokenCount(m.content) + 4;
    } else {
      for (const part of m.content) {
        if (part.type === 'text') total += estimateTokenCount(part.text);
        else total += 256;
      }
      total += 4;
    }
  }
  return total;
}

/** 格式化输出速度与 token 用量 */
export function formatStreamStats(stats: StreamUsageStats | null | undefined): string {
  if (!stats) return '';
  const parts: string[] = [];
  if (stats.tokensPerSec !== undefined && stats.tokensPerSec > 0) {
    parts.push(`${stats.tokensPerSec.toFixed(1)} tok/s`);
  }
  const total = stats.totalTokens ?? stats.completionTokens;
  if (total !== undefined && total > 0) {
    if (stats.exact && stats.promptTokens !== undefined && stats.completionTokens !== undefined) {
      parts.push(`${total.toLocaleString()} tok (入${stats.promptTokens}/出${stats.completionTokens})`);
    } else {
      const prefix = stats.exact ? '' : '约 ';
      parts.push(`${prefix}${total.toLocaleString()} tok`);
    }
  }
  return parts.join(' · ');
}

/** 是否运行在原生 App 环境(安卓/iOS);浏览器/开发服务器为 false */
const isNative = () => Capacitor.isNativePlatform();

/** 解析 CapacitorHttp 返回的 data(原生层可能给字符串或已解析对象) */
function parseNativeJson<T>(data: unknown): T | null {
  if (typeof data === 'string') {
    try {
      return JSON.parse(data) as T;
    } catch {
      return null;
    }
  }
  return (data as T) ?? null;
}

/** 把 CapacitorHttp 的非 2xx 响应转成 ApiError(优先取 OpenAI 风格 error.message) */
function nativeStatusError(status: number, body: unknown): ApiError {
  const parsed = parseNativeJson<{ error?: { message?: string } }>(body);
  return new ApiError(
    `HTTP ${status}${parsed?.error?.message ? ` — ${parsed.error.message}` : ''}`,
    status,
    'http',
  );
}

/** 让不支持 AbortSignal 的原生 CapacitorHttp 请求也能立即响应「停止生成」 */
function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** 原生通道 GET JSON(显式 CapacitorHttp,绕过 WebView CORS;严禁改回全局劫持) */
async function nativeGetJson(url: string, apiKey?: string, signal?: AbortSignal): Promise<unknown> {
  const req = CapacitorHttp.get({
    url,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    connectTimeout: 15000,
    readTimeout: 30000,
  }).catch((e: unknown) => {
    throw new ApiError((e as Error)?.message ?? String(e), undefined, 'network');
  });
  const res = await raceWithAbort(req, signal);
  if (res.status < 200 || res.status >= 300) throw nativeStatusError(res.status, res.data);
  return parseNativeJson(res.data);
}

/** 原生通道 POST JSON(非流式;超时放宽以容纳慢网关,并支持 AbortSignal 即时中断) */
async function nativePostJson(
  url: string,
  apiKey: string,
  payload: unknown,
  readTimeoutMs = 180000,
  signal?: AbortSignal,
): Promise<unknown> {
  const req = CapacitorHttp.post({
    url,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    data: payload,
    connectTimeout: 15000,
    readTimeout: readTimeoutMs,
  }).catch((e: unknown) => {
    throw new ApiError((e as Error)?.message ?? String(e), undefined, 'network');
  });
  const res = await raceWithAbort(req, signal);
  if (res.status < 200 || res.status >= 300) throw nativeStatusError(res.status, res.data);
  return parseNativeJson(res.data);
}

/** 结构化 API 错误:携带 HTTP 状态与失败阶段,便于上层分类展示 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** network = 请求根本没到达服务端;http = 服务端返回错误;parse = 响应无法解析;timeout = 请求超时 */
    readonly phase: 'network' | 'http' | 'parse' | 'timeout' = 'http',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * 组合调用方 AbortSignal 与超时定时器(兼容旧版 Android WebView,不依赖 AbortSignal.any)。
 * clearTimeoutOnly() 可在首包响应到达后清除连接超时,避免误杀长耗时流式响应。
 */
function createTimeoutSignal(callerSignal?: AbortSignal, timeoutMs?: number) {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  if (timeoutMs && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const cleanup = () => {
    clearTimer();
    callerSignal?.removeEventListener('abort', onCallerAbort);
  };

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    clearTimer,
    cleanup,
  };
}

/**
 * 把 fetch 抛出的异常归一为 ApiError 并抛出(never 返回,便于 TS 收窄赋值):
 *  - AbortError 原样向上传递(调用方依赖 name === 'AbortError' 识别手动中断);
 *  - 其余网络异常包装为 phase='network' 的 ApiError。
 */
function rethrowAsApiError(e: unknown): never {
  if (e instanceof Error && e.name === 'AbortError') throw e;
  if (e instanceof ApiError) throw e;
  throw new ApiError((e as Error)?.message ?? String(e), undefined, 'network');
}

/** 把非 2xx 响应转成带详情的 ApiError(优先取 OpenAI 风格 error.message) */
async function toApiError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => '');
  let detail = text;
  try {
    const json = JSON.parse(text) as { error?: { message?: string } };
    detail = json?.error?.message ?? text;
  } catch {
    /* 保留原始文本 */
  }
  detail = detail?.slice(0, 300) ?? '';
  return new ApiError(
    `HTTP ${res.status} ${res.statusText}${detail ? ` — ${detail}` : ''}`,
    res.status,
    'http',
  );
}

const VISION_UNSUPPORTED_RE =
  /image|vision|multimodal|image_url|visual|content\s+must\s+be\s+a\s+string|invalid.*content.*type|不支持.*图|图片|多模态/i;

/** 判断错误是否为纯文本模型不支持识图导致的 HTTP 400 */
export function isVisionUnsupportedError(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 400) return false;
  return VISION_UNSUPPORTED_RE.test(e.message);
}

/** 将任何异常翻译为面向用户的中文提示(设置面板与聊天界面共用) */
export function classifyApiError(e: unknown, options?: { hasImage?: boolean }): string {
  if (e instanceof Error && e.name === 'AbortError') return '已手动停止本次请求';
  const status = e instanceof ApiError ? e.status : undefined;
  const phase = e instanceof ApiError ? e.phase : undefined;
  const raw = e instanceof Error ? e.message : String(e);

  if (status === 401 || status === 403) {
    return `鉴权失败(HTTP ${status}):API Key 无效、过期或无该模型权限,请检查 Key。${raw}`;
  }
  if (status === 404) {
    return `接口不存在(HTTP 404):常见原因是 Base URL 缺少 /v1、或路径拼写错误。${raw}`;
  }
  if (status === 400) {
    if (options?.hasImage && VISION_UNSUPPORTED_RE.test(raw)) {
      return '当前所选模型可能不支持识图，请在 API 设置中切换多模态模型（如 gpt-4o / qwen-vl-max / claude-3.5-sonnet）。';
    }
    return `请求被拒绝(HTTP 400):通常是模型名不存在或参数不被支持,请检查模型名。${raw}`;
  }
  if (status === 429) {
    return `触发限流(HTTP 429):请求过于频繁或配额不足,请稍后重试。${raw}`;
  }
  if (status !== undefined && status >= 500) {
    return `服务端错误(HTTP ${status}):服务方异常,请稍后重试。${raw}`;
  }
  if (phase === 'timeout') {
    return `请求超时:${raw || '服务器长时间未响应,请检查网络或更换模型接口后重试。'}`;
  }
  if (phase === 'network') {
    return `网络请求失败:「${raw}」。常见原因:断网、Base URL 域名错误、或浏览器 CORS 拦截(打包为安卓 App 后由 CapacitorHttp 原生请求解决)。`;
  }
  return raw || '未知错误';
}

/* ==================== 多模态消息类型(阶段 4 圈选问答复用) ==================== */

/** 消息 content 元素:纯文本,或(多模态)图片 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  // url 可为 dataURL(Base64)或 http(s) 图片地址
  | { type: 'image_url'; image_url: { url: string } };

/** OpenAI 格式对话消息:content 支持字符串或多模态数组 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export interface StreamChatOptions {
  config: ApiConfig;
  messages: ChatMessage[];
  /** 增量回调:delta 为本次新增片段;fullSoFar 为已拼接全文(打字机渲染用) */
  onDelta?: (delta: string, fullSoFar: string) => void;
  /** 推理模型思考过程回调(deepseek-reasoner/QwQ 等的 delta.reasoning_content) */
  onReasoningDelta?: (delta: string, fullReasoningSoFar: string) => void;
  /** 实时输出速度与 token 用量回调 */
  onStats?: (stats: StreamUsageStats) => void;
  /** 中断信号(「停止生成」按钮 / 组件卸载时 abort) */
  signal?: AbortSignal;
  temperature?: number;
  /** 临时覆盖配置中的模型名 */
  model?: string;
}

/**
 * 流式对话补全。返回完整回答文本。
 * 兼容两类服务端行为:
 *  - 标准 SSE 流(text/event-stream):逐块解析 delta.content;
 *  - 网关忽略 stream 参数直接回完整 JSON:一次性解析后模拟单次增量。
 */
export async function streamChatCompletion(options: StreamChatOptions): Promise<string> {
  const { config, messages, onDelta, onReasoningDelta, onStats, signal, temperature, model } = options;

  // 配置校验:提前给出可操作的中文提示,而不是让 fetch 抛难懂的异常
  if (!config.baseUrl) throw new ApiError('尚未配置 Base URL,请先在「API 设置」中完成配置', undefined, 'parse');
  if (!config.apiKey) throw new ApiError('尚未填写 API Key,请先在「API 设置」中完成配置', undefined, 'parse');
  if (!(model ?? config.model)) throw new ApiError('尚未填写模型名,请先在「API 设置」中完成配置', undefined, 'parse');

  const promptEst = estimateMessagesPromptTokens(messages);
  const startedAt = Date.now();
  let firstTokenAt: number | null = null;
  let lastStatsEmitAt = 0;
  let serverUsage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null = null;

  const emitStats = (reasoningText: string, contentText: string, force = false) => {
    if (!onStats) return;
    const now = Date.now();
    if (!force && now - lastStatsEmitAt < 180) return;
    lastStatsEmitAt = now;
    const elapsedMs = Math.max(100, now - (firstTokenAt ?? startedAt));
    const exactComp =
      typeof serverUsage?.completion_tokens === 'number' ? serverUsage.completion_tokens : undefined;
    const exactPrompt =
      typeof serverUsage?.prompt_tokens === 'number' ? serverUsage.prompt_tokens : undefined;
    const exactTotal =
      typeof serverUsage?.total_tokens === 'number' ? serverUsage.total_tokens : undefined;
    const estComp = estimateTokenCount(reasoningText + contentText);
    const completionTokens = exactComp ?? estComp;
    const promptTokens = exactPrompt ?? promptEst;
    const totalTokens = exactTotal ?? promptTokens + completionTokens;
    const tokensPerSec = Math.round((completionTokens / (elapsedMs / 1000)) * 10) / 10;
    onStats({
      promptTokens,
      completionTokens,
      totalTokens,
      exact: exactTotal !== undefined || exactComp !== undefined,
      tokensPerSec,
      elapsedMs,
    });
  };

  const url = buildChatCompletionsUrl(config.baseUrl);
  const thinking = resolveThinkingParams(config, model);
  const basePayload: Record<string, unknown> = {
    model: model ?? config.model,
    messages,
    stream: true,
    ...(temperature !== undefined ? { temperature } : {}),
  };
  const payloadWithThinking: Record<string, unknown> = thinking.hasExtraParams
    ? { ...thinking.params, ...basePayload }
    : basePayload;

  const sendFetch = async (payload: Record<string, unknown>, reqSignal: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: reqSignal,
    });

  // 首包连接超时 60s(拿到响应头后立即清除,不限制后续流式输出总时长)
  let req = createTimeoutSignal(signal, 60000);
  let res: Response;
  try {
    res = await sendFetch(payloadWithThinking, req.signal);
    req.clearTimer();
  } catch (e) {
    const timedOut = req.isTimedOut();
    req.cleanup();
    if (timedOut) {
      throw new ApiError('连接接口超时(60s 内未收到响应),请检查网络或网关状态', undefined, 'timeout');
    }
    // 手动中断原样上抛
    if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
      throw new DOMException('Aborted', 'AbortError');
    }
    // 原生环境 fetch 失败(典型:网关不允许跨域)→ 降级为 CapacitorHttp
    // 非流式拿全量 + 打字机模拟增量(SSE 保不住时的兜底;Web 环境不降级)
    if (isNative()) {
      return nativeStreamFallback(options);
    }
    rethrowAsApiError(e);
  }

  // 若附带了思考/自定义透传参数且服务端报 400（非纯文本模型不支持识图），自动去掉思考参数重试一次
  if (!res.ok && res.status === 400 && thinking.hasExtraParams) {
    const firstErr = await toApiError(res);
    if (isVisionUnsupportedError(firstErr)) {
      req.cleanup();
      throw firstErr;
    }
    req.cleanup();
    req = createTimeoutSignal(signal, 60000);
    try {
      res = await sendFetch(basePayload, req.signal);
      req.clearTimer();
    } catch (e) {
      const timedOut = req.isTimedOut();
      req.cleanup();
      if (timedOut) {
        throw new ApiError('连接接口超时(60s 内未收到响应),请检查网络或网关状态', undefined, 'timeout');
      }
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
        throw new DOMException('Aborted', 'AbortError');
      }
      rethrowAsApiError(e);
    }
  }

  try {
    if (!res.ok) throw await toApiError(res);
    if (!res.body) throw new ApiError('响应没有可读内容(body 为空)', res.status, 'parse');

    // 情况 A:网关不支持流式,直接返回完整 JSON → 解析后模拟增量
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream')) {
      const json = (await res.json().catch(() => null)) as {
        error?: { message?: string };
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }>;
      } | null;
      // 部分网关 200 + JSON body 内嵌 error
      if (json?.error?.message) {
        throw new ApiError(json.error.message, res.status, 'parse');
      }
      if (json?.usage) serverUsage = json.usage;
      const msgObj = json?.choices?.[0]?.message;
      const reasoning =
        typeof msgObj?.reasoning_content === 'string'
          ? msgObj.reasoning_content
          : typeof msgObj?.reasoning === 'string'
            ? msgObj.reasoning
            : '';
      if (reasoning) onReasoningDelta?.(reasoning, reasoning);
      const content = msgObj?.content;
      if (typeof content !== 'string') {
        throw new ApiError('非流式响应中找不到 choices[0].message.content', res.status, 'parse');
      }
      if (!content.trim()) {
        throw new ApiError('上游返回了空内容', res.status, 'parse');
      }
      onDelta?.(content, content);
      emitStats(reasoning, content, true);
      return mergeReasoningAndContent(reasoning, content);
    }

    // 情况 B:标准 SSE 流
    let full = '';
    let fullReasoning = '';
    await consumeSseStream(
      res.body,
      (payload) => {
        try {
          const json = JSON.parse(payload) as {
            error?: { message?: string };
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
            choices?: Array<{
              delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
              // 部分中转站在最后一个 chunk 用 message 而不是 delta
              message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
            }>;
          };
          // 流内错误:很多中转网关在 HTTP 200 的 SSE 里下发 data:{"error":{...}} 并关流,
          // 不检测会把空字符串当"成功"落库 —— 必须抛出让上层按失败处理
          if (json?.error?.message) {
            throw new ApiError(`上游错误:${json.error.message}`, undefined, 'parse');
          }
          if (json?.usage) {
            serverUsage = json.usage;
          }
          // 推理模型的思考过程(reasoning_content / reasoning):独立累积并回调展示可折叠区域
          const deltaObj = json?.choices?.[0]?.delta;
          const reasoning =
            typeof deltaObj?.reasoning_content === 'string'
              ? deltaObj.reasoning_content
              : typeof deltaObj?.reasoning === 'string'
                ? deltaObj.reasoning
                : '';
          if (reasoning) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            fullReasoning += reasoning;
            onReasoningDelta?.(reasoning, fullReasoning);
            emitStats(fullReasoning, full);
          }
          const delta = deltaObj?.content;
          if (typeof delta === 'string' && delta) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            full += delta;
            onDelta?.(delta, full);
            emitStats(fullReasoning, full);
            return;
          }
          // 兜底:个别网关把整段放在 message.content(避免重复拼接,仅当 full 为空)
          const msgObj = json?.choices?.[0]?.message;
          const wholeReasoning =
            typeof msgObj?.reasoning_content === 'string'
              ? msgObj.reasoning_content
              : typeof msgObj?.reasoning === 'string'
                ? msgObj.reasoning
                : '';
          if (wholeReasoning && !fullReasoning) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            fullReasoning = wholeReasoning;
            onReasoningDelta?.(wholeReasoning, fullReasoning);
            emitStats(fullReasoning, full);
          }
          const whole = msgObj?.content;
          if (typeof whole === 'string' && whole && !full) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            full = whole;
            onDelta?.(whole, full);
            emitStats(fullReasoning, full);
          }
        } catch (e) {
          // 上层抛出的 ApiError(流内 error 事件)原样向上传递
          if (e instanceof ApiError) throw e;
          // 非 JSON 的 data 行(注释/心跳)直接忽略,不打断流
        }
      },
      req.signal,
    );

    // 空结果防御:SSE 正常结束但没有任何正文(上游限流/静默失败等),
    // 绝不能把空字符串当"已完成"落库,否则重开文档既不重跑也无内容
    if (!full.trim()) {
      throw new ApiError(
        '上游未返回任何内容(SSE 正常结束但正文为空,可能是网关限流或静默失败)',
        undefined,
        'parse',
      );
    }
    emitStats(fullReasoning, full, true);
    return mergeReasoningAndContent(fullReasoning, full);
  } finally {
    req.cleanup();
  }
}

/** 将外部 reasoning_content 与正文合并为统一的 <think>...</think> 持久化格式 */
function mergeReasoningAndContent(reasoning: string, content: string): string {
  const trimmedReasoning = reasoning.trim();
  if (!trimmedReasoning || content.includes('<think>')) {
    return content;
  }
  return `<think>\n${trimmedReasoning}\n</think>\n\n${content}`;
}

/**
 * 原生端流式降级:CapacitorHttp 非流式拿全量,前端按小块延迟模拟打字机增量。
 * 仅在原生环境且流式 fetch 网络失败(典型 CORS)时调用 —— 真流式保不住时的兜底。
 */
async function nativeStreamFallback(options: StreamChatOptions): Promise<string> {
  const { config, messages, onDelta, onReasoningDelta, onStats, signal, temperature, model } = options;
  const startedAt = Date.now();
  const promptEst = estimateMessagesPromptTokens(messages);
  const thinking = resolveThinkingParams(config, model);
  const basePayload: Record<string, unknown> = {
    model: model ?? config.model,
    messages,
    stream: false,
    ...(temperature !== undefined ? { temperature } : {}),
  };
  const payloadWithThinking: Record<string, unknown> = thinking.hasExtraParams
    ? { ...thinking.params, ...basePayload }
    : basePayload;

  type NativeChatResponse = {
    error?: { message?: string };
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }>;
  } | null;

  let json: NativeChatResponse;
  try {
    json = (await nativePostJson(
      buildChatCompletionsUrl(config.baseUrl),
      config.apiKey,
      payloadWithThinking,
      // 深度推理模型非流式可能耗时较长
      300000,
      signal,
    )) as NativeChatResponse;
  } catch (e) {
    if (
      thinking.hasExtraParams &&
      e instanceof ApiError &&
      e.status === 400 &&
      !isVisionUnsupportedError(e)
    ) {
      json = (await nativePostJson(
        buildChatCompletionsUrl(config.baseUrl),
        config.apiKey,
        basePayload,
        300000,
        signal,
      )) as NativeChatResponse;
    } else {
      throw e;
    }
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (json?.error?.message) throw new ApiError(json.error.message, undefined, 'parse');
  const msgObj = json?.choices?.[0]?.message;
  const reasoning =
    typeof msgObj?.reasoning_content === 'string'
      ? msgObj.reasoning_content
      : typeof msgObj?.reasoning === 'string'
        ? msgObj.reasoning
        : '';
  if (reasoning) onReasoningDelta?.(reasoning, reasoning);
  const content = msgObj?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError('降级响应中无有效正文', undefined, 'parse');
  }
  const elapsedMs = Math.max(100, Date.now() - startedAt);
  const exactComp =
    typeof json?.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : undefined;
  const exactPrompt =
    typeof json?.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : undefined;
  const exactTotal =
    typeof json?.usage?.total_tokens === 'number' ? json.usage.total_tokens : undefined;
  const completionTokens = exactComp ?? estimateTokenCount(reasoning + content);
  const promptTokens = exactPrompt ?? promptEst;
  const totalTokens = exactTotal ?? promptTokens + completionTokens;
  onStats?.({
    promptTokens,
    completionTokens,
    totalTokens,
    exact: exactTotal !== undefined || exactComp !== undefined,
    tokensPerSec: Math.round((completionTokens / (elapsedMs / 1000)) * 10) / 10,
    elapsedMs,
  });
  // 原生 CORS 降级拿到全量后不再人为限速 4字/20ms:按大块快速吐出,避免人为拉低输出速度
  let full = '';
  const chunkSize = Math.max(32, Math.ceil(content.length / 24));
  for (let i = 0; i < content.length; i += chunkSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = content.slice(i, i + chunkSize);
    full += chunk;
    onDelta?.(chunk, full);
    if (i + chunkSize < content.length) {
      await new Promise((r) => setTimeout(r, 16));
    }
  }
  return mergeReasoningAndContent(reasoning, full);
}

/* ==================== 模型列表 ==================== */

/**
 * 拉取模型列表(GET /models)。
 * 兼容 OpenAI 格式 { data: [{ id }] } 与部分服务直接返回数组两种结构。
 * 双通道:原生 App 走显式 CapacitorHttp(无 CORS 顾虑),浏览器走 fetch。
 */
export async function fetchModelList(
  config: Pick<ApiConfig, 'baseUrl' | 'apiKey'>,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!config.baseUrl) {
    throw new ApiError('请先填写 Base URL', undefined, 'parse');
  }
  let data: unknown;
  if (isNative()) {
    data = await nativeGetJson(buildModelsUrl(config.baseUrl), config.apiKey, signal);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  } else {
    const req = createTimeoutSignal(signal, 20000);
    let res: Response;
    try {
      res = await fetch(buildModelsUrl(config.baseUrl), {
        headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
        signal: req.signal,
      });
    } catch (e) {
      const timedOut = req.isTimedOut();
      req.cleanup();
      if (timedOut) throw new ApiError('获取模型列表超时(20s)', undefined, 'timeout');
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      rethrowAsApiError(e);
    }
    try {
      if (!res.ok) throw await toApiError(res);
      data = await res.json().catch(() => null);
    } finally {
      req.cleanup();
    }
  }

  const list = Array.isArray(data) ? data : (data as { data?: Array<{ id?: string; name?: string }> })?.data;
  if (!Array.isArray(list)) {
    throw new ApiError('无法解析模型列表:响应不是 OpenAI /models 格式', undefined, 'parse');
  }
  const ids = list
    .map((m) => String(m?.id ?? m?.name ?? '').trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  return ids;
}

/* ==================== 连通性测试 ==================== */

export interface ConnectivityResult {
  ok: boolean;
  /** 直接可展示的中文结论(含具体原因) */
  message: string;
  latencyMs?: number;
  /** 成功时顺带带回模型列表,供设置弹窗填充下拉 */
  models?: string[];
}

/**
 * 连通性测试:
 *  1. 优先 GET /models(轻量、免费);
 *  2. 若 /models 返回 404/405/501(部分中转站未实现该端点),
 *     降级发一次最小对话请求(max_tokens=1)验证对话链路;
 *  3. 失败时通过 classifyApiError 给出具体中文原因。
 */
export async function testConnectivity(
  config: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'>,
  signal?: AbortSignal,
): Promise<ConnectivityResult> {
  const started = performance.now();
  try {
    const models = await fetchModelList(config, signal);
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - started),
      message: `连接成功 · /models 返回 ${models.length} 个模型`,
      models,
    };
  } catch (e) {
    if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
    const status = e instanceof ApiError ? e.status : undefined;
    const modelsUnavailable = status === 404 || status === 405 || status === 501;
    if (!modelsUnavailable) {
      return { ok: false, message: classifyApiError(e) };
    }
    // 降级:用最小对话请求验证(消耗约 1 个 token)
    try {
      await chatProbe(config, signal);
      return {
        ok: true,
        latencyMs: Math.round(performance.now() - started),
        message: '连接成功(/models 端点不可用,但对话接口验证通过)',
      };
    } catch (e2) {
      if (signal?.aborted || (e2 instanceof Error && e2.name === 'AbortError')) throw e2;
      return { ok: false, message: classifyApiError(e2) };
    }
  }
}

/** 最小对话探针:非流式、极短输入,仅验证链路可达。
 *  不带 max_tokens/max_completion_tokens:推理模型(o 系列等)已废弃 max_tokens,
 *  传了会直接 400;省略后由服务端默认上限控制,以 'ping' 输入实际消耗极小。
 *  双通道:原生 App 走显式 CapacitorHttp,浏览器走 fetch。 */
async function chatProbe(
  config: Pick<ApiConfig, 'baseUrl' | 'apiKey' | 'model'>,
  signal?: AbortSignal,
): Promise<void> {
  const payload = {
    model: config.model || 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'ping' }],
    stream: false,
  };
  if (isNative()) {
    const body = await nativePostJson(
      buildChatCompletionsUrl(config.baseUrl),
      config.apiKey,
      payload,
      30000,
      signal,
    );
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!body) throw new ApiError('对话接口返回的不是 JSON', undefined, 'parse');
    return;
  }
  const req = createTimeoutSignal(signal, 30000);
  let res: Response;
  try {
    res = await fetch(buildChatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: req.signal,
    });
  } catch (e) {
    const timedOut = req.isTimedOut();
    req.cleanup();
    if (timedOut) throw new ApiError('对话探针超时(30s)', undefined, 'timeout');
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    rethrowAsApiError(e);
  }
  try {
    if (!res.ok) throw await toApiError(res);
    await res.json().catch(() => {
      throw new ApiError('对话接口返回的不是 JSON', res.status, 'parse');
    });
  } finally {
    req.cleanup();
  }
}
