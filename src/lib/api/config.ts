/**
 * API 配置存取与 Base URL 归一化(模块 A 核心)。
 *
 * 存储纪律:这里只存小体积 JSON(密钥/地址/模型名),允许用 localStorage;
 * PDF 二进制等大对象严禁入 localStorage,只允许进 IndexedDB(见 types/database.ts)。
 */

import {
  normalizeThinkingEffort,
  normalizeThinkingProvider,
  type ThinkingEffort,
  type ThinkingProvider,
} from './thinking';

/** localStorage 键名 */
export const API_CONFIG_STORAGE_KEY = 'slidemind.apiConfig';
export const ANALYSIS_PROMPT_STORAGE_KEY = 'slidemind.analysisPrompt';

/** 用户可自行配置的 OpenAI 兼容 API 配置（含思考强度三层策略） */
export interface ApiConfig {
  /** 用户原始输入,如 https://api.openai.com/v1 或 https://host/v1/chat/completions */
  baseUrl: string;
  apiKey: string;
  /** 模型名,支持手动输入或从 /models 拉取后选择 */
  model: string;
  /** 思考参数厂商策略: deepseek / qwen / glm / kimi / openai(OpenAI 兼容，支持自定义地址与模型名自动匹配) */
  thinkingProvider?: ThinkingProvider;
  /** 思考强度: default(默认不传) / off / low / medium / high */
  thinkingEffort?: ThinkingEffort;
  /** 自定义 JSON 参数透传(仅支持 JSON 对象字符串) */
  customThinkingParams?: string;
}

/** 读取配置;损坏/缺失时回退为默认配置 */
export function loadApiConfig(): ApiConfig {
  const fallback: ApiConfig = {
    baseUrl: '',
    apiKey: '',
    model: '',
    thinkingProvider: 'openai',
    thinkingEffort: 'default',
    customThinkingParams: '',
  };
  try {
    const raw = localStorage.getItem(API_CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ApiConfig>;
    return {
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      thinkingProvider: normalizeThinkingProvider(parsed.thinkingProvider),
      thinkingEffort: normalizeThinkingEffort(parsed.thinkingEffort),
      customThinkingParams:
        typeof parsed.customThinkingParams === 'string' ? parsed.customThinkingParams : '',
    };
  } catch {
    return fallback;
  }
}

/** 保存配置(覆盖式) */
export function saveApiConfig(config: ApiConfig): void {
  localStorage.setItem(API_CONFIG_STORAGE_KEY, JSON.stringify(config));
}

/** 判断是否已完成最小可用配置(三个字段都非空) */
export function isApiConfigComplete(config: ApiConfig): boolean {
  return Boolean(config.baseUrl && config.apiKey && config.model);
}

/**
 * Base URL 归一化:去首尾空白、去末尾多余 '/'、去重连续 '/v1/v1'。
 */
export function normalizeBaseUrl(raw: string): string {
  return raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/(\/v1){2,}(?=\/|$)/gi, '/v1');
}

/**
 * 统一解析 API 端点 URL:
 *  - https://api.xxx.com                      → .../v1/chat/completions & .../v1/models
 *  - https://api.xxx.com/v1                   → .../v1/chat/completions & .../v1/models
 *  - https://api.xxx.com/v1/chat/completions  → .../v1/chat/completions & .../v1/models
 *  - https://api.xxx.com/v1/models            → .../v1/chat/completions & .../v1/models
 *  - https://open.bigmodel.cn/api/paas/v4     → .../api/paas/v4/chat/completions & .../models
 *  - https://custom.host/chat/completions     → 保留显式完整路径,/models 同级替换
 */
export function buildApiEndpointUrl(
  raw: string,
  endpoint: 'chat/completions' | 'models',
): string {
  const cleaned = normalizeBaseUrl(raw);
  if (!cleaned) return '';

  const hasExplicitChat = /\/chat\/completions$/i.test(cleaned);
  const hasExplicitModels = /\/models$/i.test(cleaned);

  // 剥离尾部已知端点,得到基础路径
  const stripped = cleaned
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/+$/, '');

  // 用户显式填写了完整端点(如 /chat/completions 或 /models)时,直接基于其父路径拼接
  if (hasExplicitChat || hasExplicitModels) {
    return `${stripped}/${endpoint}`;
  }

  // 仅填写了域名根地址(无任何 pathname,如 https://api.xxx.com)时自动补全 /v1
  try {
    const parsed = new URL(stripped);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${stripped}/v1/${endpoint}`;
    }
  } catch {
    /* 非标准 URL(如用户输入中途预览),按普通字符串拼接 */
  }

  return `${stripped}/${endpoint}`;
}

/** 对话补全端点:POST ${base}/chat/completions */
export function buildChatCompletionsUrl(raw: string): string {
  return buildApiEndpointUrl(raw, 'chat/completions');
}

/** 模型列表端点:GET ${base}/models */
export function buildModelsUrl(raw: string): string {
  return buildApiEndpointUrl(raw, 'models');
}

/** 读取用户自定义的全本解读提示词(未自定义时返回 null) */
export function loadCustomAnalysisPrompt(): string | null {
  try {
    const raw = localStorage.getItem(ANALYSIS_PROMPT_STORAGE_KEY);
    if (!raw || raw.trim().length === 0) return null;
    return raw;
  } catch {
    return null;
  }
}

/** 保存自定义全本解读提示词(传入空字符串则清除并恢复默认) */
export function saveCustomAnalysisPrompt(prompt: string): void {
  try {
    const trimmed = prompt.trim();
    if (!trimmed) {
      localStorage.removeItem(ANALYSIS_PROMPT_STORAGE_KEY);
    } else {
      localStorage.setItem(ANALYSIS_PROMPT_STORAGE_KEY, trimmed);
    }
  } catch {
    /* ignore quota */
  }
}
