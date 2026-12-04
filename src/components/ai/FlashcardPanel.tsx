import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { StudyCard } from '../../types/database';
import {
  deleteCardsBySet,
  getCardSets,
  importCards,
  updateCard,
  type CardSet,
} from '../../db/cardRepo';
import {
  generateCardSet,
  isCardGenerationRunning,
  stopCardGeneration,
  subscribeCardGeneration,
} from '../../lib/ai/cardGenerator';
import { generateId } from '../../lib/id';
import {
  exportCardsJson,
  exportCardsMarkdown,
  parseCardImport,
} from '../../lib/pdf/cardExport';
import {
  IconBookOpen,
  IconCheck,
  IconDownload,
  IconFileText,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconX,
} from '../common/Icons';

interface FlashcardPanelProps {
  docId: string;
  docName: string;
  open: boolean;
  onClose: () => void;
  /** 是否已做全本解读:未做时生成走原文退路,按钮下方给提示 */
  hasAnalysis: boolean;
  apiConfigured: boolean;
  onOpenSettings: () => void;
  /** 错题回顾跳到原文页 */
  onJumpToPage: (page: number) => void;
}

type Mode = 'list' | 'study' | 'quiz' | 'result';

const KIND_LABEL: Record<StudyCard['kind'], string> = {
  flashcard: '闪卡',
  choice: '选择',
  judgement: '判断',
};

function countKind(cards: StudyCard[], kind: StudyCard['kind']): number {
  return cards.filter((c) => c.kind === kind).length;
}

function reviewedCount(cards: StudyCard[]): number {
  return cards.filter((c) => c.knownCount + c.wrongCount > 0).length;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 闪卡/测验面板:按套列出卡片;学习模式翻卡记"记得/忘了";
 * 测验模式即时判分计分;每套可导出 JSON/.md、删除整套。
 * 与批注列表同一位置,二者互斥显示。
 */
export default function FlashcardPanel({
  docId,
  docName,
  open,
  onClose,
  hasAnalysis,
  apiConfigured,
  onOpenSettings,
  onJumpToPage,
}: FlashcardPanelProps) {
  const sets = useLiveQuery(() => getCardSets(docId), [docId]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>('list');
  const [activeSetId, setActiveSetId] = useState<string | null>(null);
  const generating = useSyncExternalStore(
    subscribeCardGeneration,
    () => isCardGenerationRunning(docId),
    () => false,
  );
  const [genError, setGenError] = useState('');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  // 学习模式状态
  const [studyBaseOrder, setStudyBaseOrder] = useState<StudyCard[]>([]);
  const [studyCards, setStudyCards] = useState<StudyCard[]>([]);
  const [studyIdx, setStudyIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [shuffleOn, setShuffleOn] = useState(false);
  const [studyDone, setStudyDone] = useState(false);
  const [sessionKnown, setSessionKnown] = useState(0);
  const [sessionWrong, setSessionWrong] = useState(0);
  const [forgottenIds, setForgottenIds] = useState<string[]>([]);

  // 测验模式状态
  const [quizCards, setQuizCards] = useState<StudyCard[]>([]);
  const [quizIdx, setQuizIdx] = useState(0);
  const [picked, setPicked] = useState<number | boolean | null>(null);
  const [score, setScore] = useState(0);
  const [wrongIds, setWrongIds] = useState<string[]>([]);
  const [wrongMarked, setWrongMarked] = useState(false);

  const activeSet = useMemo(
    () => sets?.find((s) => s.setId === activeSetId) ?? null,
    [sets, activeSetId],
  );
  const total = sets?.reduce((n, s) => n + s.cards.length, 0) ?? 0;

  // 切文档时回到列表
  useEffect(() => {
    setMode('list');
    setActiveSetId(null);
    setStudyDone(false);
    setGenError('');
    setImportStatus(null);
  }, [docId]);

  // 学习模式键盘:空格翻卡、左右键上下一张(桌面端顺手,手机端不强制)
  useEffect(() => {
    if (!open || mode !== 'study' || studyDone) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((v) => !v);
      } else if (e.key === 'ArrowRight') {
        setFlipped(false);
        setStudyIdx((i) => Math.min(i + 1, studyCards.length - 1));
      } else if (e.key === 'ArrowLeft') {
        setFlipped(false);
        setStudyIdx((i) => Math.max(i - 1, 0));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mode, studyDone, studyCards.length]);

  if (!open) return null;

  const startStudy = (set: CardSet, onlyForgotten = false) => {
    const pool = set.cards.filter((c) => c.kind === 'flashcard');
    const list = onlyForgotten ? pool.filter((c) => forgottenIds.includes(c.id)) : pool;
    if (list.length === 0) return;
    setStudyBaseOrder(list);
    setStudyCards(shuffleOn ? shuffle(list) : list);
    setStudyIdx(0);
    setFlipped(false);
    setStudyDone(false);
    setSessionKnown(0);
    setSessionWrong(0);
    setForgottenIds([]);
    setActiveSetId(set.setId);
    setMode('study');
  };

  const handleToggleShuffle = (checked: boolean) => {
    setShuffleOn(checked);
    if (mode !== 'study' || studyDone || studyCards.length === 0) return;
    // 保留已完成的前 studyIdx 张,仅对当前及剩余卡片重排或按原序恢复,不丢卡不重复
    const doneSlice = studyCards.slice(0, studyIdx);
    const doneIds = new Set(doneSlice.map((c) => c.id));
    const remainingOrdered = studyBaseOrder.filter((c) => !doneIds.has(c.id));
    const nextRemaining = checked ? shuffle(remainingOrdered) : remainingOrdered;
    setStudyCards([...doneSlice, ...nextRemaining]);
    setFlipped(false);
  };

  const markStudyCard = (known: boolean) => {
    const card = studyCards[studyIdx];
    if (!card) return;
    void updateCard(card.id, {
      knownCount: card.knownCount + (known ? 1 : 0),
      wrongCount: card.wrongCount + (known ? 0 : 1),
      lastReviewedAt: Date.now(),
    }).catch(() => undefined);
    if (known) setSessionKnown((n) => n + 1);
    else {
      setSessionWrong((n) => n + 1);
      setForgottenIds((ids) => [...ids, card.id]);
    }
    setFlipped(false);
    if (studyIdx + 1 >= studyCards.length) setStudyDone(true);
    else setStudyIdx((i) => i + 1);
  };

  const startQuiz = (set: CardSet) => {
    const list = set.cards.filter((c) => c.kind === 'choice' || c.kind === 'judgement');
    if (list.length === 0) return;
    setQuizCards(list);
    setQuizIdx(0);
    setPicked(null);
    setScore(0);
    setWrongIds([]);
    setWrongMarked(false);
    setActiveSetId(set.setId);
    setMode('quiz');
  };

  const pickAnswer = (value: number | boolean) => {
    if (picked !== null) return;
    const card = quizCards[quizIdx];
    if (!card) return;
    const correct =
      card.kind === 'choice' ? value === card.answerIndex : value === card.answerBool;
    setPicked(value);
    if (correct) setScore((s) => s + 1);
    else setWrongIds((ids) => [...ids, card.id]);
  };

  const finishQuiz = () => setMode('result');

  const markWrongCards = () => {
    const wrong = quizCards.filter((c) => wrongIds.includes(c.id));
    void Promise.all(
      wrong.map((c) =>
        updateCard(c.id, { wrongCount: c.wrongCount + 1, lastReviewedAt: Date.now() }),
      ),
    ).catch(() => undefined);
    setWrongMarked(true);
  };

  const handleGenerate = async () => {
    if (!apiConfigured) {
      onOpenSettings();
      return;
    }
    setGenError('');
    setImportStatus(null);
    try {
      const result = await generateCardSet(docId);
      setImportStatus(
        `生成完成:${result.setName}新增 ${result.flashcards} 张闪卡、${result.choices} 道选择、${result.judgements} 道判断` +
          (result.skipped > 0 ? `,跳过 ${result.skipped} 张非法卡` : ''),
      );
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setImportStatus('已取消本次生成');
      } else {
        setGenError(e instanceof Error ? e.message : '生成失败,请重试');
      }
    }
  };

  const handleImportFile = async (file: File) => {
    setImportStatus(null);
    try {
      const text = await file.text();
      const result = parseCardImport(text, docId);
      if (result.error) {
        setImportStatus(`导入失败:${result.error}`);
        return;
      }
      // 同名/同 setId 套已存在时不合并:按原 setId 统一映射为新 setId 并重置卡片 id,套名加"(导入)"另起一套
      const existingSetIds = new Set((sets ?? []).map((s) => s.setId));
      const existingSetNames = new Set((sets ?? []).map((s) => s.setName));
      const setIdRemap = new Map<string, string>();
      const remapped = result.valid.map((c) => {
        const conflict = existingSetIds.has(c.setId) || existingSetNames.has(c.setName);
        if (!conflict) return c;
        let nextSetId = setIdRemap.get(c.setId);
        if (!nextSetId) {
          nextSetId = generateId();
          setIdRemap.set(c.setId, nextSetId);
        }
        return {
          ...c,
          id: generateId(),
          setId: nextSetId,
          setName: `${c.setName}(导入)`,
        };
      });
      const added = await importCards(remapped);
      setImportStatus(
        `导入完成:新增 ${added} 张${result.skipped > 0 ? `,跳过 ${result.skipped} 张` : ''}${
          result.valid.length - added > 0 ? `(${result.valid.length - added} 张已存在)` : ''
        }`,
      );
    } catch {
      setImportStatus('导入失败:无法读取文件');
    }
  };

  const handleDeleteSet = async (setId: string) => {
    await deleteCardsBySet(docId, setId);
    setConfirmDelete(null);
    if (activeSetId === setId) {
      setActiveSetId(null);
      setMode('list');
    }
  };

  const studyCard = studyCards[studyIdx];
  const quizCard = quizCards[quizIdx];
  const quizWrong = quizCards.filter((c) => wrongIds.includes(c.id));

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-label="闪卡与测验">
      <div className="absolute inset-0 bg-slate-950/30" onClick={onClose} aria-hidden="true" />
      <div className="sm-float-enter absolute top-0 right-0 bottom-0 flex w-[min(360px,92vw)] flex-col bg-white pt-[var(--safe-top)] pb-[var(--safe-bottom)] shadow-2xl dark:bg-[#11141c]">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.08]">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            {mode === 'list'
              ? `闪卡与测验${total > 0 ? `(${total})` : ''}`
              : mode === 'study'
                ? `学习 · ${activeSet?.setName ?? ''}`
                : mode === 'quiz'
                  ? `测验 · ${activeSet?.setName ?? ''}`
                  : `成绩 · ${activeSet?.setName ?? ''}`}
          </h2>
          <button
            type="button"
            onClick={() => {
              if (mode === 'list') onClose();
              else setMode('list');
            }}
            aria-label={mode === 'list' ? '关闭闪卡面板' : '返回列表'}
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            {mode === 'list' ? <IconX size={15} /> : <span className="text-xs">‹ 返回</span>}
          </button>
        </div>

        {mode === 'list' && (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200/80 px-4 py-2.5 dark:border-white/[0.08]">
              <button
                type="button"
                onClick={() => void handleGenerate()}
                disabled={generating}
                className="flex items-center gap-1 rounded-full bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-600 disabled:opacity-50"
              >
                <IconBookOpen size={13} />
                {generating ? '生成中…' : apiConfigured ? '生成新一套' : '去配置 API 后生成'}
              </button>
              {generating && (
                <button
                  type="button"
                  onClick={() => stopCardGeneration(docId)}
                  className="rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-100 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09] dark:hover:text-white"
              >
                <IconUpload size={13} />
                导入 JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void handleImportFile(f);
                }}
              />
            </div>

            {!hasAnalysis && (
              <div className="shrink-0 border-b border-slate-200/80 bg-slate-50 px-4 py-2 text-xs text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-400">
                未做全本解读,将按原文生成;先做解读出题更准。
              </div>
            )}
            {genError && (
              <div className="shrink-0 border-b border-slate-200/80 bg-red-50 px-4 py-2 text-xs text-red-600 dark:border-white/[0.08] dark:bg-red-950/40 dark:text-red-300">
                {genError}
              </div>
            )}
            {importStatus && (
              <div className="shrink-0 border-b border-slate-200/80 bg-amber-50 px-4 py-2 text-xs text-amber-700 dark:border-white/[0.08] dark:bg-amber-950/40 dark:text-amber-300">
                {importStatus}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {total === 0 ? (
                <p className="pt-8 text-center text-xs leading-relaxed text-slate-400 dark:text-slate-500">
                  还没有卡片。
                  <br />
                  点「生成新一套」,AI 会按全本解读出一套题:
                  <br />
                  10 张闪卡 + 10 道选择 + 5 道判断。
                </p>
              ) : (
                (sets ?? []).map((set) => (
                  <div
                    key={set.setId}
                    className="mb-3 rounded-xl border border-slate-200/70 bg-slate-50/60 px-3 py-2.5 dark:border-white/[0.07] dark:bg-white/[0.03]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                        {set.setName}
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
                        {formatTime(set.createdAt)}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      闪卡 {countKind(set.cards, 'flashcard')} · 选择{' '}
                      {countKind(set.cards, 'choice')} · 判断{' '}
                      {countKind(set.cards, 'judgement')} · 已复习{' '}
                      {reviewedCount(set.cards)}/{set.cards.length}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={countKind(set.cards, 'flashcard') === 0}
                        onClick={() => startStudy(set)}
                        className="rounded-full bg-indigo-500 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-indigo-600 disabled:opacity-40"
                      >
                        开始学习
                      </button>
                      <button
                        type="button"
                        disabled={
                          countKind(set.cards, 'choice') + countKind(set.cards, 'judgement') === 0
                        }
                        onClick={() => startQuiz(set)}
                        className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09]"
                      >
                        开始测验
                      </button>
                      <button
                        type="button"
                        onClick={() => exportCardsJson(docId, docName, set.cards)}
                        aria-label="导出本套 JSON"
                        title="导出本套 JSON"
                        className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.07] dark:hover:text-slate-200"
                      >
                        <IconDownload size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          exportCardsMarkdown(docId, docName, set.setName, set.cards)
                        }
                        aria-label="导出本套 Markdown"
                        title="导出本套 Markdown"
                        className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.07] dark:hover:text-slate-200"
                      >
                        <IconFileText size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmDelete((v) => (v === set.setId ? null : set.setId))
                        }
                        aria-label="删除整套"
                        title="删除整套"
                        className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                      >
                        <IconTrash size={13} />
                      </button>
                    </div>
                    {confirmDelete === set.setId && (
                      <div className="mt-2 flex items-center gap-2 text-[11px] text-red-600 dark:text-red-300">
                        <span>确定删除整套吗?</span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSet(set.setId)}
                          className="rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-medium text-white"
                        >
                          删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(null)}
                          className="rounded-full border border-slate-200 px-2 py-0.5 text-slate-500 dark:border-white/[0.15] dark:text-slate-300"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {mode === 'study' && studyCard && !studyDone && (
          <div className="flex min-h-0 flex-1 flex-col px-4 py-3">
            <div className="flex shrink-0 items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
              <span>
                第 {studyIdx + 1} / {studyCards.length} 张
              </span>
              <label className="flex cursor-pointer items-center gap-1">
                <input
                  type="checkbox"
                  checked={shuffleOn}
                  onChange={(e) => handleToggleShuffle(e.target.checked)}
                />
                打乱
              </label>
            </div>
            <button
              type="button"
              onClick={() => setFlipped((v) => !v)}
              className="mt-3 flex min-h-0 flex-1 flex-col items-center justify-center rounded-2xl border border-slate-200/70 bg-slate-50/60 px-4 py-6 text-center dark:border-white/[0.07] dark:bg-white/[0.03]"
            >
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                {flipped ? '答案 · 点按翻回' : '问题 · 点按翻卡'}
              </span>
              <span className="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-slate-800 dark:text-slate-100">
                {flipped ? studyCard.back : studyCard.front}
              </span>
              {studyCard.sourcePage && (
                <span className="mt-3 text-[11px] text-slate-400 dark:text-slate-500">
                  出处:第 {studyCard.sourcePage} 页
                </span>
              )}
            </button>
            <div className="mt-3 grid shrink-0 grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => markStudyCard(false)}
                className="rounded-full border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-600 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300"
              >
                忘了
              </button>
              <button
                type="button"
                onClick={() => markStudyCard(true)}
                className="rounded-full bg-emerald-500 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-600"
              >
                记得
              </button>
            </div>
            <p className="mt-2 shrink-0 text-center text-[11px] text-slate-400 dark:text-slate-500">
              桌面端:空格翻卡,← → 换卡
            </p>
          </div>
        )}

        {mode === 'study' && studyDone && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <p className="pt-4 text-center text-sm font-medium text-slate-800 dark:text-slate-100">
              学完了
            </p>
            <p className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">
              共 {studyCards.length} 张 · 记得 {sessionKnown} 张 · 忘了 {sessionWrong} 张
            </p>
            {forgottenIds.length > 0 && (
              <>
                <p className="mt-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                  忘了的卡:
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {studyCards
                    .filter((c) => forgottenIds.includes(c.id))
                    .map((c) => (
                      <li
                        key={c.id}
                        className="rounded-lg border border-slate-200/70 bg-slate-50/60 px-3 py-2 text-xs text-slate-700 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200"
                      >
                        {c.front}
                      </li>
                    ))}
                </ul>
                <button
                  type="button"
                  onClick={() => activeSet && startStudy(activeSet, true)}
                  className="mt-3 flex w-full items-center justify-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09]"
                >
                  <IconRefresh size={13} />
                  只重看忘了的 {forgottenIds.length} 张
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setMode('list')}
              className="mt-3 w-full rounded-full bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-600"
            >
              回到列表
            </button>
          </div>
        )}

        {mode === 'quiz' && quizCard && (
          <div className="flex min-h-0 flex-1 flex-col px-4 py-3">
            <div className="flex shrink-0 items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
              <span>
                第 {quizIdx + 1} / {quizCards.length} 题 · {KIND_LABEL[quizCard.kind]}
              </span>
              <span>
                得分 {score} / {quizCards.length}
              </span>
            </div>
            <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-slate-800 dark:text-slate-100">
              {quizCard.front}
            </p>
            <div className="mt-3 space-y-2 overflow-y-auto">
              {quizCard.kind === 'choice' &&
                (quizCard.options ?? []).map((opt, i) => {
                  const answered = picked !== null;
                  const isAnswer = i === quizCard.answerIndex;
                  const isPicked = picked === i;
                  return (
                    <button
                      key={i}
                      type="button"
                      disabled={answered}
                      onClick={() => pickAnswer(i)}
                      className={`flex w-full items-start gap-2 rounded-xl border px-3 py-2 text-left text-xs leading-relaxed transition-colors ${
                        answered && isAnswer
                          ? 'border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : answered && isPicked
                            ? 'border-red-400 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-950/40 dark:text-red-300'
                            : 'border-slate-200/70 bg-slate-50/60 text-slate-700 hover:border-slate-300 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:border-white/[0.14]'
                      }`}
                    >
                      <span className="shrink-0 font-medium">{'ABCD'[i]}.</span>
                      <span className="flex-1">{opt}</span>
                      {answered && isAnswer && <span className="shrink-0">正确</span>}
                      {answered && isPicked && !isAnswer && (
                        <span className="shrink-0">错误</span>
                      )}
                    </button>
                  );
                })}
              {quizCard.kind === 'judgement' &&
                ([
                  { label: '正确', value: true },
                  { label: '错误', value: false },
                ] as const).map((o) => {
                  const answered = picked !== null;
                  const isAnswer = o.value === quizCard.answerBool;
                  const isPicked = picked === o.value;
                  return (
                    <button
                      key={o.label}
                      type="button"
                      disabled={answered}
                      onClick={() => pickAnswer(o.value)}
                      className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                        answered && isAnswer
                          ? 'border-emerald-400 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : answered && isPicked
                            ? 'border-red-400 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-950/40 dark:text-red-300'
                            : 'border-slate-200/70 bg-slate-50/60 text-slate-700 hover:border-slate-300 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:border-white/[0.14]'
                      }`}
                    >
                      <span>{o.label}</span>
                      {answered && isAnswer && <span>正确</span>}
                      {answered && isPicked && !isAnswer && <span>错误</span>}
                    </button>
                  );
                })}
            </div>
            {picked !== null && (
              <div className="mt-3 shrink-0 rounded-xl border border-slate-200/70 bg-slate-50/60 px-3 py-2 text-xs leading-relaxed text-slate-600 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-300">
                {quizCard.explanation ? `解析:${quizCard.explanation}` : '本题无解析'}
                {quizCard.sourcePage ? ` (第 ${quizCard.sourcePage} 页)` : ''}
              </div>
            )}
            <div className="mt-3 shrink-0">
              {quizIdx + 1 < quizCards.length ? (
                <button
                  type="button"
                  disabled={picked === null}
                  onClick={() => {
                    setQuizIdx((i) => i + 1);
                    setPicked(null);
                  }}
                  className="w-full rounded-full bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-600 disabled:opacity-40"
                >
                  下一题
                </button>
              ) : (
                <button
                  type="button"
                  disabled={picked === null}
                  onClick={finishQuiz}
                  className="w-full rounded-full bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-600 disabled:opacity-40"
                >
                  看成绩
                </button>
              )}
            </div>
          </div>
        )}

        {mode === 'result' && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <p className="pt-4 text-center text-sm font-medium text-slate-800 dark:text-slate-100">
              得分 {score} / {quizCards.length}
            </p>
            <p className="mt-1 text-center text-xs text-slate-500 dark:text-slate-400">
              正确率
              {quizCards.length > 0 ? Math.round((score / quizCards.length) * 100) : 0}% · 答错{' '}
              {quizWrong.length} 道
            </p>
            {!wrongMarked && quizWrong.length > 0 && (
              <button
                type="button"
                onClick={markWrongCards}
                className="mt-3 flex w-full items-center justify-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/[0.1] dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/[0.09]"
              >
                <IconCheck size={13} />
                把错题记下来(忘了次数 +1)
              </button>
            )}
            {wrongMarked && (
              <p className="mt-3 text-center text-[11px] text-emerald-600 dark:text-emerald-300">
                已记下,下次学习时可重点看
              </p>
            )}
            {quizWrong.length > 0 && (
              <>
                <p className="mt-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                  错题回顾:
                </p>
                <ul className="mt-1.5 space-y-2">
                  {quizWrong.map((c) => (
                    <li
                      key={c.id}
                      className="rounded-xl border border-slate-200/70 bg-slate-50/60 px-3 py-2 dark:border-white/[0.07] dark:bg-white/[0.03]"
                    >
                      <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                        {c.front}
                      </p>
                      <p className="mt-1 text-[11px] leading-relaxed text-emerald-600 dark:text-emerald-300">
                        正确答案:
                        {c.kind === 'choice'
                          ? `${'ABCD'[c.answerIndex ?? 0]}. ${(c.options ?? [])[c.answerIndex ?? 0] ?? ''}`
                          : c.answerBool
                            ? '正确'
                            : '错误'}
                      </p>
                      {c.explanation && (
                        <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          解析:{c.explanation}
                        </p>
                      )}
                      {c.sourcePage && (
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToPage(c.sourcePage as number);
                            onClose();
                          }}
                          className="mt-1 text-[11px] font-medium text-indigo-500 hover:text-indigo-600 dark:text-indigo-400"
                        >
                          回到第 {c.sourcePage} 页 →
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button
              type="button"
              onClick={() => setMode('list')}
              className="mt-4 w-full rounded-full bg-indigo-500 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-600"
            >
              回到列表
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
