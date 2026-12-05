/**
 * 内置「SlideMind 使用指南」PDF 生成与首次启动自动预置模块：
 *  - 使用离线 Canvas 绘制 5 页高分辨率中文图文指南，封装为标准多页 PDF（DCTDecode JPEG）；
 *  - 同步写入 pageTexts 逐页文本，让新用户首次打开即可直接体验全本 AI 解读、圈选提问与闪卡测验；
 *  - 零外部字体包体积开销，100% 离线可用。
 */
import { db } from '../../db/database';
import {
  addDocumentWithFile,
  getDocument,
  putPageTexts,
  type PageTextInput,
} from '../../db/documentRepo';
import { computeFileHash, HASH_ALGORITHM } from '../fileHash';

export const BUILTIN_GUIDE_DOC_ID = 'slidemind-builtin-guide-v1';
export const BUILTIN_GUIDE_DOC_NAME = 'SlideMind 使用指南.pdf';
export const WELCOME_DONE_STORAGE_KEY = 'slidemind.welcomeDone.v1';
export const GUIDE_SEEDED_STORAGE_KEY = 'slidemind.guideSeeded.v1';

export function hasCompletedWelcome(): boolean {
  try {
    return localStorage.getItem(WELCOME_DONE_STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

export function markWelcomeCompleted(): void {
  try {
    localStorage.setItem(WELCOME_DONE_STORAGE_KEY, '1');
  } catch {
    /* ignore */
  }
}

interface GuideCard {
  badge: string;
  title: string;
  body: string;
}

interface GuidePageSpec {
  pageNumber: number;
  tag: string;
  title: string;
  subtitle: string;
  cards: GuideCard[];
  tip: string;
}

const GUIDE_PAGES: GuidePageSpec[] = [
  {
    pageNumber: 1,
    tag: '01 · 快速上手',
    title: '欢迎使用 SlideMind',
    subtitle: '专为平板与移动端打造的 AI 文档精读与分析助手，三步开启高效阅读',
    cards: [
      {
        badge: '第一步',
        title: '导入 PDF 或 Word 文档',
        body: '点击右上角「+」按钮选择本地 .pdf 课件、论文或 .docx 文档；桌面与平板分屏下支持直接把文件拖入书库窗口。',
      },
      {
        badge: '第二步',
        title: '配置你自己的 AI 模型接口',
        body: '点击书库右上角设置图标（或在阅读器右上角「⋯ → 模型与接口设置」），填入 OpenAI 兼容接口的 Base URL、API Key 与模型名，支持一键测试连通性。',
      },
      {
        badge: '第三步',
        title: '沉浸阅读、批注与 AI 协同助读',
        body: '点开任意文档进入阅读器，可使用底部悬浮条做高亮/手写批注或圈选提问，并在顶栏随时打开「闪卡」与「AI 助读」面板。',
      },
    ],
    tip: '隐私说明：SlideMind 无需注册账号，你的所有文档、阅读进度与 API 密钥均仅保存在本机浏览器 / App 本地存储中。',
  },
  {
    pageNumber: 2,
    tag: '02 · AI 解读与多文档',
    title: '全本解读与多文档任务',
    subtitle: '从单篇课件速览到跨文档综合复习，大幅提升研读效率',
    cards: [
      {
        badge: '全本解读',
        title: '一键提炼摘要、大纲与重难点',
        body: '打开文档后在右侧「全本解读」点击开始，SlideMind 会自动提取每页正文（扫描页自动转图），流式生成结构化笔记与公式渲染。',
      },
      {
        badge: '自定义提示词',
        title: '按场景切换解读风格',
        body: '在「设置 → 全本解读提示词」中内置学术精读、考前速览提纲、极简要点总结三种模板，也支持自由编辑你的专属 System Prompt。',
      },
      {
        badge: '多文档任务',
        title: '长按多选，跨文档对比与出题',
        body: '在书库长按任意文档卡片进入多选模式，勾选多份课件后点击底部「AI 任务」，可同时总结多篇资料、做知识对比或生成复习题。',
      },
    ],
    tip: '小技巧：在全本解读结果中点击带有页码的引用，可直接快速跳转到文档对应页面。',
  },
  {
    pageNumber: 3,
    tag: '03 · 阅读器与圈选',
    title: '圈选提问、手势与护眼体验',
    subtitle: '针对触控屏与手写笔深度打磨的交互细节',
    cards: [
      {
        badge: '框选 / 套索',
        title: '圈出公式、图表或段落直接问 AI',
        body: '点击阅读器底部悬浮工具栏切换到「框选」或「套索」模式，圈选页面任意区域即可截图并附带上下文发给多模态模型解析。',
      },
      {
        badge: '手势与导航',
        title: '丝滑缩放与 PPT 缩略图速览',
        body: '浏览模式下支持双指捏合缩放，点击顶栏百分比可一键适配宽度；点击左上角侧栏按钮可展开页面缩略图或 Word 目录大纲。',
      },
      {
        badge: '护眼与整理',
        title: '「⋯」更多菜单与书库分类夹',
        body: '阅读器右上角「⋯」菜单收纳了深色纸张护眼滤镜（不影响截图原色）、浅/深色主题与模型设置；书库支持分类夹与长按拖拽排序。',
      },
    ],
    tip: '现在就可以试试：点击下方悬浮条的「框选」，圈出本页任意一张卡片向 AI 提问！',
  },
  {
    pageNumber: 4,
    tag: '04 · 批注与闪卡测验',
    title: '批注标记与 AI 闪卡测验',
    subtitle: '边读边画重点、读完一键出题自测，完整覆盖精读与考前复习',
    cards: [
      {
        badge: '高亮 / 墨迹',
        title: '荧光笔、手写画笔与局部橡皮擦',
        body: '点击底部悬浮条切换到「高亮」「画笔」或「橡皮擦」（PDF 与 Word 均支持）；浏览模式下点按已有批注可修改颜色、添加文字笔记或删除。',
      },
      {
        badge: '批注管理',
        title: '按页跳转与 JSON / Markdown 导出',
        body: '点击顶栏「批注」按钮展开全本批注列表，点按条目可快速定位并高亮对应页面；支持导出 JSON 备份、Markdown 笔记及重新导入恢复。',
      },
      {
        badge: '闪卡 & 测验',
        title: '一键生成闪卡、选择题与判断题',
        body: '点击顶栏「闪卡」按全本解读（或原文）生成一套复习题，支持翻卡学习（空格翻卡 / 方向键切卡）、即时判分、错题回跳原文页及导出备份。',
      },
    ],
    tip: '现在就可以试试：点击顶栏「闪卡」用本指南生成一套体验题，或用底部画笔在本页做个批注！',
  },
  {
    pageNumber: 5,
    tag: '05 · 思考强度配置',
    title: '模型厂商与思考强度三层策略',
    subtitle: '灵活适配主流推理模型与各类中转网关，兼容更省心',
    cards: [
      {
        badge: '第 1 层 · 手动选厂商',
        title: '支持五大主流厂商协议',
        body: '在「设置 → 模型与接口」中可手动指定 DeepSeek、Qwen、GLM、Kimi、OpenAI 兼容协议，并按需调节关闭 / 低 / 中 / 高思考强度。',
      },
      {
        badge: '第 2 层 · 模型名自动匹配',
        title: 'OpenAI 兼容模式自动识别协议',
        body: '选择「OpenAI 兼容」可自由填写中转站或自建网关地址，系统会按模型名模糊匹配厂商协议；未知自定义模型默认不发送额外思考参数。',
      },
      {
        badge: '第 3 层 · 自定义 JSON 透传',
        title: '自定义参数透传 + 400 自动降级',
        body: '展开「自定义 JSON 参数透传」可直接传入任意 JSON 对象合并到请求体。若接口不支持思考参数报 HTTP 400，会自动去掉参数重试。',
      },
    ],
    tip: '提示：如果你不小心删除了这份使用指南，随时可以在书库空状态或欢迎引导中一键重新导入。',
  },
];

const PAGE_W_PT = 595;
const PAGE_H_PT = 842;
const CANVAS_W = 1190;
const CANVAS_H = 1684;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  let current = '';
  for (const ch of text) {
    if (ch === '\n') {
      lines.push(current);
      current = '';
      continue;
    }
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

const FONT_FAMILY =
  "'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', system-ui, -apple-system, sans-serif";

function renderGuidePageCanvas(spec: GuidePageSpec, totalPages: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化 Canvas 渲染使用指南');

  // 纸张纯白底色
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // 顶部精致渐变装饰条
  const barGrad = ctx.createLinearGradient(0, 0, CANVAS_W, 0);
  barGrad.addColorStop(0, '#0f172a');
  barGrad.addColorStop(0.55, '#334155');
  barGrad.addColorStop(1, '#4f46e5');
  ctx.fillStyle = barGrad;
  ctx.fillRect(0, 0, CANVAS_W, 14);

  const marginX = 96;
  const contentW = CANVAS_W - marginX * 2;

  // 顶部标签胶囊
  ctx.font = `600 26px ${FONT_FAMILY}`;
  const tagText = spec.tag;
  const tagW = Math.max(210, ctx.measureText(tagText).width + 48);
  drawRoundedRect(ctx, marginX, 88, tagW, 50, 25);
  ctx.fillStyle = '#eef2ff';
  ctx.fill();
  ctx.fillStyle = '#4338ca';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, marginX + 24, 114);

  // 右上角品牌水印
  ctx.font = `600 26px ${FONT_FAMILY}`;
  ctx.fillStyle = '#94a3b8';
  const brandLabel = 'SlideMind 使用指南';
  const brandW = ctx.measureText(brandLabel).width;
  ctx.fillText(brandLabel, CANVAS_W - marginX - brandW, 114);

  // 主标题
  ctx.textBaseline = 'top';
  ctx.font = `700 60px ${FONT_FAMILY}`;
  ctx.fillStyle = '#0f172a';
  ctx.fillText(spec.title, marginX, 174);

  // 副标题
  ctx.font = `400 28px ${FONT_FAMILY}`;
  ctx.fillStyle = '#64748b';
  const subtitleLines = wrapCanvasLines(ctx, spec.subtitle, contentW);
  let cursorY = 258;
  for (const line of subtitleLines) {
    ctx.fillText(line, marginX, cursorY);
    cursorY += 42;
  }

  // 分隔线
  cursorY += 22;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(marginX, cursorY, contentW, 2);
  cursorY += 46;

  // 3 张说明卡片
  const cardGap = 32;
  for (const card of spec.cards) {
    ctx.font = `400 27px ${FONT_FAMILY}`;
    const bodyLines = wrapCanvasLines(ctx, card.body, contentW - 76);
    const cardH = 148 + bodyLines.length * 42;

    drawRoundedRect(ctx, marginX, cursorY, contentW, cardH, 28);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 卡片徽章
    ctx.font = `600 22px ${FONT_FAMILY}`;
    const badgeW = ctx.measureText(card.badge).width + 34;
    drawRoundedRect(ctx, marginX + 38, cursorY + 32, badgeW, 38, 19);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(card.badge, marginX + 55, cursorY + 52);

    // 卡片标题
    ctx.textBaseline = 'top';
    ctx.font = `700 34px ${FONT_FAMILY}`;
    ctx.fillStyle = '#0f172a';
    ctx.fillText(card.title, marginX + 38, cursorY + 86);

    // 卡片正文
    ctx.font = `400 27px ${FONT_FAMILY}`;
    ctx.fillStyle = '#475569';
    let bodyY = cursorY + 138;
    for (const line of bodyLines) {
      ctx.fillText(line, marginX + 38, bodyY);
      bodyY += 42;
    }

    cursorY += cardH + cardGap;
  }

  // 底部提示框
  ctx.font = `500 25px ${FONT_FAMILY}`;
  const tipLines = wrapCanvasLines(ctx, spec.tip, contentW - 76);
  const tipH = 56 + tipLines.length * 38;
  const tipY = Math.min(CANVAS_H - 124 - tipH, Math.max(cursorY + 12, CANVAS_H - 280));
  drawRoundedRect(ctx, marginX, tipY, contentW, tipH, 24);
  ctx.fillStyle = '#f1f5f9';
  ctx.fill();
  ctx.fillStyle = '#334155';
  ctx.textBaseline = 'top';
  let ty = tipY + 28;
  for (const line of tipLines) {
    ctx.fillText(line, marginX + 38, ty);
    ty += 38;
  }

  // 页脚页码
  ctx.font = `500 24px ${FONT_FAMILY}`;
  ctx.fillStyle = '#94a3b8';
  const footer = `第 ${spec.pageNumber} / ${totalPages} 页`;
  const fw = ctx.measureText(footer).width;
  ctx.fillText(footer, (CANVAS_W - fw) / 2, CANVAS_H - 68);

  return canvas;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

/** 将多页 JPEG 二进制数组封装为严格合法的 PDF 1.4 Blob */
function buildPdfFromJpegs(jpegs: Uint8Array[]): Blob {
  const pageCount = jpegs.length;
  // 对象编号：1=Catalog, 2=Pages, 每页占 3 个对象：[pageObj, imageObj, contentObj]
  const totalObjs = 2 + pageCount * 3;
  const pageObjNums: number[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    pageObjNums.push(3 + i * 3);
  }

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (s: string) => push(asciiBytes(s));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const offsets: number[] = new Array(totalObjs + 1).fill(0);

  // 1: Catalog
  offsets[1] = offset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  offsets[2] = offset;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`,
  );

  for (let i = 0; i < pageCount; i += 1) {
    const pageNum = 3 + i * 3;
    const imgNum = pageNum + 1;
    const contentNum = pageNum + 2;
    const jpeg = jpegs[i];
    const streamCmd = `q ${PAGE_W_PT} 0 0 ${PAGE_H_PT} 0 0 cm /Im0 Do Q`;

    offsets[pageNum] = offset;
    pushStr(
      `${pageNum} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W_PT} ${PAGE_H_PT}] ` +
        `/Resources << /XObject << /Im0 ${imgNum} 0 R >> >> /Contents ${contentNum} 0 R >>\n` +
        `endobj\n`,
    );

    offsets[imgNum] = offset;
    pushStr(
      `${imgNum} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${CANVAS_W} /Height ${CANVAS_H} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\n` +
        `stream\n`,
    );
    push(jpeg);
    pushStr('\nendstream\nendobj\n');

    offsets[contentNum] = offset;
    pushStr(
      `${contentNum} 0 obj\n` +
        `<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}\nendstream\nendobj\n`,
    );
  }

  const xrefOffset = offset;
  pushStr(`xref\n0 ${totalObjs + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i <= totalObjs; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

function makeThumbnailFromCanvas(source: HTMLCanvasElement, targetWidth = 360): string {
  const thumb = document.createElement('canvas');
  const ratio = targetWidth / source.width;
  thumb.width = targetWidth;
  thumb.height = Math.round(source.height * ratio);
  const ctx = thumb.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, thumb.width, thumb.height);
  ctx.drawImage(source, 0, 0, thumb.width, thumb.height);
  const dataUrl = thumb.toDataURL('image/jpeg', 0.82);
  thumb.width = 0;
  thumb.height = 0;
  return dataUrl;
}

function buildGuidePageTexts(): PageTextInput[] {
  return GUIDE_PAGES.map((p) => ({
    page: p.pageNumber,
    text: [
      `${p.tag} ${p.title}`,
      p.subtitle,
      ...p.cards.map((c) => `【${c.badge}】${c.title}：${c.body}`),
      p.tip,
    ].join('\n\n'),
  }));
}

let inFlightEnsure: Promise<string> | null = null;

/**
 * 确保内置「SlideMind 使用指南.pdf」存在于书库中，返回其 docId。
 * 支持并发调用去重，且用户删除后再次点击可重新生成导入。
 */
export async function ensureBuiltinGuideDoc(): Promise<string> {
  const existing = await getDocument(BUILTIN_GUIDE_DOC_ID);
  if (existing && existing.pageCount === GUIDE_PAGES.length) return existing.id;

  if (inFlightEnsure) return inFlightEnsure;

  inFlightEnsure = (async () => {
    const again = await getDocument(BUILTIN_GUIDE_DOC_ID);
    if (again && again.pageCount === GUIDE_PAGES.length) return again.id;

    const jpegs: Uint8Array[] = [];
    let thumbnail = '';

    for (let i = 0; i < GUIDE_PAGES.length; i += 1) {
      const canvas = renderGuidePageCanvas(GUIDE_PAGES[i], GUIDE_PAGES.length);
      if (i === 0) {
        thumbnail = makeThumbnailFromCanvas(canvas, 360);
      }
      const jpegUrl = canvas.toDataURL('image/jpeg', 0.88);
      jpegs.push(dataUrlToBytes(jpegUrl));
      canvas.width = 0;
      canvas.height = 0;
    }

    const blob = buildPdfFromJpegs(jpegs);
    const hash = await computeFileHash(blob);
    if (again) {
      // 旧版 4 页指南原地升级为最新 5 页,保留 docId 与已有批注/卡片
      await db.transaction(
        'rw',
        [db.documents, db.blobs, db.thumbnails, db.snapshots],
        async () => {
          await Promise.all([
            db.documents.update(again.id, {
              size: blob.size,
              pageCount: GUIDE_PAGES.length,
              updatedAt: Date.now(),
              ...(hash
                ? { hash, hashAlgorithm: HASH_ALGORITHM }
                : { hash: undefined, hashAlgorithm: undefined }),
            }),
            db.blobs.put({ docId: again.id, blob }),
            db.thumbnails.put({ docId: again.id, dataUrl: thumbnail }),
            db.snapshots.delete(again.id),
          ]);
        },
      );
      await putPageTexts(again.id, buildGuidePageTexts());
      return again.id;
    }

    const docId = await addDocumentWithFile({
      id: BUILTIN_GUIDE_DOC_ID,
      name: BUILTIN_GUIDE_DOC_NAME,
      size: blob.size,
      pageCount: GUIDE_PAGES.length,
      blob,
      thumbnail,
      fileType: 'pdf',
      ...(hash ? { hash, hashAlgorithm: HASH_ALGORITHM } : {}),
    });

    await putPageTexts(docId, buildGuidePageTexts());
    return docId;
  })();

  try {
    return await inFlightEnsure;
  } finally {
    inFlightEnsure = null;
  }
}

/**
 * 首次启动自动预置一次内置使用指南（通过 localStorage 标记避免用户主动删除后反复重建）。
 */
export async function seedBuiltinGuideIfNeeded(): Promise<string | null> {
  try {
    if (localStorage.getItem(GUIDE_SEEDED_STORAGE_KEY) === '1') {
      // 若书库中仍保留旧版指南,静默原地升级为最新页数;若用户已手动删除则不再重建
      const existing = await getDocument(BUILTIN_GUIDE_DOC_ID);
      if (existing && existing.pageCount !== GUIDE_PAGES.length) {
        return ensureBuiltinGuideDoc();
      }
      return null;
    }
  } catch {
    return null;
  }

  const docId = await ensureBuiltinGuideDoc();
  try {
    localStorage.setItem(GUIDE_SEEDED_STORAGE_KEY, '1');
  } catch {
    /* ignore */
  }
  return docId;
}
