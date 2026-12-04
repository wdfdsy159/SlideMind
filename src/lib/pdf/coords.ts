import type { Annotation, AnnotationPoint, AnnotationRect } from '../../types/database';

/**
 * 批注坐标换算(纯函数)。
 *
 * 坐标系铁律:批注一律存"基准视口坐标"——pdfjs scale=1 时的 CSS 坐标,左上原点。
 * 不要直接存 PDF 原始用户空间坐标(左下原点,直接保存会造成上下镜像)。
 * 换算只除以/乘以当前 scale,与页面在屏幕上的滚动位置无关。
 */

/** 页面坐标 → 当前缩放下的 CSS 像素 */
export const pageToCss = (value: number, scale: number): number => value * scale;

/** CSS 像素 → 页面坐标 */
export const cssToPage = (value: number, scale: number): number => value / scale;

/** 把页面坐标值钳制到 [0, max] */
export const clampPageValue = (value: number, max: number): number =>
  Math.min(Math.max(0, value), Math.max(0, max));

/** 把页面矩形钳制在 [0, pageWidth] × [0, pageHeight] 范围内 */
export function clampPageRect(
  rect: AnnotationRect,
  pageWidth: number,
  pageHeight: number,
): AnnotationRect {
  const x = clampPageValue(rect.x, pageWidth);
  const y = clampPageValue(rect.y, pageHeight);
  const w = clampPageValue(rect.w, Math.max(0, pageWidth - x));
  const h = clampPageValue(rect.h, Math.max(0, pageHeight - y));
  return { x, y, w, h };
}

/** 点是否落在矩形内(页面坐标) */
export function pointInRect(p: AnnotationPoint, r: AnnotationRect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** 点到线段的距离(页面坐标单位) */
export function distancePointToSegment(
  p: AnnotationPoint,
  a: AnnotationPoint,
  b: AnnotationPoint,
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 点到折线的最短距离(页面坐标单位) */
export function distancePointToPolyline(p: AnnotationPoint, points: AnnotationPoint[]): number {
  if (points.length === 0) return Number.POSITIVE_INFINITY;
  if (points.length === 1) return Math.hypot(p.x - points[0].x, p.y - points[0].y);
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i++) {
    min = Math.min(min, distancePointToSegment(p, points[i], points[i + 1]));
  }
  return min;
}

/**
 * 命中测试(页面坐标):返回被点中的批注,无命中返回 null。
 *  - 高亮:点落在任一矩形内即命中;
 *  - 墨迹:点到折线距离 <= thresholdPage(调用方把 8 CSS px 换算成页面单位 8 / scale 后传入);
 *  - 多条命中时返回最后绘制的那条(视觉最上层)。
 */
export function hitTestAnnotation(
  annotations: Annotation[],
  pointPage: AnnotationPoint,
  thresholdPage: number,
): Annotation | null {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const ann = annotations[i];
    if (ann.type === 'highlight' && ann.rects) {
      if (ann.rects.some((r) => pointInRect(pointPage, r))) return ann;
    } else if (ann.type === 'ink' && ann.points) {
      if (distancePointToPolyline(pointPage, ann.points) <= thresholdPage) return ann;
    }
  }
  return null;
}

/**
 * 局部橡皮擦:用从 e0 拖到 e1、半径为 radiusPage 的胶囊区域擦除一条墨迹折线。
 * 返回 { changed, pieces }:
 *  - changed=false 表示未触碰该笔画(调用方可直接跳过);
 *  - pieces 为擦除后剩余的连续子折线列表(每段至少 2 个点;全部擦完时为 [])。
 */
export function erasePolylineBySegment(
  points: AnnotationPoint[],
  e0: AnnotationPoint,
  e1: AnnotationPoint,
  radiusPage: number,
): { changed: boolean; pieces: AnnotationPoint[][] } {
  if (points.length < 2) return { changed: false, pieces: [] };

  // 1. 快速包围盒裁剪(200+ 笔画拖动时跳过远处笔画)
  const eMinX = Math.min(e0.x, e1.x) - radiusPage;
  const eMaxX = Math.max(e0.x, e1.x) + radiusPage;
  const eMinY = Math.min(e0.y, e1.y) - radiusPage;
  const eMaxY = Math.max(e0.y, e1.y) + radiusPage;
  let pMinX = Number.POSITIVE_INFINITY;
  let pMaxX = Number.NEGATIVE_INFINITY;
  let pMinY = Number.POSITIVE_INFINITY;
  let pMaxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    if (p.x < pMinX) pMinX = p.x;
    if (p.x > pMaxX) pMaxX = p.x;
    if (p.y < pMinY) pMinY = p.y;
    if (p.y > pMaxY) pMaxY = p.y;
  }
  if (pMaxX < eMinX || pMinX > eMaxX || pMaxY < eMinY || pMinY > eMaxY) {
    return { changed: false, pieces: [points] };
  }

  // 2. 对较长线段按步长细密采样,避免快速画出的长直线被橡皮擦漏检或整段切掉
  const maxStep = Math.max(1.5, radiusPage * 0.35);
  const dense: AnnotationPoint[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen > maxStep) {
      const steps = Math.ceil(segLen / maxStep);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    dense.push(b);
  }

  // 3. 过滤落入橡皮擦胶囊内的采样点,按连续存活区间切分为多段
  let anyErased = false;
  const pieces: AnnotationPoint[][] = [];
  let current: AnnotationPoint[] = [];

  for (const pt of dense) {
    if (distancePointToSegment(pt, e0, e1) <= radiusPage) {
      anyErased = true;
      if (current.length >= 2) {
        pieces.push(current);
      }
      current = [];
    } else {
      current.push(pt);
    }
  }
  if (current.length >= 2) {
    pieces.push(current);
  }

  if (!anyErased) {
    return { changed: false, pieces: [points] };
  }
  return { changed: true, pieces };
}

/** 点到矩形的最短距离(点在矩形内返回 0) */
function distancePointToRect(p: AnnotationPoint, r: AnnotationRect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
  return Math.hypot(dx, dy);
}

/**
 * 局部橡皮擦作用于高亮矩形:
 *  - 单行/较窄的高亮条(高度 <= 半径*2.4):按橡皮擦水平覆盖区间局部切开,指哪擦哪;
 *  - 大块多行高亮框:被橡皮擦触碰时整块擦除。
 */
export function eraseHighlightRectsBySegment(
  rects: AnnotationRect[],
  e0: AnnotationPoint,
  e1: AnnotationPoint,
  radiusPage: number,
): { changed: boolean; rects: AnnotationRect[] } {
  const eMinX = Math.min(e0.x, e1.x) - radiusPage;
  const eMaxX = Math.max(e0.x, e1.x) + radiusPage;
  const eMinY = Math.min(e0.y, e1.y) - radiusPage;
  const eMaxY = Math.max(e0.y, e1.y) + radiusPage;

  let changed = false;
  const nextRects: AnnotationRect[] = [];

  for (const r of rects) {
    // 包围盒不相交则跳过
    if (r.x + r.w < eMinX || r.x > eMaxX || r.y + r.h < eMinY || r.y > eMaxY) {
      nextRects.push(r);
      continue;
    }
    // 采样检查线段是否确实接触该矩形
    const steps = Math.max(1, Math.ceil(Math.hypot(e1.x - e0.x, e1.y - e0.y) / Math.max(2, radiusPage * 0.5)));
    let hit = false;
    let cutMinX = Number.POSITIVE_INFINITY;
    let cutMaxX = Number.NEGATIVE_INFINITY;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const pt = { x: e0.x + (e1.x - e0.x) * t, y: e0.y + (e1.y - e0.y) * t };
      if (distancePointToRect(pt, r) <= radiusPage) {
        hit = true;
        cutMinX = Math.min(cutMinX, pt.x - radiusPage);
        cutMaxX = Math.max(cutMaxX, pt.x + radiusPage);
      }
    }
    if (!hit) {
      nextRects.push(r);
      continue;
    }

    changed = true;
    // 较矮的高亮条支持横向局部擦除;大块区域整块移除
    if (r.h <= radiusPage * 2.4) {
      const leftW = cutMinX - r.x;
      if (leftW >= 2) {
        nextRects.push({ x: r.x, y: r.y, w: leftW, h: r.h });
      }
      const rightStart = cutMaxX;
      const rightW = r.x + r.w - rightStart;
      if (rightW >= 2) {
        nextRects.push({ x: rightStart, y: r.y, w: rightW, h: r.h });
      }
    }
  }

  return { changed, rects: nextRects };
}

export interface ClipBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Liang-Barsky 线段与矩形求交裁剪(用于跨页手写时精确计算进出页边界的交点)。
 * 若线段 a → b 与矩形 box 不相交返回 null;
 * 否则返回落在矩形内部的子线段 { p0, p1 }。
 */
export function clipSegmentToRect(
  a: AnnotationPoint,
  b: AnnotationPoint,
  box: ClipBox,
): { p0: AnnotationPoint; p1: AnnotationPoint } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  if (
    !clip(-dx, a.x - box.left) ||
    !clip(dx, box.right - a.x) ||
    !clip(-dy, a.y - box.top) ||
    !clip(dy, box.bottom - a.y)
  ) {
    return null;
  }

  return {
    p0: { x: a.x + t0 * dx, y: a.y + t0 * dy },
    p1: { x: a.x + t1 * dx, y: a.y + t1 * dy },
  };
}
