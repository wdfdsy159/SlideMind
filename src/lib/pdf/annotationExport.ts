import type { Annotation, AnnotationPoint, AnnotationRect } from '../../types/database';

/** 批注 JSON 备份文件结构(带 schema 版本与校验字段) */
export interface AnnotationExportFile {
  schemaVersion: 1;
  exportedAt: number;
  docId: string;
  docName?: string;
  annotations: Annotation[];
}

/** 导出文件名用的日期戳(YYYYMMDD-HHmm) */
function fileDateStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'document';
}

/** 组装 JSON 备份对象 */
export function buildAnnotationExport(
  docId: string,
  docName: string,
  annotations: Annotation[],
): AnnotationExportFile {
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    docId,
    docName,
    annotations: [...annotations].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt),
  };
}

/** 导出 JSON 备份(浏览器下载) */
export function exportAnnotationsJson(
  docId: string,
  docName: string,
  annotations: Annotation[],
): void {
  const file = buildAnnotationExport(docId, docName, annotations);
  downloadTextFile(
    `批注-${safeFileName(docName)}-${fileDateStamp()}.json`,
    JSON.stringify(file, null, 2),
    'application/json',
  );
}

const TYPE_LABEL: Record<Annotation['type'], string> = {
  highlight: '高亮',
  ink: '墨迹',
};

/** 生成 Markdown 导出文本:按页列出页码、类型、颜色、笔记、墨迹条数 */
export function annotationsToMarkdown(
  docName: string,
  annotations: Annotation[],
): string {
  const lines: string[] = [`# 批注 — ${docName}`, ''];
  const byPage = new Map<number, Annotation[]>();
  for (const a of annotations) {
    const list = byPage.get(a.page);
    if (list) list.push(a);
    else byPage.set(a.page, [a]);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  if (pages.length === 0) {
    lines.push('（暂无批注）');
    return lines.join('\n');
  }
  for (const page of pages) {
    const list = byPage.get(page)!;
    const hlCount = list.filter((a) => a.type === 'highlight').length;
    const inkCount = list.filter((a) => a.type === 'ink').length;
    lines.push(`## 第 ${page} 页（高亮 ${hlCount} 处，墨迹 ${inkCount} 笔）`, '');
    for (const a of list) {
      const note = a.note?.trim() ? ` — ${a.note.trim()}` : '';
      lines.push(`- ${TYPE_LABEL[a.type]} · 颜色 ${a.color}${note}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** 导出 Markdown(浏览器下载) */
export function exportAnnotationsMarkdown(
  docName: string,
  annotations: Annotation[],
): void {
  downloadTextFile(
    `批注-${safeFileName(docName)}-${fileDateStamp()}.md`,
    annotationsToMarkdown(docName, annotations),
    'text/markdown',
  );
}

export interface ImportResult {
  /** 校验通过、可导入的记录(已按白名单字段清洗) */
  valid: Annotation[];
  /** 非法/不属于本文档而跳过的记录数 */
  skipped: number;
  /** 文件级错误(解析失败或结构不对时返回,valid 为空) */
  error?: string;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPositiveNumber = (v: unknown): v is number => isFiniteNumber(v) && v > 0;

/**
 * 校验并清洗导入文件:v1 只支持单文档导入导出。
 *  - schemaVersion 为 1(缺失时视为 1,非 1 拒绝);
 *  - docId 与目标文档不一致的记录跳过;
 *  - 校验页码为正整数、页面尺寸为正数、highlight 至少 1 个正尺寸矩形、ink 至少 2 个采样点;
 *  - 同一文件内按 id 去重(保留第一条),并只保留白名单字段防止脏数据落库。
 */
export function parseAnnotationImport(text: string, docId: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { valid: [], skipped: 0, error: '不是合法的 JSON 文件' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: [], skipped: 0, error: '文件结构不正确' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    return { valid: [], skipped: 0, error: '不支持的备份版本(需要 schemaVersion 1)' };
  }
  if (!Array.isArray(obj.annotations)) {
    return { valid: [], skipped: 0, error: '文件中没有 annotations 列表' };
  }
  const valid: Annotation[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const raw of obj.annotations as unknown[]) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const r = raw as Record<string, unknown>;
    if (
      typeof r.id !== 'string' ||
      r.id.length === 0 ||
      seen.has(r.id) ||
      r.docId !== docId ||
      !isFiniteNumber(r.page) ||
      !Number.isInteger(r.page) ||
      r.page < 1 ||
      (r.type !== 'highlight' && r.type !== 'ink') ||
      typeof r.color !== 'string' ||
      r.color.trim().length === 0 ||
      !isPositiveNumber(r.pageWidth) ||
      !isPositiveNumber(r.pageHeight) ||
      !isFiniteNumber(r.createdAt) ||
      !isFiniteNumber(r.updatedAt)
    ) {
      skipped += 1;
      continue;
    }

    const base: Annotation = {
      id: r.id,
      docId,
      page: r.page,
      type: r.type,
      color: r.color.trim(),
      pageWidth: r.pageWidth,
      pageHeight: r.pageHeight,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      ...(typeof r.note === 'string' && r.note.length > 0 ? { note: r.note } : {}),
    };

    if (r.type === 'ink') {
      if (!Array.isArray(r.points) || r.points.length < 2) {
        skipped += 1;
        continue;
      }
      const points: AnnotationPoint[] = [];
      let ptsOk = true;
      for (const p of r.points as unknown[]) {
        if (
          !p ||
          typeof p !== 'object' ||
          !isFiniteNumber((p as Record<string, unknown>).x) ||
          !isFiniteNumber((p as Record<string, unknown>).y)
        ) {
          ptsOk = false;
          break;
        }
        points.push({
          x: (p as Record<string, number>).x,
          y: (p as Record<string, number>).y,
        });
      }
      if (!ptsOk) {
        skipped += 1;
        continue;
      }
      base.points = points;
      if (isPositiveNumber(r.strokeWidth)) {
        base.strokeWidth = r.strokeWidth;
      }
    } else {
      if (!Array.isArray(r.rects) || r.rects.length < 1) {
        skipped += 1;
        continue;
      }
      const rects: AnnotationRect[] = [];
      let rectsOk = true;
      for (const q of r.rects as unknown[]) {
        if (
          !q ||
          typeof q !== 'object' ||
          !isFiniteNumber((q as Record<string, unknown>).x) ||
          !isFiniteNumber((q as Record<string, unknown>).y) ||
          !isPositiveNumber((q as Record<string, unknown>).w) ||
          !isPositiveNumber((q as Record<string, unknown>).h)
        ) {
          rectsOk = false;
          break;
        }
        const rq = q as Record<string, number>;
        rects.push({ x: rq.x, y: rq.y, w: rq.w, h: rq.h });
      }
      if (!rectsOk) {
        skipped += 1;
        continue;
      }
      base.rects = rects;
    }

    seen.add(r.id);
    valid.push(base);
  }
  return { valid, skipped };
}
