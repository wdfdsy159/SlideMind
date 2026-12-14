import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import SettingsModal from './components/settings/SettingsModal';
import LibraryView from './components/library/LibraryView';
import WelcomeModal from './components/onboarding/WelcomeModal';
import Modal from './components/common/Modal';
import PasswordDialog from './components/common/PasswordDialog';
import {
  IconBookOpen,
  IconBrand,
  IconMoon,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSun,
  IconUpload,
  IconX,
} from './components/common/Icons';
import { isApiConfigComplete, loadApiConfig } from './lib/api/config';
import { isDocxFile } from './lib/docx/isDocx';
import { isPptxFile } from './lib/pptx/isPptx';
import { dispatchBackStack } from './lib/backStack';
import {
  ensureBuiltinGuideDoc,
  hasCompletedWelcome,
  markWelcomeCompleted,
  seedBuiltinGuideIfNeeded,
} from './lib/onboarding/guideDoc';
import {
  findDocumentByHash,
  getDocument,
  prewarmPageSnapshots,
} from './db/documentRepo';
import { computeFileHash } from './lib/fileHash';
import { formatDateTime } from './lib/format';
import type { DocumentRecord } from './types/database';
import { useTheme } from './hooks/useTheme';
import { useAnimatedPresence } from './hooks/useAnimatedPresence';

const loadReaderView = () => import('./components/reader/ReaderView');
const ReaderView = lazy(loadReaderView);

type ReaderPhase = 'closed' | 'entering-start' | 'entering' | 'open' | 'exiting';
type DuplicateAction = 'open' | 'import' | 'cancel';

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 根据点击的卡片位置计算从卡片中心放大到全屏的纯 GPU FLIP 变换 */
function computeCardTransform(rect: RectBox | null): string {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return 'translate3d(0, 18px, 0) scale(0.92)';
  }
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const cardCenterX = rect.left + rect.width / 2;
  const cardCenterY = rect.top + rect.height / 2;
  const tx = Math.round(cardCenterX - vw / 2);
  const ty = Math.round(cardCenterY - vh / 2);
  const scale = Math.max(0.18, Math.min(0.85, Math.min(rect.width / vw, rect.height / vh)));
  return `translate3d(${tx}px, ${ty}px, 0) scale(${scale.toFixed(4)})`;
}

/**
 * 根组件:极简书库 ⇆ 沉浸分栏阅读器。
 *  - 书库常驻不卸载:返回书库 0ms 秒开、保留滚动位置;
 *  - 点击文档卡片时采用类 VIVO OriginOS 的纯 GPU FLIP 卡片放大进入 / 缩小退回转场;
 *  - 阅读器与 PDF/Word 解析引擎按需懒加载 + 空闲预热,显著降低冷启动白屏与卡顿。
 */
export default function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(() => !hasCompletedWelcome());
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [readerPhase, setReaderPhase] = useState<ReaderPhase>('closed');
  const [readerOriginRect, setReaderOriginRect] = useState<RectBox | null>(null);
  const [multiSelect, setMultiSelect] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [draggingOver, setDraggingOver] = useState(false);
  const { theme, toggle: toggleTheme } = useTheme();
  const [apiConfigured, setApiConfigured] = useState(() => isApiConfigComplete(loadApiConfig()));

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const phaseTimerRef = useRef<number | null>(null);
  const phaseRafRef = useRef<number>(0);
  const [pendingImports, setPendingImports] = useState(0);
  const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  const [importErrorModal, setImportErrorModal] = useState<Array<{ name: string; reason: string }> | null>(null);
  const [passwordFile, setPasswordFile] = useState<{ name: string; wrong: boolean } | null>(null);
  const passwordResolveRef = useRef<((res: { password: string; remember: boolean } | null) => void) | null>(null);
  const pendingHashDocsRef = useRef<Map<string, Promise<string>>>(new Map());
  const [duplicatePrompt, setDuplicatePrompt] = useState<{
    existing: DocumentRecord;
    incomingName: string;
  } | null>(null);
  const duplicateResolveRef = useRef<((action: DuplicateAction) => void) | null>(null);
  const duplicateQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const dragOverlayAnim = useAnimatedPresence(draggingOver, 180);

  // 首屏书库稳定后在浏览器空闲时预加载阅读器代码分包、快照热缓存与首次启动内置使用指南
  useEffect(() => {
    void prewarmPageSnapshots();
    void seedBuiltinGuideIfNeeded().catch(() => {
      /* 静默忽略，用户仍可随时手动打开使用指南 */
    });
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (win.requestIdleCallback) {
      const id = win.requestIdleCallback(() => {
        void loadReaderView();
      }, { timeout: 1800 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void loadReaderView();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const clearPhaseTimers = useCallback(() => {
    if (phaseTimerRef.current !== null) {
      window.clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
    if (phaseRafRef.current) {
      cancelAnimationFrame(phaseRafRef.current);
      phaseRafRef.current = 0;
    }
  }, []);

  useEffect(() => () => clearPhaseTimers(), [clearPhaseTimers]);

  const handleOpenDoc = useCallback(
    (docId: string, originRect?: DOMRect) => {
      clearPhaseTimers();
      const box: RectBox | null = originRect
        ? {
            left: originRect.left,
            top: originRect.top,
            width: originRect.width,
            height: originRect.height,
          }
        : null;
      setReaderOriginRect(box);
      setOpenDocId(docId);
      setReaderPhase('entering-start');

      phaseRafRef.current = requestAnimationFrame(() => {
        phaseRafRef.current = requestAnimationFrame(() => {
          setReaderPhase('entering');
          phaseTimerRef.current = window.setTimeout(() => {
            setReaderPhase('open');
          }, 410);
        });
      });
    },
    [clearPhaseTimers],
  );

  const handleCloseDoc = useCallback(() => {
    if (!openDocId || readerPhase === 'exiting' || readerPhase === 'closed') return;
    clearPhaseTimers();
    // 退出前实时查询卡片最新视口坐标,确保缩回精准落回原卡片位置
    const cardEl = document.querySelector(`[data-doc-id="${CSS.escape(openDocId)}"]`);
    if (cardEl) {
      const r = cardEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setReaderOriginRect({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
    }
    setReaderPhase('exiting');
    phaseTimerRef.current = window.setTimeout(() => {
      setOpenDocId(null);
      setReaderPhase('closed');
      setReaderOriginRect(null);
    }, 300);
  }, [openDocId, readerPhase, clearPhaseTimers]);

  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const requestPassword = (fileName: string, wrong: boolean) =>
    new Promise<{ password: string; remember: boolean } | null>((resolve) => {
      setPasswordFile({ name: fileName, wrong });
      passwordResolveRef.current = resolve;
    });

  const settlePassword = (res: { password: string; remember: boolean } | null) => {
    const resolve = passwordResolveRef.current;
    passwordResolveRef.current = null;
    setPasswordFile(null);
    resolve?.(res);
  };

  const requestDuplicateAction = (
    existing: DocumentRecord,
    incomingName: string,
  ): Promise<DuplicateAction> => {
    const next = duplicateQueueRef.current.then(
      () =>
        new Promise<DuplicateAction>((resolve) => {
          setDuplicatePrompt({ existing, incomingName });
          duplicateResolveRef.current = resolve;
        }),
    );
    duplicateQueueRef.current = next.catch(() => undefined);
    return next;
  };

  const settleDuplicateAction = (action: DuplicateAction) => {
    const resolve = duplicateResolveRef.current;
    duplicateResolveRef.current = null;
    setDuplicatePrompt(null);
    resolve?.(action);
  };

  const importOnePdf = async (name: string, blob: Blob, hash?: string): Promise<string> => {
    const [{ importPdfBlob }, { PdfPasswordError }] = await Promise.all([
      import('./lib/pdf/importPdf'),
      import('./lib/pdf/render'),
    ]);
    let creds: { password: string; remember: boolean } | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await importPdfBlob(name, blob, creds?.password, creds?.remember ?? false, hash);
      } catch (e) {
        if (e instanceof PdfPasswordError) {
          creds = await requestPassword(name, e.wrongPassword);
          if (creds === null) throw new Error('已取消密码解锁');
          continue;
        }
        throw e;
      }
    }
    throw new Error('连续 3 次密码错误');
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter(
      (f) =>
        f.type === 'application/pdf' ||
        f.name.toLowerCase().endsWith('.pdf') ||
        isDocxFile(f) ||
        isPptxFile(f),
    );
    if (files.length === 0) {
      pushToast('请选择 PDF、Word (.docx) 或 PowerPoint (.pptx) 格式文档');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    // 累加计数，支持并发拖放多批文件而不会互相覆盖或提前归零
    setPendingImports((n) => n + files.length);
    const failures: Array<{ name: string; reason: string }> = [];
    let okCount = 0;
    try {
      for (const f of files) {
        const isDocx = isDocxFile(f);
        const isPptx = isPptxFile(f);
        try {
          const hash = await computeFileHash(f);
          if (hash) {
            let existingDoc: DocumentRecord | undefined;
            const pending = pendingHashDocsRef.current.get(hash);
            if (pending) {
              try {
                const pendingDocId = await pending;
                existingDoc = await getDocument(pendingDocId);
              } catch {
                /* 前一份导入失败，继续查库 */
              }
            }
            if (!existingDoc) {
              existingDoc = await findDocumentByHash(hash);
            }
            if (!existingDoc) {
              const racedPending = pendingHashDocsRef.current.get(hash);
              if (racedPending) {
                try {
                  const pendingDocId = await racedPending;
                  existingDoc = await getDocument(pendingDocId);
                } catch {
                  /* ignore */
                }
              }
            }

            if (existingDoc) {
              const action = await requestDuplicateAction(existingDoc, f.name);
              if (action === 'open') {
                const cardEl = document.querySelector(
                  `[data-doc-id="${CSS.escape(existingDoc.id)}"]`,
                );
                const rect = cardEl ? cardEl.getBoundingClientRect() : undefined;
                handleOpenDoc(existingDoc.id, rect);
                continue;
              }
              if (action === 'cancel') {
                continue;
              }
            }
          }

          const runImport = async (): Promise<string> => {
            if (isDocx) {
              const { importDocxBlob } = await import('./lib/docx/docx');
              return importDocxBlob(f.name, f, hash ?? undefined);
            }
            if (isPptx) {
              const { importPptxBlob } = await import('./lib/pptx/pptx');
              return importPptxBlob(f.name, f, hash ?? undefined);
            }
            return importOnePdf(f.name, f, hash ?? undefined);
          };

          const importPromise = runImport();
          if (hash) {
            pendingHashDocsRef.current.set(hash, importPromise);
          }
          try {
            await importPromise;
            okCount += 1;
          } finally {
            if (hash && pendingHashDocsRef.current.get(hash) === importPromise) {
              pendingHashDocsRef.current.delete(hash);
            }
          }
        } catch (e) {
          let reason: string;
          if (isDocx) {
            reason = e instanceof Error ? e.message : 'DOCX 文件解析失败';
          } else if (isPptx) {
            reason = e instanceof Error ? e.message : 'PPTX 文件解析失败';
          } else {
            const { classifyPdfOpenError } = await import('./lib/pdf/render');
            reason = classifyPdfOpenError(e);
          }
          failures.push({ name: f.name, reason });
        } finally {
          setPendingImports((n) => Math.max(0, n - 1));
        }
      }
      if (okCount > 0) pushToast(`已导入 ${okCount} 份文档`);
      if (failures.length > 0) setImportErrorModal(failures);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSettingsClosed = () => {
    setSettingsOpen(false);
    setApiConfigured(isApiConfigComplete(loadApiConfig()));
  };

  const handleCloseWelcome = useCallback(() => {
    markWelcomeCompleted();
    setWelcomeOpen(false);
  }, []);

  const handleOpenGuideDoc = useCallback(async () => {
    try {
      const docId = await ensureBuiltinGuideDoc();
      const cardEl = document.querySelector(`[data-doc-id="${CSS.escape(docId)}"]`);
      const rect = cardEl ? cardEl.getBoundingClientRect() : undefined;
      handleOpenDoc(docId, rect);
    } catch (e) {
      pushToast(`打开使用指南失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [handleOpenDoc, pushToast]);

  // 接管安卓系统返回键/手势:优先交由全局返回拦截栈(所有 Modal/子弹窗/SVG灯箱),再退出文档或退出多选
  const backStateRef = useRef({
    openDocId,
    multiSelect,
    handleCloseDoc,
  });
  backStateRef.current = {
    openDocId,
    multiSelect,
    handleCloseDoc,
  };

  useEffect(() => {
    const win = window as Window & { __slidemindHandleBack?: () => 'handled' | 'exit' };
    win.__slidemindHandleBack = () => {
      if (dispatchBackStack()) {
        return 'handled';
      }
      const s = backStateRef.current;
      if (s.openDocId) {
        s.handleCloseDoc();
        return 'handled';
      }
      if (s.multiSelect) {
        setMultiSelect(false);
        return 'handled';
      }
      return 'exit';
    };
    return () => {
      delete win.__slidemindHandleBack;
    };
  }, []);

  const handleFilesSelectedRef = useRef(handleFilesSelected);
  handleFilesSelectedRef.current = handleFilesSelected;

  // 桌面与平板分屏下支持直接拖拽 PDF/DOCX 到书库导入
  useEffect(() => {
    if (openDocId) return;
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDraggingOver(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = () => {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDraggingOver(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDraggingOver(false);
      void handleFilesSelectedRef.current(e.dataTransfer?.files ?? null);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [openDocId]);

  const isReaderSettledOpen = readerPhase === 'open';
  const isLibraryTransitioning = readerPhase === 'entering' || readerPhase === 'exiting';
  const isLibraryReceded = readerPhase === 'entering' || readerPhase === 'open';

  // 静默态(closed)严禁挂任何 transform/scale,彻底避免为后代 fixed 元素创建 containing block
  const libraryLayerStyle: React.CSSProperties | undefined = isReaderSettledOpen
    ? { visibility: 'hidden', pointerEvents: 'none' }
    : isLibraryTransitioning
      ? {
          transform: isLibraryReceded ? 'scale(0.955)' : 'scale(1)',
          opacity: isLibraryReceded ? 0.55 : 1,
          transition:
            'transform 360ms cubic-bezier(0.32, 0.72, 0, 1), opacity 260ms ease-out',
          willChange: 'transform, opacity',
          pointerEvents: 'none',
        }
      : readerPhase === 'entering-start'
        ? { pointerEvents: 'none' }
        : undefined;

  // 阅读器纯 GPU FLIP 转场样式(参考 iOS / OriginOS 流体曲线 cubic-bezier(0.32, 0.72, 0, 1))
  const readerShellStyle: React.CSSProperties =
    readerPhase === 'entering-start'
      ? {
          transform: computeCardTransform(readerOriginRect),
          opacity: 0.25,
          borderRadius: '26px',
          willChange: 'transform, opacity',
        }
      : readerPhase === 'entering'
        ? {
            transform: 'translate3d(0, 0, 0) scale(1)',
            opacity: 1,
            borderRadius: '0px',
            transition:
              'transform 400ms cubic-bezier(0.32, 0.72, 0, 1), opacity 220ms ease-out, border-radius 340ms cubic-bezier(0.32, 0.72, 0, 1)',
            willChange: 'transform, opacity',
          }
        : readerPhase === 'exiting'
          ? {
              transform: computeCardTransform(readerOriginRect),
              opacity: 0,
              borderRadius: '26px',
              transition:
                'transform 290ms cubic-bezier(0.32, 0.72, 0, 1), opacity 210ms ease-out, border-radius 240ms ease-out',
              willChange: 'transform, opacity',
              pointerEvents: 'none',
            }
          : {};

  return (
    <div className="relative min-h-full bg-[#f8f9fb] text-slate-900 dark:bg-[#0b0d12] dark:text-slate-100">
      {/* 书库常驻层:静默态零 transform,仅转场瞬间轻微缩放,落地后 visibility:hidden 零绘制开销 */}
      <div
        aria-hidden={isReaderSettledOpen}
        className="min-h-full"
        style={libraryLayerStyle}
      >
        {/* 极简毛玻璃顶栏（顶部避让手机状态栏/刘海安全区） */}
        <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-[#f8f9fb]/80 pt-[var(--safe-top)] backdrop-blur-xl dark:border-white/[0.06] dark:bg-[#0b0d12]/80">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            {/* 品牌标识 */}
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs dark:bg-white dark:text-slate-950">
                <IconBrand size={19} />
              </span>
              <span className="text-[17px] font-semibold tracking-tight text-slate-900 dark:text-white">
                SlideMind
              </span>
            </div>

            {/* 居中/右侧自适应检索与工具区 */}
            <div className="flex flex-1 items-center justify-end gap-2 sm:gap-2.5">
              {/* 轻量级即时搜索框 */}
              <div className="relative hidden max-w-60 flex-1 sm:block">
                <IconSearch
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索书库…"
                  aria-label="搜索文档"
                  className="h-9 w-full rounded-full border border-slate-200/80 bg-white/80 pl-9 pr-8 text-xs text-slate-800 placeholder:text-slate-400 outline-none transition-all duration-200 focus:border-slate-400 focus:bg-white dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-white/25 dark:focus:bg-white/[0.07]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="清空搜索"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                  >
                    <IconX size={13} />
                  </button>
                )}
              </div>

              {/* 新手引导与使用指南入口 */}
              <button
                type="button"
                onClick={() => setWelcomeOpen(true)}
                aria-label="新手引导与使用指南"
                title="新手引导与使用指南"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/80 text-slate-600 transition-all duration-200 hover:border-slate-300 hover:bg-white hover:text-slate-900 active:scale-[0.95] dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
              >
                <IconBookOpen size={16} />
              </button>

              {/* 主题切换 */}
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
                title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/80 text-slate-600 transition-all duration-200 hover:border-slate-300 hover:bg-white hover:text-slate-900 active:scale-[0.95] dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
              >
                {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
              </button>

              {/* 统一设置入口(纯图标 + 状态点) */}
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="设置"
                title="设置（模型与提示词）"
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/80 text-slate-600 transition-all duration-200 hover:border-slate-300 hover:bg-white hover:text-slate-900 active:scale-[0.95] dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white"
              >
                <IconSettings size={16} />
                <span
                  className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${
                    apiConfigured ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                  aria-label={apiConfigured ? 'API 已配置' : 'API 待配置'}
                />
              </button>

              {/* 导入主按钮(纯图标) */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={pendingImports > 0}
                aria-label={pendingImports > 0 ? `正在导入 ${pendingImports} 份文档` : '导入文档'}
                title={pendingImports > 0 ? `正在导入 (${pendingImports})` : '导入 PDF / Word / PPT 文档'}
                className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white shadow-xs transition-all duration-200 hover:bg-slate-800 active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
              >
                <IconPlus size={17} className={pendingImports > 0 ? 'animate-spin' : ''} />
                {pendingImports > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-500 px-1 text-[10px] font-semibold text-white">
                    {pendingImports}
                  </span>
                )}
              </button>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            multiple
            className="hidden"
            onChange={(e) => void handleFilesSelected(e.target.files)}
          />
        </header>

        {/* 书库主体 */}
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          <LibraryView
            onOpenDoc={handleOpenDoc}
            onTriggerImport={() => fileInputRef.current?.click()}
            onNotify={pushToast}
            apiConfigured={apiConfigured}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenGuideDoc={() => void handleOpenGuideDoc()}
            onOpenWelcome={() => setWelcomeOpen(true)}
            searchQuery={searchQuery}
            onClearSearch={() => setSearchQuery('')}
            multiSelect={multiSelect}
            onEnterMultiSelect={() => setMultiSelect(true)}
            onExitMultiSelect={() => setMultiSelect(false)}
          />
        </main>
      </div>

      {/* 阅读器沉浸全屏层:从所点卡片位置丝滑放大进入 / 退出时缩回卡片位置 */}
      {openDocId && (
        <div
          className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-[#f4f5f8] shadow-2xl dark:bg-[#0b0d12]"
          style={readerShellStyle}
        >
          <Suspense
            fallback={
              <div className="flex h-full flex-col bg-[#eef0f4] dark:bg-[#0b0d12]">
                <div
                  style={{ height: 'calc(3.25rem + var(--safe-top))' }}
                  className="border-b border-slate-200/75 bg-white/85 pt-[var(--safe-top)] dark:border-white/[0.06] dark:bg-[#11141c]/85"
                />
                <div className="flex flex-1 items-center justify-center p-8">
                  <div className="h-[72%] w-full max-w-xl rounded-xl bg-white/70 shadow-xs sm-shimmer dark:bg-white/[0.03]" />
                </div>
              </div>
            }
          >
            <ReaderView
              docId={openDocId}
              canLoad={isReaderSettledOpen}
              apiConfigured={apiConfigured}
              onBack={handleCloseDoc}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          </Suspense>
        </div>
      )}

      {/* 拖拽导入全屏柔和提示层 */}
      {dragOverlayAnim.mounted && (
        <div
          className={`pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-slate-900/25 p-6 backdrop-blur-xs transition-opacity duration-180 ease-out dark:bg-black/50 ${
            dragOverlayAnim.visible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div
            className={`flex flex-col items-center gap-3 rounded-3xl border border-slate-300/80 bg-white/95 px-10 py-8 shadow-2xl transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] dark:border-white/15 dark:bg-[#151821]/95 ${
              dragOverlayAnim.visible ? 'scale-100' : 'scale-95'
            }`}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-white dark:bg-white dark:text-slate-900">
              <IconUpload size={22} />
            </span>
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              松开即可导入 PDF / Word / PPT 文档
            </p>
          </div>
        </div>
      )}

      <SettingsModal open={settingsOpen} onClose={handleSettingsClosed} />

      <WelcomeModal
        open={welcomeOpen}
        apiConfigured={apiConfigured}
        onClose={handleCloseWelcome}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenGuideDoc={() => void handleOpenGuideDoc()}
        onTriggerImport={() => fileInputRef.current?.click()}
      />

      <PasswordDialog
        open={passwordFile !== null}
        title={`解锁「${passwordFile?.name ?? ''}」`}
        description="该 PDF 受密码保护；默认仅用于本次导入验证，勾选下方选项可保存在本机以便下次免输。"
        error={passwordFile?.wrong ? '密码不正确，请重试' : undefined}
        onCancel={() => settlePassword(null)}
        onSubmit={(password, remember) => settlePassword({ password, remember })}
      />

      <ImportErrorDialog
        failures={importErrorModal}
        onClose={() => setImportErrorModal(null)}
      />

      <DuplicateDocumentDialog
        prompt={duplicatePrompt}
        onOpenExisting={() => settleDuplicateAction('open')}
        onImportAgain={() => settleDuplicateAction('import')}
        onCancel={() => settleDuplicateAction('cancel')}
      />

      <ToastStack toasts={toasts} />
    </div>
  );
}

function DuplicateDocumentDialog({
  prompt,
  onOpenExisting,
  onImportAgain,
  onCancel,
}: {
  prompt: { existing: DocumentRecord; incomingName: string } | null;
  onOpenExisting: () => void;
  onImportAgain: () => void;
  onCancel: () => void;
}) {
  const open = prompt !== null;
  const lastPromptRef = useRef<{ existing: DocumentRecord; incomingName: string } | null>(null);
  if (prompt) {
    lastPromptRef.current = prompt;
  }
  const data = lastPromptRef.current;

  return (
    <Modal
      open={open}
      onClose={onCancel}
      closeOnBackdrop
      role="alertdialog"
      ariaLabel="已经导入过这份文档"
      exitDurationMs={200}
    >
      <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        已经导入过这份文档
      </h2>
      <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        书库中已存在内容完全相同的文档，你可以直接打开已有文档以保留原有分析、批注、闪卡和对话，或仍要再导一份。
      </p>
      {data && (
        <div className="mt-3 rounded-2xl bg-slate-50 px-3.5 py-3 text-xs dark:bg-white/[0.04]">
          <p className="break-all font-medium text-slate-800 dark:text-slate-100">
            {data.existing.name}
          </p>
          <p className="mt-1 text-slate-500 dark:text-slate-400">
            导入时间：{formatDateTime(data.existing.addedAt)}
          </p>
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onImportAgain}
          className="rounded-full border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/[0.08]"
        >
          仍要再导一份
        </button>
        <button
          type="button"
          onClick={onOpenExisting}
          className="rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
        >
          打开已有文档
        </button>
      </div>
    </Modal>
  );
}

function ImportErrorDialog({
  failures,
  onClose,
}: {
  failures: Array<{ name: string; reason: string }> | null;
  onClose: () => void;
}) {
  const open = Boolean(failures && failures.length > 0);
  const lastFailuresRef = useRef<Array<{ name: string; reason: string }>>([]);
  if (failures && failures.length > 0) {
    lastFailuresRef.current = failures;
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="alertdialog"
      ariaLabel="文档导入失败提示"
      exitDurationMs={200}
    >
      <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        无法导入文档
      </h2>
      <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        以下文档未能导入，请检查文件是否完整或受特殊权限保护：
      </p>
      <ul className="mt-3 max-h-40 space-y-1.5 overflow-y-auto rounded-2xl bg-slate-50 p-3 text-xs text-slate-600 dark:bg-white/[0.04] dark:text-slate-300">
        {lastFailuresRef.current.map((item, idx) => (
          <li key={`${item.name}-${idx}`} className="break-all leading-relaxed">
            <span className="font-medium text-slate-800 dark:text-slate-100">{item.name}</span>
            <span className="text-slate-400 dark:text-slate-500"> — {item.reason}</span>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.97] dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
        >
          知道了
        </button>
      </div>
    </Modal>
  );
}

function ToastStack({ toasts }: { toasts: Array<{ id: number; text: string }> }) {
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-5 bottom-[calc(1.25rem+var(--safe-bottom))] z-50 flex max-w-xs flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="sm-toast-enter pointer-events-auto rounded-2xl border border-white/10 bg-slate-900/92 px-4 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-md dark:border-white/15 dark:bg-[#1c202b]/95"
        >
          {toast.text}
        </div>
      ))}
    </div>
  );
}
