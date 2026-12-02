import { useEffect, useRef, useState } from 'react';
import {
  buildChatCompletionsUrl,
  loadApiConfig,
  loadCustomAnalysisPrompt,
  normalizeBaseUrl,
  saveApiConfig,
  saveCustomAnalysisPrompt,
  type ApiConfig,
} from '../../lib/api/config';
import {
  detectProviderFromModel,
  getFixedBaseUrlForProvider,
  isBinaryThinkingProvider,
  normalizeThinkingEffort,
  normalizeThinkingProvider,
  parseCustomThinkingJson,
  resolveThinkingParams,
  THINKING_EFFORT_OPTIONS,
  THINKING_PROVIDER_LABELS,
  THINKING_PROVIDER_OPTIONS,
  type ThinkingEffort,
  type ThinkingProvider,
} from '../../lib/api/thinking';
import { classifyApiError, fetchModelList, testConnectivity } from '../../lib/api/client';
import { ANALYSIS_SYSTEM_PROMPT } from '../../lib/ai/prompt';
import Modal from '../common/Modal';
import {
  IconAlert,
  IconCheck,
  IconEye,
  IconEyeOff,
  IconLock,
  IconRefresh,
  IconSliders,
  IconSparkles,
  IconX,
} from '../common/Icons';

export type SettingsTab = 'model' | 'prompt';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
}

type TestStatus = 'idle' | 'testing' | 'ok' | 'fail';
type FetchModelsStatus = 'idle' | 'loading' | 'ok' | 'fail';

const PROMPT_PRESETS: Array<{ label: string; content: string }> = [
  {
    label: '默认学术精读',
    content: ANALYSIS_SYSTEM_PROMPT,
  },
  {
    label: '考前速览提纲',
    content: `你是一名高效的考前复习助教。请基于全书内容，用中文输出精炼的考前速览笔记（Markdown），包含以下三部分：

## 🎯 高频考点与核心结论
按重要程度列出最可能考查的 6~10 个核心知识点、定理与结论。

## 🧩 知识框架与脉络
用紧凑的分级列表或对比表格梳理全书章节逻辑与概念关联。

## ⚠️ 易错点与公式速记
总结易混淆概念、关键公式（使用 $行内$ 或 $$独立$$ LaTeX）及记忆口诀。`,
  },
  {
    label: '极简要点总结',
    content: `请作为专业文档阅读助手，用最简洁凝练的中文 Markdown 提炼这份文档的核心内容：
1. **一句话核心主旨**
2. **关键要点**（不超过 8 条，直击结论，省略客套话）
3. **关键术语与公式**（如涉及公式请用 LaTeX $...$ / $$...$$ 表示）`,
  },
];

export default function SettingsModal({
  open,
  initialTab = 'model',
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // 模型服务配置
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [showKey, setShowKey] = useState(false);

  // 思考强度三层配置
  const [thinkingProvider, setThinkingProvider] = useState<ThinkingProvider>('openai');
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>('default');
  const [customThinkingParams, setCustomThinkingParams] = useState('');
  const [showCustomJson, setShowCustomJson] = useState(false);

  // 全本解读提示词配置
  const [analysisPrompt, setAnalysisPrompt] = useState(ANALYSIS_SYSTEM_PROMPT);

  const [testStatus, setTestStatus] = useState<TestStatus>('idle');
  const [testMessage, setTestMessage] = useState('');
  const [modelsStatus, setModelsStatus] = useState<FetchModelsStatus>('idle');
  const [modelsMessage, setModelsMessage] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const testAbortRef = useRef<AbortController | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);
  /** 记住用户最近一次手写的自定义 Base URL，在固定厂商与可编辑模式间来回切换时不丢失 */
  const editableBaseUrlRef = useRef('');

  useEffect(() => {
    if (!open) {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      modelsAbortRef.current?.abort();
      modelsAbortRef.current = null;
      return;
    }
    setActiveTab(initialTab);
    const saved = loadApiConfig();
    const savedProvider = normalizeThinkingProvider(saved.thinkingProvider);
    const savedEffort = normalizeThinkingEffort(saved.thinkingEffort);
    const savedCustom = saved.customThinkingParams ?? '';
    const fixedUrl = getFixedBaseUrlForProvider(savedProvider);
    editableBaseUrlRef.current = fixedUrl ? '' : saved.baseUrl;
    setBaseUrl(fixedUrl ?? saved.baseUrl);
    setApiKey(saved.apiKey);
    setModel(saved.model);
    setThinkingProvider(savedProvider);
    setThinkingEffort(savedEffort);
    setCustomThinkingParams(savedCustom);
    setShowCustomJson(savedCustom.trim().length > 0);
    setAnalysisPrompt(loadCustomAnalysisPrompt() ?? ANALYSIS_SYSTEM_PROMPT);
    setTestStatus('idle');
    setTestMessage('');
    setModelsStatus('idle');
    setModelsMessage('');
    setModels([]);
    return () => {
      testAbortRef.current?.abort();
      testAbortRef.current = null;
      modelsAbortRef.current?.abort();
      modelsAbortRef.current = null;
    };
  }, [open, initialTab]);

  const fixedBaseUrl = getFixedBaseUrlForProvider(thinkingProvider);
  const isBaseUrlLocked = fixedBaseUrl !== null;
  const effectiveBaseUrl = fixedBaseUrl ?? baseUrl.trim();

  const handleSelectProvider = (next: ThinkingProvider) => {
    const prevFixed = getFixedBaseUrlForProvider(thinkingProvider);
    const nextFixed = getFixedBaseUrlForProvider(next);
    // 离开可编辑模式前暂存当前手写 URL
    if (!prevFixed) {
      editableBaseUrlRef.current = baseUrl;
    }
    setThinkingProvider(next);
    if (nextFixed) {
      setBaseUrl(nextFixed);
    } else if (prevFixed) {
      // 从固定厂商切回「OpenAI 兼容」时，恢复之前手写的 URL（若无则清空方便填写）
      setBaseUrl(editableBaseUrlRef.current);
    }
  };

  const currentConfig: ApiConfig = {
    baseUrl: effectiveBaseUrl,
    apiKey: apiKey.trim(),
    model: model.trim(),
    thinkingProvider,
    thinkingEffort,
    customThinkingParams: customThinkingParams.trim(),
  };
  const canOperate = Boolean(currentConfig.baseUrl);
  const customJsonCheck = parseCustomThinkingJson(customThinkingParams);
  const detectedVendor = detectProviderFromModel(model);
  const resolvedThinkingPreview = resolveThinkingParams(currentConfig);
  const binaryThinkingOnly = isBinaryThinkingProvider(resolvedThinkingPreview.effectiveProvider);
  const isPromptCustomized =
    analysisPrompt.trim().length > 0 &&
    analysisPrompt.trim() !== ANALYSIS_SYSTEM_PROMPT.trim();

  const runTest = async () => {
    if (!canOperate) {
      setTestStatus('fail');
      setTestMessage('请先填写 Base URL');
      return;
    }
    testAbortRef.current?.abort();
    const controller = new AbortController();
    testAbortRef.current = controller;
    setTestStatus('testing');
    setTestMessage('');
    try {
      const result = await testConnectivity(currentConfig, controller.signal);
      if (testAbortRef.current !== controller || controller.signal.aborted) return;
      setTestStatus(result.ok ? 'ok' : 'fail');
      setTestMessage(
        result.ok && result.latencyMs !== undefined
          ? `${result.message} · ${result.latencyMs}ms`
          : result.message,
      );
      if (result.ok && result.models && result.models.length > 0) {
        setModels(result.models);
      }
    } catch (e) {
      if (testAbortRef.current !== controller || controller.signal.aborted) return;
      setTestStatus('fail');
      setTestMessage(classifyApiError(e));
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null;
      }
    }
  };

  const runFetchModels = async () => {
    if (!canOperate) {
      setModelsStatus('fail');
      setModelsMessage('请先填写 Base URL');
      return;
    }
    modelsAbortRef.current?.abort();
    const controller = new AbortController();
    modelsAbortRef.current = controller;
    setModelsStatus('loading');
    setModelsMessage('');
    try {
      const list = await fetchModelList(
        {
          baseUrl: currentConfig.baseUrl,
          apiKey: currentConfig.apiKey,
        },
        controller.signal,
      );
      if (modelsAbortRef.current !== controller || controller.signal.aborted) return;
      setModels(list);
      setModelsStatus('ok');
      setModelsMessage(`已获取 ${list.length} 个可用模型`);
    } catch (e) {
      if (modelsAbortRef.current !== controller || controller.signal.aborted) return;
      setModelsStatus('fail');
      setModelsMessage(classifyApiError(e));
    } finally {
      if (modelsAbortRef.current === controller) {
        modelsAbortRef.current = null;
      }
    }
  };

  const handleSave = () => {
    if (customJsonCheck.error) {
      setActiveTab('model');
      return;
    }
    saveApiConfig(currentConfig);
    const trimmedPrompt = analysisPrompt.trim();
    if (!trimmedPrompt || trimmedPrompt === ANALYSIS_SYSTEM_PROMPT.trim()) {
      saveCustomAnalysisPrompt('');
    } else {
      saveCustomAnalysisPrompt(trimmedPrompt);
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeOnBackdrop
      ariaLabel="应用设置"
      panelClassName="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl dark:border-white/10 dark:bg-[#151821]"
    >
        {/* 头部 + 分段导航 */}
        <div className="border-b border-slate-100 px-6 pb-3.5 pt-4.5 dark:border-white/[0.06]">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                设置
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                管理模型接口配置与全本解读提示词，所有数据仅保存在本机
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
            >
              <IconX size={16} />
            </button>
          </div>

          {/* 滑动胶囊分段控制器 */}
          <div className="relative mt-3.5 grid grid-cols-2 rounded-2xl bg-slate-100/90 p-1 dark:bg-white/[0.05]">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-xl bg-white shadow-xs transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-white/[0.12]"
              style={{
                transform: activeTab === 'model' ? 'translate3d(0,0,0)' : 'translate3d(100%,0,0)',
              }}
            />
            <button
              type="button"
              onClick={() => setActiveTab('model')}
              className={`relative z-10 flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'model'
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <IconSliders size={14} />
              <span>模型与接口</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('prompt')}
              className={`relative z-10 flex items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'prompt'
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <IconSparkles size={14} />
              <span>全本解读提示词</span>
              {isPromptCustomized && (
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" aria-label="已自定义" />
              )}
            </button>
          </div>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {activeTab === 'model' ? (
            <div className="space-y-4 sm-tab-enter">
              {/* 服务商 / 协议选择（选中官方厂商自动填入并锁定接口地址） */}
              <div>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    模型厂商 / 协议
                  </span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-white/[0.07] dark:text-slate-300">
                    {isBaseUrlLocked
                      ? '官方接口已锁定'
                      : '可自定义接口地址'}
                  </span>
                </div>
                <div
                  className="mt-2 flex flex-wrap gap-1.5"
                  role="radiogroup"
                  aria-label="模型厂商与思考协议"
                >
                  {THINKING_PROVIDER_OPTIONS.map((opt) => {
                    const active = thinkingProvider === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        title={opt.shortDesc}
                        onClick={() => handleSelectProvider(opt.value)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-all active:scale-[0.97] ${
                          active
                            ? 'bg-slate-900 text-white shadow-xs dark:bg-white dark:text-slate-950'
                            : 'border border-slate-200/90 bg-white/80 text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="api-base-url"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    接口地址 (Base URL)
                  </label>
                  {isBaseUrlLocked && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
                      <IconLock size={11} />
                      <span>官方地址已锁定</span>
                    </span>
                  )}
                </div>
                <div className="relative mt-1.5">
                  <input
                    id="api-base-url"
                    type="url"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    readOnly={isBaseUrlLocked}
                    aria-readonly={isBaseUrlLocked}
                    value={fixedBaseUrl ?? baseUrl}
                    onChange={(e) => {
                      if (isBaseUrlLocked) return;
                      setBaseUrl(e.target.value);
                      editableBaseUrlRef.current = e.target.value;
                    }}
                    placeholder="https://api.openai.com/v1"
                    className={`h-10 w-full rounded-xl border px-3.5 text-sm outline-none transition-all ${
                      isBaseUrlLocked
                        ? 'cursor-not-allowed border-slate-200/80 bg-slate-100/80 pr-9 text-slate-500 select-all dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-400'
                        : 'border-slate-200 bg-slate-50/60 text-slate-900 focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25'
                    }`}
                  />
                  {isBaseUrlLocked && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500"
                    >
                      <IconLock size={14} />
                    </span>
                  )}
                </div>
                {isBaseUrlLocked ? (
                  <p className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                    已自动填入 {THINKING_PROVIDER_LABELS[thinkingProvider]} 官方接口并锁定防误改；如需填写中转站地址，请切换至「OpenAI 兼容」。
                  </p>
                ) : (
                  normalizeBaseUrl(baseUrl).length > 0 && (
                    <p className="mt-1.5 truncate font-mono text-[11px] text-slate-400 dark:text-slate-500">
                      → {buildChatCompletionsUrl(baseUrl)}
                    </p>
                  )
                )}
              </div>

              <div>
                <label
                  htmlFor="api-key"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  API 密钥
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="api-key"
                    type={showKey ? 'text' : 'password'}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50/60 pl-3.5 pr-10 font-mono text-sm text-slate-900 outline-none transition-all focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                  >
                    {showKey ? <IconEyeOff size={15} /> : <IconEye size={15} />}
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="api-model"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    模型名称
                  </label>
                  <button
                    type="button"
                    onClick={() => void runFetchModels()}
                    disabled={modelsStatus === 'loading'}
                    className="flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:text-white"
                  >
                    <IconRefresh
                      size={12}
                      className={modelsStatus === 'loading' ? 'animate-spin' : ''}
                    />
                    <span>{modelsStatus === 'loading' ? '获取中…' : '获取模型列表'}</span>
                  </button>
                </div>
                <input
                  id="api-model"
                  type="text"
                  list="slidemind-model-options"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="gpt-4o / qwen-vl-max / deepseek-chat"
                  className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 text-sm text-slate-900 outline-none transition-all focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25"
                />
                <datalist id="slidemind-model-options">
                  {models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                {models.length > 0 && (
                  <div className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                    {models.slice(0, 18).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModel(m)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          model === m
                            ? 'bg-slate-200/90 text-slate-900 ring-1 ring-slate-300/80 dark:bg-white/[0.16] dark:text-white dark:ring-1 dark:ring-white/[0.16]'
                            : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/60 dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/10'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 思考强度与自定义 JSON 透传 */}
              <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-slate-50/60 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.02]">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                    思考强度与推理参数
                  </span>
                  <span className="rounded-full bg-slate-200/75 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                    {thinkingProvider === 'openai'
                      ? detectedVendor
                        ? `按模型名匹配：${THINKING_PROVIDER_LABELS[detectedVendor]}`
                        : '未匹配已知模型（默认不发思考参数）'
                      : `协议：${THINKING_PROVIDER_LABELS[thinkingProvider]}`}
                  </span>
                </div>

                {/* 思考强度（GLM / Kimi 仅支持开关，其余厂商支持关闭/低/中/高分档） */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {binaryThinkingOnly ? '思考开关（该厂商仅支持开/关）' : '思考强度'}
                    </span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500">
                      报 400 自动去掉参数重试
                    </span>
                  </div>
                  {binaryThinkingOnly ? (
                    <div
                      className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/65 p-1 dark:bg-white/[0.05]"
                      role="radiogroup"
                      aria-label="思考开关"
                    >
                      {(
                        [
                          { value: 'default', label: '默认', isActive: thinkingEffort === 'default' },
                          { value: 'off', label: '关闭', isActive: thinkingEffort === 'off' },
                          {
                            value: 'medium',
                            label: '开启',
                            isActive:
                              thinkingEffort === 'low' ||
                              thinkingEffort === 'medium' ||
                              thinkingEffort === 'high',
                          },
                        ] as Array<{ value: ThinkingEffort; label: string; isActive: boolean }>
                      ).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={opt.isActive}
                          onClick={() => setThinkingEffort(opt.value)}
                          className={`rounded-lg py-1 text-[11px] font-medium transition-all ${
                            opt.isActive
                              ? 'bg-white text-slate-900 shadow-xs dark:bg-white/[0.15] dark:text-white'
                              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div
                      className="grid grid-cols-5 gap-1 rounded-xl bg-slate-200/65 p-1 dark:bg-white/[0.05]"
                      role="radiogroup"
                      aria-label="思考强度"
                    >
                      {THINKING_EFFORT_OPTIONS.map((opt) => {
                        const active = thinkingEffort === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setThinkingEffort(opt.value)}
                            className={`rounded-lg py-1 text-[11px] font-medium transition-all ${
                              active
                                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/[0.15] dark:text-white'
                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 第 3 层：自定义 JSON 参数透传 */}
                <div>
                  <button
                    type="button"
                    onClick={() => setShowCustomJson((v) => !v)}
                    className="text-[11px] font-medium text-slate-500 underline-offset-2 hover:text-slate-800 hover:underline dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    {showCustomJson ? '收起自定义 JSON 透传' : '+ 自定义 JSON 参数透传（可选）'}
                  </button>

                  {showCustomJson && (
                    <div className="mt-2">
                      <label
                        htmlFor="custom-thinking-json"
                        className="mb-1 block text-[11px] font-medium text-slate-500 dark:text-slate-400"
                      >
                        自定义 JSON 参数透传（合并到请求体顶层）
                      </label>
                      <textarea
                        id="custom-thinking-json"
                        rows={2}
                        spellCheck={false}
                        value={customThinkingParams}
                        onChange={(e) => setCustomThinkingParams(e.target.value)}
                        placeholder='例如：{"reasoning_effort": "high"} 或 {"enable_thinking": true}'
                        className={`w-full resize-y rounded-xl border bg-white/90 px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-800 outline-none transition-all dark:bg-white/[0.04] dark:text-slate-100 ${
                          customJsonCheck.error
                            ? 'border-rose-400 focus:border-rose-500 dark:border-rose-500/70'
                            : 'border-slate-200 focus:border-slate-400 dark:border-white/10 dark:focus:border-white/25'
                        }`}
                      />
                      {customJsonCheck.error && (
                        <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                          {customJsonCheck.error}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* 最终生效参数实时预览 */}
                {!customJsonCheck.error && (
                  <p className="truncate font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                    {resolvedThinkingPreview.hasExtraParams
                      ? `附加参数 → ${JSON.stringify(resolvedThinkingPreview.params)}`
                      : '当前请求不附加额外思考参数'}
                  </p>
                )}
              </div>

              {/* 反馈提示 */}
              {testStatus === 'ok' && (
                <div className="flex items-start gap-2 rounded-2xl bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                  <IconCheck size={15} className="mt-0.5" />
                  <span>{testMessage}</span>
                </div>
              )}
              {testStatus === 'fail' && (
                <div className="flex items-start gap-2 rounded-2xl bg-rose-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  <IconAlert size={15} className="mt-0.5" />
                  <span>{testMessage}</span>
                </div>
              )}
              {modelsStatus === 'ok' && testStatus === 'idle' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{modelsMessage}</p>
              )}
              {modelsStatus === 'fail' && (
                <div className="flex items-start gap-2 rounded-2xl bg-rose-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                  <IconAlert size={15} className="mt-0.5" />
                  <span>{modelsMessage}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3.5 sm-tab-enter">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="analysis-system-prompt"
                    className="text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    系统提示词 (System Prompt)
                  </label>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      isPromptCustomized
                        ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : 'bg-slate-100 text-slate-500 dark:bg-white/[0.07] dark:text-slate-400'
                    }`}
                  >
                    {isPromptCustomized ? '已自定义' : '默认模板'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAnalysisPrompt(ANALYSIS_SYSTEM_PROMPT)}
                  disabled={!isPromptCustomized}
                  className="flex items-center gap-1 text-xs font-medium text-slate-500 transition-colors hover:text-slate-900 disabled:opacity-35 dark:text-slate-400 dark:hover:text-white"
                >
                  <IconRefresh size={12} />
                  <span>恢复默认</span>
                </button>
              </div>

              {/* 快捷模板 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 dark:text-slate-500">快捷模板：</span>
                {PROMPT_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setAnalysisPrompt(preset.content)}
                    className="rounded-full border border-slate-200/90 bg-slate-50/80 px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900 active:scale-[0.97] dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <textarea
                id="analysis-system-prompt"
                rows={10}
                value={analysisPrompt}
                onChange={(e) => setAnalysisPrompt(e.target.value)}
                placeholder="输入全本解读时的系统提示词…"
                className="w-full resize-y rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs leading-relaxed text-slate-800 outline-none transition-all focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100 dark:focus:border-white/25"
              />

              <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
                <span>修改后将在下次触发「开始全本解读」或「重新解读」时生效</span>
                <span className="tabular-nums">{analysisPrompt.trim().length} 字</span>
              </div>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-between border-t border-slate-100 px-6 py-4 dark:border-white/[0.06]">
          {activeTab === 'model' ? (
            <button
              type="button"
              onClick={() => void runTest()}
              disabled={testStatus === 'testing'}
              className="rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
            >
              {testStatus === 'testing' ? '测试连接中…' : '测试连通性'}
            </button>
          ) : (
            <span className="text-[11px] text-slate-400 dark:text-slate-500">
              清空后保存将自动恢复默认
            </span>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-4 py-2 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/[0.06]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={Boolean(customJsonCheck.error)}
              className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
            >
              保存设置
            </button>
          </div>
        </div>
    </Modal>
  );
}
