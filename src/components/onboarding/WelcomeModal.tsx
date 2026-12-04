import { useEffect, useState } from 'react';
import Modal from '../common/Modal';
import {
  IconBookOpen,
  IconBrand,
  IconCheck,
  IconCropRect,
  IconFileText,
  IconLock,
  IconMoreHorizontal,
  IconPen,
  IconSettings,
  IconSliders,
  IconSparkles,
  IconUpload,
  IconX,
} from '../common/Icons';

interface WelcomeModalProps {
  open: boolean;
  apiConfigured: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenGuideDoc: () => void;
  onTriggerImport: () => void;
}

const TOTAL_STEPS = 4;

export default function WelcomeModal({
  open,
  apiConfigured,
  onClose,
  onOpenSettings,
  onOpenGuideDoc,
  onTriggerImport,
}: WelcomeModalProps) {
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeOnBackdrop
      ariaLabel="欢迎使用 SlideMind 新手引导"
      panelClassName="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-2xl dark:border-white/10 dark:bg-[#151821]"
    >
      {/* 顶部关闭与步骤标签 */}
      <div className="flex items-center justify-between px-6 pt-5 pb-1">
        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
          新手引导 · {step + 1} / {TOTAL_STEPS}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭欢迎引导"
          className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-slate-200"
        >
          <IconX size={16} />
        </button>
      </div>

      {/* 主体步骤内容 */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {step === 0 && (
          <div key="step-0" className="sm-tab-enter space-y-5">
            <div className="flex flex-col items-center pt-1 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-900 text-white shadow-md dark:bg-white dark:text-slate-950">
                <IconBrand size={28} />
              </span>
              <h2 className="mt-4 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                欢迎使用 SlideMind
              </h2>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                专为平板与移动端打磨的 AI 文档精读助手，让看课件、读论文、做复习笔记更轻松。
              </p>
            </div>

            <div className="space-y-2.5">
              <FeatureRow
                icon={<IconFileText size={16} />}
                title="PDF 与 Word (.docx) 沉浸阅读"
                desc="支持双指缩放、页面缩略图速览、深色纸张护眼滤镜与分类夹管理。"
              />
              <FeatureRow
                icon={<IconLock size={16} />}
                title="纯本地存储，隐私安心"
                desc="无需登录账号，所有文档、笔记与 API 密钥仅保存在你的设备本地。"
              />
              <FeatureRow
                icon={<IconBookOpen size={16} />}
                title="已内置《使用指南》文档"
                desc="书库已为你准备好一份 5 页图文使用指南，随时可打开体验阅读器、批注、AI 助读与闪卡测验。"
              />
            </div>
          </div>
        )}

        {step === 1 && (
          <div key="step-1" className="sm-tab-enter space-y-4">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                全本解读 + 圈选问答，哪里不会圈哪里
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                阅读器右侧随时展开「AI 助读」，兼顾全局把握与局部精读。
              </p>
            </div>

            <div className="space-y-2.5">
              <FeatureRow
                icon={<IconSparkles size={16} />}
                title="一键全本解读"
                desc="自动提取全书文字与扫描页，流式输出摘要、章节大纲、重难点与公式解析，支持自定义提示词。"
              />
              <FeatureRow
                icon={<IconCropRect size={16} />}
                title="框选 & 套索精准提问"
                desc="点击底部悬浮条切换「框选」或「套索」，直接圈出公式、图表或段落发给多模态 AI 解答。"
              />
              <FeatureRow
                icon={<IconSliders size={16} />}
                title="思考强度三层适配"
                desc="支持 DeepSeek、Qwen、GLM、Kimi、OpenAI 兼容与自定义 JSON 透传，报 400 自动去参重试。"
              />
            </div>
          </div>
        )}

        {step === 2 && (
          <div key="step-2" className="sm-tab-enter space-y-4">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                批注标记 + 闪卡测验，形成复习闭环
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                边读边记重点，读完一键出题自测，考前复习一步到位。
              </p>
            </div>

            <div className="space-y-2.5">
              <FeatureRow
                icon={<IconPen size={16} />}
                title="荧光笔高亮 & 手写墨迹批注"
                desc="底部悬浮条可切换高亮、画笔与橡皮擦（PDF / Word 均支持），点按批注可改色或写笔记，支持 JSON / Markdown 导出。"
              />
              <FeatureRow
                icon={<IconBookOpen size={16} />}
                title="AI 闪卡与自测计分"
                desc="点击顶栏「闪卡」按全本解读或原文一键生成闪卡、选择题与判断题，支持翻卡背诵、即时判分、错题回跳原文页与导出备份。"
              />
              <FeatureRow
                icon={<IconMoreHorizontal size={16} />}
                title="清爽顶栏与「⋯」更多菜单"
                desc="展开 AI 侧栏时顶栏自动紧凑排布；深色纸张护眼滤镜、浅/深色主题与模型设置均收纳在阅读器右上角「⋯」菜单中。"
              />
            </div>
          </div>
        )}

        {step === 3 && (
          <div key="step-3" className="sm-tab-enter space-y-4">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                两步即可开始使用
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                你可以先配置好 AI 接口，也可以直接打开内置使用指南体验阅读器。
              </p>
            </div>

            <div className="space-y-2.5">
              {/* 动作 1：配置 API */}
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-white/[0.03]">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-xs ring-1 ring-slate-200/70 dark:bg-white/[0.08] dark:text-slate-200 dark:ring-white/10">
                    <IconSettings size={15} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        1. 配置 AI 模型接口
                      </span>
                      {apiConfigured && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                          <IconCheck size={10} />
                          已配置
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      填入任意 OpenAI 兼容的 Base URL、Key 与模型名
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 active:scale-[0.97] dark:border-white/10 dark:bg-white/[0.08] dark:text-slate-200 dark:hover:bg-white/[0.14]"
                >
                  {apiConfigured ? '去查看' : '去配置'}
                </button>
              </div>

              {/* 动作 2：导入文档 */}
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-white/[0.03]">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-xs ring-1 ring-slate-200/70 dark:bg-white/[0.08] dark:text-slate-200 dark:ring-white/10">
                    <IconUpload size={15} />
                  </span>
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      2. 导入 PDF / Word 文档
                    </span>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      支持批量导入课件、教材论文与 .docx
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onTriggerImport();
                  }}
                  className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 active:scale-[0.97] dark:border-white/10 dark:bg-white/[0.08] dark:text-slate-200 dark:hover:bg-white/[0.14]"
                >
                  选择文件
                </button>
              </div>

              {/* 动作 3：打开使用指南 */}
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-indigo-200/80 bg-indigo-50/60 p-3.5 dark:border-indigo-500/20 dark:bg-indigo-500/10">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs dark:bg-indigo-500">
                    <IconBookOpen size={15} />
                  </span>
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      阅读《SlideMind 使用指南》
                    </span>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                      立即打开内置图文指南，亲手体验批注、圈选提问与闪卡测验
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenGuideDoc();
                  }}
                  className="shrink-0 rounded-full bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-500 active:scale-[0.97] dark:bg-indigo-500 dark:hover:bg-indigo-400"
                >
                  立即打开
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 底部步骤指示器与导航按钮 */}
      <div className="flex items-center justify-between border-t border-slate-100 px-6 py-4 dark:border-white/[0.06]">
        <div className="flex items-center gap-1.5" aria-label="引导进度">
          {Array.from({ length: TOTAL_STEPS }).map((_, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={`切换到第 ${idx + 1} 步`}
              className={`h-1.5 rounded-full transition-all duration-200 ${
                idx === step
                  ? 'w-5 bg-slate-900 dark:bg-white'
                  : 'w-1.5 bg-slate-300 hover:bg-slate-400 dark:bg-white/20 dark:hover:bg-white/35'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center gap-2">
          {step === 0 ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-3.5 py-2 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/[0.06]"
            >
              跳过
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="rounded-full px-3.5 py-2 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/[0.06]"
            >
              上一步
            </button>
          )}

          {step < TOTAL_STEPS - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(TOTAL_STEPS - 1, s + 1))}
              className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
            >
              下一步
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
            >
              进入书库
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function FeatureRow({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-slate-200/75 bg-slate-50/70 p-3.5 dark:border-white/[0.07] dark:bg-white/[0.03]">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-xs ring-1 ring-slate-200/70 dark:bg-white/[0.08] dark:text-slate-200 dark:ring-white/10">
        {icon}
      </span>
      <div className="min-w-0">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          {desc}
        </p>
      </div>
    </div>
  );
}
