/**
 * Canvas 与 DOM(Word .docx) 区域裁剪(模块 D 核心坐标换算):
 *  - rect 为 CSS 像素(相对目标左上角,来自 SelectionLayer 的指针坐标);
 *  - 套索模式(rect.polygon)会执行真实多边形蒙版裁剪:套索轮廓外部区域全部留白,
 *    仅保留套索圈中的不规则内容,避免周围无关文字/公式干扰多模态模型;
 *  - 输出 JPEG dataURL 后立即清零临时画布尺寸,主动释放移动端显存。
 */

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
  polygon?: Array<{ x: number; y: number }>;
}

/** 在目标画布上下文上应用套索多边形裁剪路径 */
function applyPolygonClip(
  ctx: CanvasRenderingContext2D,
  polygon: Array<{ x: number; y: number }>,
  offsetX: number,
  offsetY: number,
  scaleX: number,
  scaleY: number,
) {
  ctx.beginPath();
  for (let i = 0; i < polygon.length; i += 1) {
    const px = (polygon[i].x - offsetX) * scaleX;
    const py = (polygon[i].y - offsetY) * scaleY;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.clip();
}

/** 从 PDF 渲染画布裁剪选区(支持矩形框选与真实多边形套索蒙版) */
export function cropCanvasRegion(
  canvas: HTMLCanvasElement,
  rect: CropRect,
  maxLongEdge = 2000,
): string {
  if (canvas.clientWidth === 0 || canvas.clientHeight === 0) {
    throw new Error('画布尚未渲染完成,无法裁剪');
  }
  const ratioX = canvas.width / canvas.clientWidth;
  const ratioY = canvas.height / canvas.clientHeight;

  const x1 = Math.max(0, Math.floor(rect.x * ratioX));
  const y1 = Math.max(0, Math.floor(rect.y * ratioY));
  const x2 = Math.min(canvas.width, Math.ceil((rect.x + rect.w) * ratioX));
  const y2 = Math.min(canvas.height, Math.ceil((rect.y + rect.h) * ratioY));
  const sw = x2 - x1;
  const sh = y2 - y1;
  if (sw <= 0 || sh <= 0) throw new Error('裁剪区域无效');

  const longEdge = Math.max(sw, sh);
  const outScale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const outW = Math.max(1, Math.round(sw * outScale));
  const outH = Math.max(1, Math.round(sh * outScale));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  try {
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('无法创建裁剪画布');
    // 填充干净白底(套索外部区域保持纯白,视觉模型更聚焦)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = outScale < 1;

    const hasPolygon = Boolean(rect.polygon && rect.polygon.length >= 3);
    if (hasPolygon && rect.polygon) {
      ctx.save();
      applyPolygonClip(
        ctx,
        rect.polygon,
        x1 / ratioX,
        y1 / ratioY,
        ratioX * outScale,
        ratioY * outScale,
      );
      ctx.drawImage(canvas, x1, y1, sw, sh, 0, 0, outW, outH);
      ctx.restore();
    } else {
      ctx.drawImage(canvas, x1, y1, sw, sh, 0, 0, outW, outH);
    }
    return out.toDataURL('image/jpeg', 0.9);
  } finally {
    out.width = 0;
    out.height = 0;
  }
}

/**
 * 从 Word (.docx) 渲染 DOM 节点裁剪选区:
 *  - 主通道:使用 SVG foreignObject 完整保留排版、表格与内嵌图片,并支持套索多边形蒙版;
 *  - 兜底通道:若个别 WebView 限制 foreignObject 导出,自动将选区内文本重绘至高分白底画布。
 */
export async function cropDomElementRegion(
  el: HTMLElement,
  rect: CropRect,
  maxLongEdge = 2000,
  extraCss = '',
): Promise<string> {
  const elW = el.offsetWidth;
  const elH = el.offsetHeight;
  if (elW === 0 || elH === 0) throw new Error('文档尚未渲染完成,无法裁剪');

  const x1 = Math.max(0, Math.floor(rect.x));
  const y1 = Math.max(0, Math.floor(rect.y));
  const x2 = Math.min(elW, Math.ceil(rect.x + rect.w));
  const y2 = Math.min(elH, Math.ceil(rect.y + rect.h));
  const sw = x2 - x1;
  const sh = y2 - y1;
  if (sw <= 0 || sh <= 0) throw new Error('裁剪区域无效');

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rawW = Math.round(sw * dpr);
  const rawH = Math.round(sh * dpr);
  const longEdge = Math.max(rawW, rawH);
  const outScale = (longEdge > maxLongEdge ? maxLongEdge / longEdge : 1) * dpr;
  const outW = Math.max(1, Math.round(sw * outScale));
  const outH = Math.max(1, Math.round(sh * outScale));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;

  try {
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('无法创建裁剪画布');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const computed = window.getComputedStyle(el);
    const clone = el.cloneNode(true) as HTMLElement;
    clone.style.margin = '0';
    clone.style.width = `${elW}px`;
    clone.style.boxSizing = 'border-box';
    clone.style.background = '#ffffff';
    clone.style.color = '#0f172a';
    clone.style.fontFamily = computed.fontFamily || 'system-ui, -apple-system, sans-serif';
    clone.style.fontSize = computed.fontSize || '15px';
    clone.style.lineHeight = computed.lineHeight || '1.7';
    clone.style.padding = computed.padding || '0';
    clone.style.transform = 'none';
    clone.style.filter = 'none';

    const safeExtraCss = extraCss.replace(/<\/style/gi, '<\\/style');
    const serialized = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}" height="${sh}" viewBox="0 0 ${sw} ${sh}">
      <foreignObject x="${-x1}" y="${-y1}" width="${elW}" height="${elH}">
        <div xmlns="http://www.w3.org/1999/xhtml">
          <style>
            * { box-sizing: border-box; }
            p, li, h1, h2, h3, h4 { margin-top: 0.5em; margin-bottom: 0.5em; }
            h1 { font-size: 1.5em; font-weight: 700; }
            h2 { font-size: 1.25em; font-weight: 700; }
            h3 { font-size: 1.1em; font-weight: 600; }
            table { width: 100%; border-collapse: collapse; margin: 0.8em 0; }
            td, th { border: 1px solid #cbd5e1; padding: 6px 8px; }
            th { background: #f8fafc; font-weight: 600; }
            img { max-width: 100%; height: auto; }
            ${safeExtraCss}
            /* 与 src/index.css 的 docx 舞台美化保持一致:否则克隆会沿用 docx-preview 默认的
               wrapper padding:30px,内容整体下移 30px(约一行),裁剪截到上一行。 */
            .slidemind-docx-stage .slidemind-docx-ooxml-wrapper { background: transparent !important; padding: 0 !important; display: flex; flex-direction: column; align-items: center; gap: 20px; }
            .slidemind-docx-stage section.slidemind-docx-ooxml { margin-bottom: 0 !important; background: #ffffff !important; }
          </style>
          ${serialized}
        </div>
      </foreignObject>
    </svg>`;

    const imgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = imgUrl;
    });

    if (loaded) {
      try {
        if (rect.polygon && rect.polygon.length >= 3) {
          ctx.save();
          applyPolygonClip(ctx, rect.polygon, x1, y1, outScale, outScale);
          ctx.drawImage(loaded, 0, 0, outW, outH);
          ctx.restore();
        } else {
          ctx.drawImage(loaded, 0, 0, outW, outH);
        }
        return out.toDataURL('image/jpeg', 0.9);
      } catch {
        // 个别 WebView 安全策略污染画布时降级到文本渲染兜底
      }
    }

    // 兜底:收集落入选区矩形内的段落文本并绘制到画布(换算为视口缩放后坐标)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    const elRect = el.getBoundingClientRect();
    const visualScaleX = elW > 0 ? elRect.width / elW : 1;
    const visualScaleY = elH > 0 ? elRect.height / elH : 1;
    const selLeft = elRect.left + x1 * visualScaleX;
    const selTop = elRect.top + y1 * visualScaleY;
    const selRight = elRect.left + x2 * visualScaleX;
    const selBottom = elRect.top + y2 * visualScaleY;
    const blocks = Array.from(el.querySelectorAll('h1,h2,h3,h4,p,li,tr'));
    const snippets: string[] = [];
    for (const node of blocks) {
      const r = node.getBoundingClientRect();
      if (r.right >= selLeft && r.left <= selRight && r.bottom >= selTop && r.top <= selBottom) {
        const t = (node.textContent ?? '').trim();
        if (t) snippets.push(t);
      }
    }
    const fallbackText = snippets.join('\n') || (el.textContent ?? '').trim().slice(0, 600);
    ctx.fillStyle = '#0f172a';
    const fontSize = Math.max(14, Math.round(15 * outScale));
    ctx.font = `${fontSize}px system-ui, -apple-system, sans-serif`;
    const pad = Math.round(16 * outScale);
    const maxW = Math.max(40, outW - pad * 2);
    let y = pad + fontSize;
    for (const para of fallbackText.split('\n')) {
      let line = '';
      for (const ch of para) {
        if (ctx.measureText(line + ch).width > maxW && line) {
          ctx.fillText(line, pad, y);
          y += Math.round(fontSize * 1.45);
          line = ch;
          if (y > outH - pad) break;
        } else {
          line += ch;
        }
      }
      if (line && y <= outH - pad) {
        ctx.fillText(line, pad, y);
        y += Math.round(fontSize * 1.55);
      }
      if (y > outH - pad) break;
    }
    return out.toDataURL('image/jpeg', 0.9);
  } finally {
    out.width = 0;
    out.height = 0;
  }
}
