/**
 * 批注坐标换算 / 命中测试 / 导入校验纯函数测试(第 10 步验收)。
 * 运行: node scripts/annotation-coords.test.ts (Node >= 22.6,类型擦除直跑,无额外依赖)
 */
import assert from 'node:assert/strict';
import {
  clampPageRect,
  clampPageValue,
  clipSegmentToRect,
  cssToPage,
  distancePointToPolyline,
  distancePointToSegment,
  eraseHighlightRectsBySegment,
  erasePolylineBySegment,
  hitTestAnnotation,
  pageToCss,
  pointInRect,
} from '../src/lib/pdf/coords.ts';
import {
  annotationsToMarkdown,
  buildAnnotationExport,
  parseAnnotationImport,
} from '../src/lib/pdf/annotationExport.ts';
import type { Annotation } from '../src/types/database.ts';

let n = 0;
const check = (name: string, fn: () => void) => {
  fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
};

check('pageToCss/cssToPage 往返换算(0.8/1.2/2.0)', () => {
  const approx = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  for (const scale of [0.8, 1.2, 2.0]) {
    assert.ok(approx(cssToPage(pageToCss(123.45, scale), scale), 123.45));
    assert.ok(approx(pageToCss(100, scale), 100 * scale));
  }
});

check('clampPageValue 与 clampPageRect 钳制边界', () => {
  assert.equal(clampPageValue(-5, 612), 0);
  assert.equal(clampPageValue(700, 612), 612);
  assert.equal(clampPageValue(300, 612), 300);
  assert.deepEqual(clampPageRect({ x: 600, y: 780, w: 50, h: 40 }, 612, 792), {
    x: 600,
    y: 780,
    w: 12,
    h: 12,
  });
});

check('pointInRect 内/外/边界', () => {
  const r = { x: 10, y: 20, w: 100, h: 50 };
  assert.equal(pointInRect({ x: 50, y: 40 }, r), true);
  assert.equal(pointInRect({ x: 10, y: 20 }, r), true);
  assert.equal(pointInRect({ x: 110, y: 70 }, r), true);
  assert.equal(pointInRect({ x: 111, y: 40 }, r), false);
  assert.equal(pointInRect({ x: 50, y: 71 }, r), false);
});

check('distancePointToSegment 点在线上/垂线/端点', () => {
  assert.equal(distancePointToSegment({ x: 5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 0);
  assert.equal(distancePointToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 3);
  assert.equal(distancePointToSegment({ x: 13, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 3);
});

check('distancePointToPolyline 折线最短距离', () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ];
  assert.equal(distancePointToPolyline({ x: 5, y: 4 }, pts), 4);
  assert.equal(distancePointToPolyline({ x: 10, y: 5 }, pts), 0);
  assert.equal(distancePointToPolyline({ x: 12, y: 5 }, pts), 2);
});

const hl = (id: string, rect: { x: number; y: number; w: number; h: number }): Annotation => ({
  id,
  docId: 'd1',
  page: 1,
  type: 'highlight',
  color: '#FACC15',
  rects: [rect],
  pageWidth: 612,
  pageHeight: 792,
  createdAt: 1,
  updatedAt: 1,
});
const ink = (id: string, points: Array<{ x: number; y: number }>): Annotation => ({
  id,
  docId: 'd1',
  page: 1,
  type: 'ink',
  color: '#EF4444',
  points,
  strokeWidth: 2.5,
  pageWidth: 612,
  pageHeight: 792,
  createdAt: 2,
  updatedAt: 2,
});

check('hitTestAnnotation 高亮命中/未命中', () => {
  const list = [hl('a', { x: 10, y: 10, w: 50, h: 20 })];
  assert.equal(hitTestAnnotation(list, { x: 30, y: 20 }, 8)?.id, 'a');
  assert.equal(hitTestAnnotation(list, { x: 100, y: 20 }, 8), null);
});

check('hitTestAnnotation 墨迹阈值 8/scale', () => {
  const list = [
    ink('b', [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]),
  ];
  // scale=2 时阈值 8/2=4 页面单位:距离 3 命中,距离 5 不命中
  assert.equal(hitTestAnnotation(list, { x: 50, y: 3 }, 4)?.id, 'b');
  assert.equal(hitTestAnnotation(list, { x: 50, y: 5 }, 4), null);
});

check('hitTestAnnotation 多条命中取最后绘制的', () => {
  const list = [
    hl('a', { x: 0, y: 0, w: 100, h: 100 }),
    hl('b', { x: 10, y: 10, w: 100, h: 100 }),
  ];
  assert.equal(hitTestAnnotation(list, { x: 50, y: 50 }, 8)?.id, 'b');
});

check('parseAnnotationImport 严格校验空坐标/跨文档/小数页码并去重', () => {
  const payload = buildAnnotationExport('d1', 'test.pdf', [
    hl('ok-hl', { x: 10, y: 10, w: 40, h: 20 }),
    ink('ok-ink', [
      { x: 1, y: 2 },
      { x: 10, y: 20 },
    ]),
  ]);
  const raw = {
    ...payload,
    annotations: [
      ...payload.annotations,
      // 重复 id
      hl('ok-hl', { x: 0, y: 0, w: 10, h: 10 }),
      // 跨文档
      { ...hl('other-doc', { x: 0, y: 0, w: 10, h: 10 }), docId: 'd2' },
      // 空 rects
      { ...hl('empty-rects', { x: 0, y: 0, w: 10, h: 10 }), rects: [] },
      // 负宽高
      hl('neg-rect', { x: 0, y: 0, w: -5, h: 10 }),
      // 只有 1 个点的墨迹
      ink('one-pt-ink', [{ x: 1, y: 1 }]),
      // 非整数页码
      { ...hl('float-page', { x: 0, y: 0, w: 10, h: 10 }), page: 1.5 },
    ],
  };
  const res = parseAnnotationImport(JSON.stringify(raw), 'd1');
  assert.equal(res.error, undefined);
  assert.equal(res.valid.length, 2);
  assert.equal(res.skipped, 6);
});

check('annotationsToMarkdown 按页汇总高亮与墨迹', () => {
  const md = annotationsToMarkdown('demo.pdf', [
    { ...hl('a', { x: 0, y: 0, w: 10, h: 10 }), note: '重点公式' },
    ink('b', [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
    ]),
  ]);
  assert.ok(md.includes('第 1 页（高亮 1 处，墨迹 1 笔）'));
  assert.ok(md.includes('重点公式'));
});

check('erasePolylineBySegment 局部擦断墨迹为两段且不误伤远处笔画', () => {
  const line = [
    { x: 0, y: 50 },
    { x: 100, y: 50 },
  ];
  // 远处擦除不命中
  const miss = erasePolylineBySegment(line, { x: 50, y: 0 }, { x: 50, y: 10 }, 5);
  assert.equal(miss.changed, false);
  // 从中间垂直划过,切成左右两段
  const split = erasePolylineBySegment(line, { x: 50, y: 40 }, { x: 50, y: 60 }, 8);
  assert.equal(split.changed, true);
  assert.equal(split.pieces.length, 2);
  assert.ok(split.pieces[0][split.pieces[0].length - 1].x < 43);
  assert.ok(split.pieces[1][0].x > 57);
  // 大橡皮覆盖整条,完全擦空
  const gone = erasePolylineBySegment(line, { x: 0, y: 50 }, { x: 100, y: 50 }, 10);
  assert.equal(gone.changed, true);
  assert.equal(gone.pieces.length, 0);
});

check('eraseHighlightRectsBySegment 单行高亮局部切开', () => {
  const rects = [{ x: 10, y: 20, w: 100, h: 14 }];
  const res = eraseHighlightRectsBySegment(rects, { x: 60, y: 27 }, { x: 60, y: 27 }, 10);
  assert.equal(res.changed, true);
  assert.equal(res.rects.length, 2);
  assert.equal(res.rects[0].x, 10);
  assert.equal(res.rects[0].w, 40);
  assert.equal(res.rects[1].x, 70);
  assert.equal(res.rects[1].w, 40);
});

check('clipSegmentToRect 跨页边界精确求交与不相交剔除', () => {
  const box = { left: 0, top: 0, right: 100, bottom: 200 };
  // 从第 2 页(y=230)向上穿过底边进入第 1 页(y=150)
  const enter = clipSegmentToRect({ x: 50, y: 230 }, { x: 50, y: 150 }, box);
  assert.deepEqual(enter, { p0: { x: 50, y: 200 }, p1: { x: 50, y: 150 } });
  // 完全在矩形外
  assert.equal(clipSegmentToRect({ x: 50, y: 220 }, { x: 50, y: 250 }, box), null);
  // 完整穿过矩形
  const through = clipSegmentToRect({ x: -20, y: 100 }, { x: 120, y: 100 }, box);
  assert.deepEqual(through, { p0: { x: 0, y: 100 }, p1: { x: 100, y: 100 } });
});

console.log(`\n全部 ${n} 组断言通过`);
