import { useEffect, useMemo, useState, type ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { parseThinkingContent, preprocessMathDelimiters } from '../../lib/markdown';
import { useBackHandler } from '../../lib/backStack';
import { IconCheck, IconCopy, IconMinus, IconPlus, IconX } from '../common/Icons';

interface MarkdownProps {
  children: string;
  /** 可选外部思考过程(来自流式 delta.reasoning_content),将与正文 <think> 合并展示 */
  reasoning?: string;
  /** 是否正处于推理思考阶段(用于展示呼吸提示) */
  isThinking?: boolean;
}

/** 严格 SVG 白名单：仅允许静态矢量图形标签，彻底阻断 script/style/animate/set/foreignObject/image/a 等 XSS 与外链向量 */
const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'lineargradient',
  'radialgradient',
  'stop',
  'marker',
  'clippath',
  'mask',
  'pattern',
  'filter',
  'fegaussianblur',
  'fedropshadow',
  'feoffset',
  'feblend',
  'fecolormatrix',
  'femerge',
  'femergenode',
  'feflood',
  'fecomposite',
]);

const ALLOWED_SVG_ATTRS = new Set([
  'id',
  'class',
  'viewbox',
  'preserveaspectratio',
  'xmlns',
  'xmlns:xlink',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'dx',
  'dy',
  'width',
  'height',
  'd',
  'points',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'opacity',
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'word-spacing',
  'text-decoration',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerwidth',
  'markerheight',
  'markerunits',
  'refx',
  'refy',
  'orient',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'patternunits',
  'patterntransform',
  'clip-path',
  'clip-rule',
  'clippathunits',
  'mask',
  'maskunits',
  'filter',
  'filterunits',
  'stddeviation',
  'in',
  'in2',
  'result',
  'mode',
  'type',
  'values',
  'operator',
  'flood-color',
  'flood-opacity',
  'startoffset',
  'href',
  'xlink:href',
  'style',
  'role',
  'aria-label',
  'aria-hidden',
]);

const LOCAL_FRAGMENT_RE = /^#[A-Za-z_][\w:.-]*$/;

/** 检查属性值是否包含危险协议或非本地 url(...) 引用 */
function isSafeSvgAttrValue(name: string, rawVal: string): boolean {
  const val = rawVal.trim();
  if (name === 'href' || name === 'xlink:href') {
    // 仅允许指向同文档内部 defs/marker/gradient 的 #id 引用，彻底禁止 javascript:/data:/http(s):/空白绕过
    return LOCAL_FRAGMENT_RE.test(val);
  }
  const compact = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    compact.includes('javascript:') ||
    compact.includes('vbscript:') ||
    compact.includes('data:') ||
    compact.includes('@import') ||
    compact.includes('expression(')
  ) {
    return false;
  }
  // 检查所有 url(...)，仅放行 url(#localId)
  const urlMatches = val.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi);
  for (const m of urlMatches) {
    const target = (m[2] ?? '').trim();
    if (!LOCAL_FRAGMENT_RE.test(target)) return false;
  }
  return true;
}

/** 严格白名单清洗 AI 输出的 SVG:阻断脚本/动画/样式注入与一切外部请求,并确保响应式自适应缩放 */
function sanitizeSvg(raw: string): string | null {
  const trimmed = raw.trim();
  const start = trimmed.indexOf('<svg');
  const end = trimmed.lastIndexOf('</svg>');
  if (start < 0 || end < start) return null;
  const candidate = trimmed.slice(start, end + '</svg>'.length);

  try {
    const doc = new DOMParser().parseFromString(candidate, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return null;
    const svg = doc.documentElement;
    if (!svg || svg.tagName.toLowerCase() !== 'svg') return null;

    const walk = (node: Element) => {
      const children = Array.from(node.children);
      for (const child of children) {
        if (!ALLOWED_SVG_TAGS.has(child.tagName.toLowerCase())) {
          child.remove();
        } else {
          walk(child);
        }
      }
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || !ALLOWED_SVG_ATTRS.has(name)) {
          node.removeAttribute(attr.name);
        } else if (!isSafeSvgAttrValue(name, attr.value)) {
          node.removeAttribute(attr.name);
        }
      }
    };
    walk(svg);

    // 若未声明 viewBox 但有数值 width/height,自动补全 viewBox 以便自适应缩放
    if (!svg.getAttribute('viewBox')) {
      const w = Number.parseFloat(svg.getAttribute('width') ?? '');
      const h = Number.parseFloat(svg.getAttribute('height') ?? '');
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      }
    }
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.setAttribute('style', 'width:100%;max-width:100%;height:auto;display:block;');

    return new XMLSerializer().serializeToString(svg);
  } catch {
    return null;
  }
}

function SvgDiagramBlock({ code }: { code: string }) {
  const [showCode, setShowCode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoom, setZoom] = useState(1);

  const safeSvg = useMemo(() => sanitizeSvg(code), [code]);
  const looksIncomplete = !code.includes('</svg>');

  useBackHandler(lightboxOpen, () => setLightboxOpen(false));

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxOpen]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="not-prose my-3 overflow-hidden rounded-2xl border border-slate-200/85 bg-white shadow-2xs dark:border-white/10 dark:bg-[#151821]">
      {/* 顶部操作栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-1.5 text-[11px] dark:border-white/[0.06] dark:bg-white/[0.03]">
        <span className="font-medium text-slate-500 dark:text-slate-400">SVG 图形预览</span>
        <div className="flex items-center gap-1">
          {safeSvg && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setLightboxOpen(true);
              }}
              className="rounded-full px-2 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            >
              放大查看
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="rounded-full px-2 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            {showCode ? '查看图形' : '源码'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
          >
            {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {/* 预览画板(固定白底确保深色模式下黑线图示清晰可读) */}
      {showCode ? (
        <pre className="max-h-72 overflow-auto bg-slate-950 p-3 text-[11.5px] leading-relaxed text-slate-200">
          <code>{code}</code>
        </pre>
      ) : safeSvg ? (
        <div
          onClick={() => {
            setZoom(1);
            setLightboxOpen(true);
          }}
          title="点击全屏放大查看"
          className="cursor-zoom-in overflow-x-auto bg-white p-3"
          dangerouslySetInnerHTML={{ __html: safeSvg }}
        />
      ) : looksIncomplete ? (
        <div className="flex items-center gap-2 bg-white px-4 py-6 text-xs text-slate-400">
          <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
          <span>正在绘制 SVG 图形…</span>
        </div>
      ) : (
        <pre className="max-h-72 overflow-auto bg-slate-950 p-3 text-[11.5px] leading-relaxed text-slate-200">
          <code>{code}</code>
        </pre>
      )}

      {/* 全屏放大灯箱:通过 createPortal 挂载到 document.body,彻底摆脱侧边栏 transform 限制,居中全屏展示并真实缩放 */}
      {lightboxOpen &&
        safeSvg &&
        createPortal(
          <div
            className="sm-backdrop-enter fixed inset-0 z-[100] flex flex-col bg-slate-950/80 px-4 pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))] backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="SVG 图形放大预览"
            onClick={() => setLightboxOpen(false)}
          >
            <div
              className="mx-auto mb-3 flex shrink-0 items-center gap-2 rounded-full border border-white/15 bg-slate-900/95 px-3 py-1.5 text-xs text-white shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-label="缩小"
                onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95"
              >
                <IconMinus size={14} />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="点击重置 100%"
                className="min-w-14 text-center font-medium tabular-nums"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                aria-label="放大"
                onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.25) * 100) / 100))}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95"
              >
                <IconPlus size={14} />
              </button>
              <span className="mx-1 h-4 w-px bg-white/20" />
              <button
                type="button"
                aria-label="关闭预览"
                onClick={() => setLightboxOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95"
              >
                <IconX size={15} />
              </button>
            </div>

            <div
              className="min-h-0 flex-1 overflow-auto overscroll-contain"
              style={{ WebkitOverflowScrolling: 'touch' }}
              onClick={() => setLightboxOpen(false)}
            >
              <div className="flex min-h-full min-w-full w-max items-center justify-center p-4">
                <div
                  className="shrink-0 rounded-2xl bg-white p-6 shadow-2xl"
                  style={{
                    width: `${Math.round(Math.min(820, Math.max(300, window.innerWidth - 64)) * zoom)}px`,
                  }}
                  onClick={(e) => e.stopPropagation()}
                  dangerouslySetInnerHTML={{ __html: safeSvg }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * AI 输出 Markdown 渲染:
 *  - 预处理 \(...\) / \[...\] 数学公式定界符(自动跳过代码块)
 *  - 分离 delta.reasoning_content 与 <think>...</think> 为默认折叠的「思考过程」区域
 *  - remark-gfm:表格/删除线/任务列表
 *  - remark-math + rehype-katex:$行内$ 与 $$独立$$ 公式
 *  - 自动将 ```svg 代码块渲染为可视化 SVG 图形预览(支持全屏放大与源码切换)
 */
export default function Markdown({ children, reasoning = '', isThinking = false }: MarkdownProps) {
  const { thinking, processedAnswer, thinkingActive } = useMemo(() => {
    const parsed = parseThinkingContent(children, reasoning);
    return {
      thinking: parsed.thinking,
      processedAnswer: preprocessMathDelimiters(parsed.answer),
      thinkingActive: isThinking || parsed.isThinkingUnclosed,
    };
  }, [children, reasoning, isThinking]);

  const markdownComponents = useMemo(
    () => ({
      pre({ children: preChildren, ...props }: ComponentPropsWithoutRef<'pre'>) {
        const child = Array.isArray(preChildren) ? preChildren[0] : preChildren;
        if (child && typeof child === 'object' && 'props' in child) {
          const codeProps = child.props as { className?: string; children?: unknown };
          const lang = /language-([^\s]+)/.exec(codeProps.className ?? '')?.[1]?.toLowerCase() ?? '';
          const raw = String(codeProps.children ?? '').replace(/\n$/, '');
          const isSvgBlock =
            lang === 'svg' ||
            ((lang === '' || lang === 'xml' || lang === 'html') &&
              raw.trimStart().startsWith('<svg'));
          if (isSvgBlock) {
            return <SvgDiagramBlock code={raw} />;
          }
        }
        return <pre {...props}>{preChildren}</pre>;
      },
    }),
    [],
  );

  return (
    <div className="space-y-2.5">
      {thinking && (
        <details className="group rounded-xl border border-slate-200/80 bg-slate-100/60 text-xs dark:border-white/[0.08] dark:bg-white/[0.03]">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium text-slate-500 select-none transition-colors hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 [&::-webkit-details-marker]:hidden">
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 transition-transform duration-150 group-open:rotate-90"
              aria-hidden="true"
            >
              <path d="m9 6 6 6-6 6" />
            </svg>
            <span>{thinkingActive ? '思考过程中…' : '思考过程'}</span>
            {thinkingActive && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
            )}
          </summary>
          <div className="border-t border-slate-200/70 px-3 py-2.5 whitespace-pre-wrap leading-relaxed text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
            {thinking}
          </div>
        </details>
      )}

      {processedAnswer && (
        <div className="slidemind-md prose prose-sm prose-slate max-w-none dark:prose-invert">
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex]}
            components={markdownComponents}
          >
            {processedAnswer}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
}
