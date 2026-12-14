/**
 * 闪卡生成 JSON 解析 / 校验纯函数测试(第 9 步验收)。
 * 运行: node scripts/card-generator.test.ts (Node >= 22.6,类型擦除直跑,无额外依赖)
 */
import assert from 'node:assert/strict';
import {
  CARD_BATCH_LIMITS,
  extractCardSetJson,
  parseCardSet,
} from '../src/lib/ai/cardSetParse.ts';

let n = 0;
const check = (name: string, fn: () => void) => {
  fn();
  n += 1;
  console.log(`ok ${n} - ${name}`);
};

const DOC = 'doc-1';
const SET = 'set-1';
const NAME = '全本测验 12/4';

check('去围栏:```json 包裹能解析', () => {
  const raw = extractCardSetJson('```json\n{"flashcards": []}\n```');
  assert.deepEqual(raw, { flashcards: [] });
});

check('去思考标签:<think>...</think> + JSON 能解析', () => {
  const raw = extractCardSetJson(
    '<think>\nGenerate exactly 10 flashcards...\n</think>\n\n```json\n{"flashcards": [{"front": "Q", "back": "A"}]}\n```',
  );
  assert.deepEqual(raw, { flashcards: [{ front: 'Q', back: 'A' }] });
});

check('容错:JSON 前后带说明文字仍能提取最外层对象', () => {
  const raw = extractCardSetJson('<think>思考中</think>好的，题目如下：\n{"flashcards": []}\n祝学习顺利！');
  assert.deepEqual(raw, { flashcards: [] });
});

check('非法 JSON 报错并带前 200 字', () => {
  assert.throws(() => extractCardSetJson('不是 json'), /原文前 200 字/);
});

check('三类齐全:各取上限,非法卡跳过计数', () => {
  const { cards, skipped } = parseCardSet(
    {
      flashcards: [
        { front: 'Q1', back: 'A1', sourcePage: 3 },
        { front: 'Q2' },
        { front: '', back: 'A3' },
        { front: 'Q4', back: 'A4', sourcePage: '第 5 页' },
      ],
      choices: [
        { q: 'C1', options: ['a', 'b', 'c', 'd'], answerIndex: 1, explanation: '因为' },
        { q: 'C2', options: ['a', 'b'], answerIndex: 0 },
        { q: 'C3', options: ['a', 'b', 'c', 'd'], answerIndex: 4 },
      ],
      judgements: [
        { q: 'J1', answer: true },
        { q: 'J2', answer: '对' },
      ],
    },
    DOC,
    SET,
    NAME,
  );
  assert.equal(cards.filter((c) => c.kind === 'flashcard').length, 2);
  assert.equal(cards.filter((c) => c.kind === 'choice').length, 1);
  assert.equal(cards.filter((c) => c.kind === 'judgement').length, 1);
  assert.equal(skipped, 5);
  const fc = cards.find((c) => c.kind === 'flashcard' && c.front === 'Q1');
  assert.equal(fc?.sourcePage, 3);
  const fc4 = cards.find((c) => c.kind === 'flashcard' && c.front === 'Q4');
  assert.equal(fc4?.sourcePage, undefined);
  const ch = cards.find((c) => c.kind === 'choice');
  assert.equal(ch?.answerIndex, 1);
  assert.equal(ch?.explanation, '因为');
  assert.equal(cards[0]?.setId, SET);
  assert.equal(cards[0]?.setName, NAME);
});

check('多给截断到上限 10/10/5', () => {
  const many = (k: number) => Array.from({ length: k }, (_, i) => ({ front: `Q${i}`, back: `A${i}` }));
  const { cards } = parseCardSet(
    {
      flashcards: many(12),
      choices: Array.from({ length: 12 }, (_, i) => ({
        q: `C${i}`,
        options: ['a', 'b', 'c', 'd'],
        answerIndex: 0,
      })),
      judgements: Array.from({ length: 8 }, (_, i) => ({ q: `J${i}`, answer: true })),
    },
    DOC,
    SET,
    NAME,
  );
  assert.equal(cards.filter((c) => c.kind === 'flashcard').length, CARD_BATCH_LIMITS.flashcards);
  assert.equal(cards.filter((c) => c.kind === 'choice').length, CARD_BATCH_LIMITS.choices);
  assert.equal(cards.filter((c) => c.kind === 'judgement').length, CARD_BATCH_LIMITS.judgements);
});

check('空对象:0 张卡 0 跳过', () => {
  const { cards, skipped } = parseCardSet({}, DOC, SET, NAME);
  assert.equal(cards.length, 0);
  assert.equal(skipped, 0);
});

console.log(`\n全部通过:${n} 项`);
