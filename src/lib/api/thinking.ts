/**
 * 思考强度（Thinking / Reasoning）三层参数解析模块：
 *  - 第 1 层：设置里手动选厂商（DeepSeek / Qwen / GLM / Kimi / OpenAI 兼容），
 *    前四家官方厂商自动填入并锁定官方 Base URL；
 *  - 第 2 层：选择「OpenAI 兼容」时，可自定义 Base URL，并按模型名模糊匹配厂商协议；
 *    未匹配到已知厂商时默认不发送思考参数；
 *  - 第 3 层：自定义 JSON 参数透传（合并到请求体顶层，覆盖同名字段）。
 *
 * 当接口因不支持思考参数返回 HTTP 400 时，由 client.ts 自动去掉思考参数重试一次。
 */

export type ThinkingProvider = 'deepseek' | 'qwen' | 'glm' | 'kimi' | 'openai';

export type ThinkingEffort = 'default' | 'off' | 'low' | 'medium' | 'high';

export interface ThinkingConfigFields {
  thinkingProvider?: ThinkingProvider;
  thinkingEffort?: ThinkingEffort;
  customThinkingParams?: string;
}

export const THINKING_PROVIDER_OPTIONS: Array<{
  value: ThinkingProvider;
  label: string;
  shortDesc: string;
}> = [
  { value: 'deepseek', label: 'DeepSeek', shortDesc: '官方接口 · reasoning_effort / thinking.type' },
  { value: 'qwen', label: 'Qwen', shortDesc: '官方接口 · enable_thinking + thinking_budget' },
  { value: 'glm', label: 'GLM', shortDesc: '官方接口 · 仅支持开关 thinking.type' },
  { value: 'kimi', label: 'Kimi', shortDesc: '官方接口 · 仅支持开关 thinking.type' },
  { value: 'openai', label: 'OpenAI 兼容', shortDesc: '可自定义接口地址 · 按模型名自动匹配 + JSON 透传' },
];

/** 判断某厂商协议是否仅支持二元开关（关闭 / 开启），不支持低中高分档 */
export function isBinaryThinkingProvider(provider: ThinkingProvider | null): boolean {
  return provider === 'glm' || provider === 'kimi';
}

export const THINKING_EFFORT_OPTIONS: Array<{
  value: ThinkingEffort;
  label: string;
}> = [
  { value: 'default', label: '默认' },
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
];

export const THINKING_PROVIDER_LABELS: Record<ThinkingProvider, string> = {
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  glm: 'GLM',
  kimi: 'Kimi',
  openai: 'OpenAI 兼容',
};

/** 固定厂商官方 OpenAI 兼容接口地址（选中这些厂商时自动填入并锁定，防止误改） */
export const VENDOR_FIXED_BASE_URLS: Partial<Record<ThinkingProvider, string>> = {
  deepseek: 'https://api.deepseek.com/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  glm: 'https://open.bigmodel.cn/api/paas/v4',
  kimi: 'https://api.moonshot.cn/v1',
};

/** 获取厂商固定的官方接口地址；返回 null 表示允许用户自由编辑 Base URL（仅 OpenAI 兼容） */
export function getFixedBaseUrlForProvider(provider: ThinkingProvider): string | null {
  return VENDOR_FIXED_BASE_URLS[provider] ?? null;
}

const VALID_PROVIDERS = new Set<string>(['deepseek', 'qwen', 'glm', 'kimi', 'openai']);
const VALID_EFFORTS = new Set<string>(['default', 'off', 'low', 'medium', 'high']);

/** 禁止通过自定义 JSON 覆盖的核心协议字段 */
const PROTECTED_PAYLOAD_KEYS = new Set(['model', 'messages', 'stream']);

export function normalizeThinkingProvider(value: unknown): ThinkingProvider {
  // 兼容旧配置中的 'auto' / 'custom'，统一归一为 'openai'（OpenAI 兼容）
  if (value === 'auto' || value === 'custom') return 'openai';
  return typeof value === 'string' && VALID_PROVIDERS.has(value)
    ? (value as ThinkingProvider)
    : 'openai';
}

export function normalizeThinkingEffort(value: unknown): ThinkingEffort {
  return typeof value === 'string' && VALID_EFFORTS.has(value)
    ? (value as ThinkingEffort)
    : 'default';
}

/**
 * 第 2 层：根据模型名模糊匹配厂商协议（用于「OpenAI 兼容」模式下适配中转站 / 自建网关）。
 * 优先匹配特定厂商（DeepSeek / Qwen / GLM / Kimi），再匹配 OpenAI 兼容推理模型；
 * 未命中时返回 null（自定义模型默认不发送额外思考参数）。
 */
export function detectProviderFromModel(model: string): ThinkingProvider | null {
  const name = model.trim().toLowerCase();
  if (!name) return null;

  if (/deepseek|\bds[-_]?r1\b|\bds[-_]?v3/.test(name)) {
    return 'deepseek';
  }
  if (/qwen|qwq|qvq/.test(name)) {
    return 'qwen';
  }
  if (/glm|chatglm|zhipu/.test(name)) {
    return 'glm';
  }
  if (/kimi|moonshot/.test(name)) {
    return 'kimi';
  }
  if (/(?:^|[/:_-])(o1|o3|o4)(?:$|[._-]|mini|pro)|gpt-5|gpt-4|openai|claude|gemini|grok/.test(name)) {
    return 'openai';
  }

  return null;
}

/** 根据已确定的厂商协议与思考强度生成对应的请求体参数 */
export function buildVendorThinkingParams(
  provider: ThinkingProvider,
  effort: ThinkingEffort,
): Record<string, unknown> {
  if (effort === 'default') return {};

  switch (provider) {
    case 'deepseek':
      // DeepSeek 官方同时支持 thinking.type 与 reasoning_effort；
      // 关闭时用 thinking.type="disabled" 兼容性最广，低/中/高用 reasoning_effort 真正调节深度
      if (effort === 'off') {
        return { thinking: { type: 'disabled' } };
      }
      return { reasoning_effort: effort };

    case 'glm':
    case 'kimi':
      // 智谱 GLM / 月之暗面 Kimi 官方 API 仅支持 thinking.type 二元开关
      return {
        thinking: {
          type: effort === 'off' ? 'disabled' : 'enabled',
        },
      };

    case 'qwen':
      // 阿里云百炼 Qwen3 OpenAI 兼容接口：enable_thinking + thinking_budget
      if (effort === 'off') {
        return { enable_thinking: false };
      }
      if (effort === 'low') {
        return { enable_thinking: true, thinking_budget: 1024 };
      }
      if (effort === 'medium') {
        return { enable_thinking: true, thinking_budget: 4096 };
      }
      return { enable_thinking: true, thinking_budget: 16384 };

    case 'openai':
      return {
        reasoning_effort: effort === 'off' ? 'none' : effort,
      };
  }
}

export interface ParsedCustomJsonResult {
  params: Record<string, unknown>;
  error: string | null;
}

/**
 * 第 3 层：解析并校验用户填写的自定义 JSON 透传参数。
 * - 空字符串视为合法（无透传参数）；
 * - 必须是 JSON 对象 `{...}`，不能是数组或基础类型；
 * - 自动过滤 `model` / `messages` / `stream` 等核心字段防止误覆盖。
 */
export function parseCustomThinkingJson(raw?: string): ParsedCustomJsonResult {
  const text = (raw ?? '').trim();
  if (!text) return { params: {}, error: null };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return {
      params: {},
      error: `JSON 格式错误：${e instanceof Error ? e.message : '无法解析'}`,
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      params: {},
      error: '必须是 JSON 对象格式，例如 {"reasoning_effort": "high"}',
    };
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (PROTECTED_PAYLOAD_KEYS.has(key)) continue;
    sanitized[key] = val;
  }

  return { params: sanitized, error: null };
}

export interface ResolvedThinkingResult {
  /** 最终合并出的附加请求体参数（不包含 model/messages/stream） */
  params: Record<string, unknown>;
  /** 实际生效的协议（用于 UI 展示与排查；未匹配已知模型时为 null） */
  effectiveProvider: ThinkingProvider | null;
  /** 是否附带了任何思考/透传参数（决定 HTTP 400 时是否需要去掉参数重试） */
  hasExtraParams: boolean;
}

/**
 * 综合三层策略解析最终要合并进 /chat/completions 请求体的思考参数：
 *  1. 选定官方厂商（deepseek/qwen/glm/kimi）：直接使用该厂商协议映射思考强度；
 *  2. 选定「OpenAI 兼容」（openai）：按模型名模糊匹配协议（未命中则默认不发思考参数）；
 *  3. 若填写了合法的自定义 JSON，则合并透传到请求体顶层。
 */
export function resolveThinkingParams(
  config: ThinkingConfigFields & { model: string },
  modelOverride?: string,
): ResolvedThinkingResult {
  const provider = normalizeThinkingProvider(config.thinkingProvider);
  const effort = normalizeThinkingEffort(config.thinkingEffort);
  const activeModel = (modelOverride ?? config.model ?? '').trim();

  const customParsed = parseCustomThinkingJson(config.customThinkingParams);
  const customParams = customParsed.error ? {} : customParsed.params;

  // OpenAI 兼容模式下走模型名模糊匹配（未命中未知模型则默认不发思考参数）
  const effectiveVendor: ThinkingProvider | null =
    provider === 'openai' ? detectProviderFromModel(activeModel) : provider;

  const vendorParams = effectiveVendor
    ? buildVendorThinkingParams(effectiveVendor, effort)
    : {};

  const merged: Record<string, unknown> = {
    ...vendorParams,
    ...customParams,
  };

  return {
    params: merged,
    effectiveProvider: effectiveVendor,
    hasExtraParams: Object.keys(merged).length > 0,
  };
}
