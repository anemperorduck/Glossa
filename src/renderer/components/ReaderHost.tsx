import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  Crop,
  Loader2,
  Minus,
  PanelLeft,
  PanelRight,
  Plus,
  Settings,
  SlidersHorizontal,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import type {
  LocationHint,
  ReaderAdapter,
  ReaderFlowMode,
  ReaderThemeMode
} from '../../shared/types';
import { createReaderAdapter } from '../adapters/createAdapter';
import { isEditableElement } from '../hooks/shortcutMachine';
import { useAppStore } from '../stores/useAppStore';
import { PdfSnipOverlay } from './PdfSnipOverlay';
import { TranslateOverlay } from './TranslateOverlay';

interface ReaderHostProps {
  adapterRef: React.MutableRefObject<ReaderAdapter | null>;
  onFollowUpInAi: () => void;
  onAddCurrentBookmark: () => void;
}

export const ReaderHost: React.FC<ReaderHostProps> = ({
  adapterRef,
  onFollowUpInAi,
  onAddCurrentBookmark
}) => {
  const activeBookId = useAppStore((s) => s.activeBookId);
  const books = useAppStore((s) => s.books);
  const settings = useAppStore((s) => s.settings);
  const leftOpen = useAppStore((s) => s.leftOpen);
  const rightOpen = useAppStore((s) => s.rightOpen);
  const currentLocation = useAppStore((s) => s.currentLocation);
  const currentChapterTitle = useAppStore((s) => s.currentChapterTitle);
  const toastMessage = useAppStore((s) => s.toastMessage);

  const setLeftOpen = useAppStore((s) => s.setLeftOpen);
  const setRightOpen = useAppStore((s) => s.setRightOpen);
  const setProfileModalOpen = useAppStore((s) => s.setProfileModalOpen);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setActiveBookToc = useAppStore((s) => s.setActiveBookToc);
  const setCurrentLocation = useAppStore((s) => s.setCurrentLocation);
  const refreshBooks = useAppStore((s) => s.refreshBooks);
  const refreshSettings = useAppStore((s) => s.refreshSettings);
  const addQuoteFromSnapshot = useAppStore((s) => s.addQuoteFromSnapshot);
  const openTranslateOverlay = useAppStore((s) => s.openTranslateOverlay);
  const closeTranslateOverlay = useAppStore((s) => s.closeTranslateOverlay);
  const openContextMenu = useAppStore((s) => s.openContextMenu);
  const importBooksFromDialog = useAppStore((s) => s.importBooksFromDialog);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const viewportContainerRef = useRef<HTMLDivElement | null>(null);
  const readerMountRef = useRef<HTMLDivElement | null>(null);
  const saveLocTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [loading, setLoading] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const [pdfZoom, setPdfZoom] = useState<number | 'fit-width'>('fit-width');
  const [pdfEffectiveScale, setPdfEffectiveScale] = useState<number>(1);
  const [snipMode, setSnipMode] = useState(false);
  const fontWheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Global highest-priority safety net: prevent Chromium native Ctrl/Cmd+Wheel page zoom anywhere
  useEffect(() => {
    const onGlobalWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    };
    window.addEventListener('wheel', onGlobalWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', onGlobalWheel, true);
  }, []);

  // Reset snip mode on book switch & bind 'S' shortcut for PDF region snip
  useEffect(() => {
    setSnipMode(false);
  }, [activeBookId]);

  useEffect(() => {
    if (activeBook?.format !== 'pdf') return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableElement(document.activeElement) || isEditableElement(e.target)) return;
      if (e.code === 'KeyS') {
        e.preventDefault();
        setSnipMode((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBook?.format]);

  // Mount adapter whenever activeBookId changes
  useEffect(() => {
    const mountNode = readerMountRef.current;
    if (!activeBook || !mountNode) {
      adapterRef.current?.destroy();
      adapterRef.current = null;
      return;
    }

    let cancelled = false;
    setLoading(true);
    setMountError(null);

    adapterRef.current?.destroy();
    const adapter = createReaderAdapter(activeBook.format);
    adapterRef.current = adapter;

    let initialLocation: LocationHint | undefined;
    if (activeBook.lastLocationJson) {
      try {
        initialLocation = JSON.parse(activeBook.lastLocationJson) as LocationHint;
      } catch {
        initialLocation = undefined;
      }
    }

    const unsubLoc = adapter.onLocationChange((loc) => {
      if (cancelled) return;
      // Close unpinned translate overlay on significant page movement (spec §4.4)
      setCurrentLocation(loc);
      if (saveLocTimerRef.current) clearTimeout(saveLocTimerRef.current);
      saveLocTimerRef.current = setTimeout(() => {
        void window.glossa.saveReadingLocation(activeBook.id, loc);
      }, 600);
    });

    const unsubShortcut = adapter.onShortcutAction((action, snapshot) => {
      if (cancelled) return;
      if (action === 'quote') {
        addQuoteFromSnapshot(snapshot);
      } else if (action === 'translate') {
        void openTranslateOverlay(snapshot);
      }
    });

    const unsubCtx = adapter.onContextMenu?.((pos, snapshot) => {
      if (cancelled) return;
      openContextMenu(pos, snapshot);
    });

    const unsubZoom = adapter.onZoomChange?.((scale) => {
      if (cancelled) return;
      setPdfEffectiveScale(scale);
      setPdfZoom(scale);
    });

    const unsubWheelZoom = adapter.onWheelZoom?.((deltaY) => {
      if (cancelled) return;
      const currSettings = useAppStore.getState().settings;
      if (!currSettings) return;
      const step = deltaY < 0 ? 1 : -1;
      const nextSize = Math.max(12, Math.min(36, currSettings.readerTheme.fontSize + step));
      if (nextSize === currSettings.readerTheme.fontSize) return;
      const nextTheme = { ...currSettings.readerTheme, fontSize: nextSize };
      // Immediate visual feedback without waiting for IPC roundtrip
      adapter.applyTheme(nextTheme);
      useAppStore.setState({ settings: { ...currSettings, readerTheme: nextTheme } });
      if (fontWheelTimerRef.current) clearTimeout(fontWheelTimerRef.current);
      fontWheelTimerRef.current = setTimeout(() => {
        void window.glossa.updateSettings({ readerTheme: nextTheme });
      }, 250);
    });

    const bookUrl = `app-book://book/${activeBook.id}`;

    void (async () => {
      try {
        const result = await adapter.mount(mountNode, bookUrl, initialLocation);
        if (cancelled) {
          adapter.destroy();
          return;
        }

        const currentTheme = useAppStore.getState().settings?.readerTheme;
        if (currentTheme) {
          adapter.applyTheme(currentTheme);
        }

        setActiveBookToc(result.toc);

        // Sync extracted metadata/cover/toc/flags back to SQLite (spec §3.1)
        await window.glossa.updateBookMetadata({
          bookId: activeBook.id,
          title: result.title,
          author: result.author,
          coverDataUrl: result.coverDataUrl,
          toc: result.toc,
          isFixedLayout: result.isFixedLayout,
          hasTextLayer: result.hasTextLayer
        });
        await refreshBooks();
      } catch (err) {
        if (!cancelled) {
          setMountError(err instanceof Error ? err.message : '加载电子书失败');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (saveLocTimerRef.current) clearTimeout(saveLocTimerRef.current);
      if (fontWheelTimerRef.current) clearTimeout(fontWheelTimerRef.current);
      unsubLoc();
      unsubShortcut();
      unsubCtx?.();
      unsubZoom?.();
      unsubWheelZoom?.();
      adapter.destroy();
      if (adapterRef.current === adapter) {
        adapterRef.current = null;
      }
    };
  }, [activeBookId]);

  // Apply reader theme updates cleanly without remounting
  useEffect(() => {
    if (settings?.readerTheme && adapterRef.current) {
      adapterRef.current.applyTheme(settings.readerTheme);
    }
  }, [settings?.readerTheme]);

  const updateThemePatch = async (
    patch: Partial<{
      fontSize: number;
      lineHeight: number;
      theme: ReaderThemeMode;
      flow: ReaderFlowMode;
    }>
  ): Promise<void> => {
    if (!settings) return;
    const next = { ...settings.readerTheme, ...patch };
    await window.glossa.updateSettings({ readerTheme: next });
    await refreshSettings();
  };

  const handleZoom = (next: number | 'fit-width'): void => {
    setPdfZoom(next);
    adapterRef.current?.setZoom?.(next);
  };

  const progressPct = Math.round((currentLocation?.progress ?? 0) * 100);
  const isReflowable = activeBook && activeBook.format !== 'pdf' && !activeBook.isFixedLayout;

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-white">
      {/* Minimal Swiss top toolbar */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[#E4E6EB] bg-white px-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <button
            type="button"
            title={leftOpen ? '收起左栏' : '展开左栏'}
            onClick={() => setLeftOpen(!leftOpen)}
            className="shrink-0 p-1.5 text-[#4B5563] hover:bg-[#F7F7F8] hover:text-[#111318]"
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          {activeBook ? (
            <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
              <span
                className="block min-w-0 truncate text-xs font-semibold text-[#111318]"
                title={activeBook.title}
              >
                {activeBook.title}
              </span>
              {currentChapterTitle ? (
                <span
                  className="hidden min-w-0 shrink truncate text-xs text-[#767F8E] lg:block"
                  title={currentChapterTitle}
                >
                  {currentChapterTitle}
                </span>
              ) : null}
            </div>
          ) : (
            <span className="truncate text-xs font-semibold tracking-tight text-[#111318]">
              Glossa
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Format-appropriate typography / zoom controls */}
          {isReflowable && settings ? (
            <div className="mr-1 flex items-center gap-1 border-r border-[#E4E6EB] pr-2">
              <button
                type="button"
                title="减小字号"
                onClick={() =>
                  void updateThemePatch({
                    fontSize: Math.max(13, settings.readerTheme.fontSize - 1)
                  })
                }
                className="p-1 text-[#4B5563] hover:bg-[#F7F7F8]"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="w-6 text-center text-[11px] text-[#4B5563] tabular-nums">
                {settings.readerTheme.fontSize}
              </span>
              <button
                type="button"
                title="增大字号"
                onClick={() =>
                  void updateThemePatch({
                    fontSize: Math.min(28, settings.readerTheme.fontSize + 1)
                  })
                }
                className="p-1 text-[#4B5563] hover:bg-[#F7F7F8]"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>

              <div className="ml-1 flex items-center border border-[#E4E6EB]">
                {(
                  [
                    { id: 'light', label: '白' },
                    { id: 'paper', label: '纸' },
                    { id: 'dark', label: '夜' }
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void updateThemePatch({ theme: t.id })}
                    className={`px-2 py-0.5 text-[11px] ${
                      settings.readerTheme.theme === t.id
                        ? 'bg-[#002FA7] text-white'
                        : 'bg-white text-[#4B5563] hover:bg-[#F7F7F8]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {activeBook && activeBook.format !== 'txt' ? (
                <div className="ml-1 flex items-center border border-[#E4E6EB]" title="阅读滚动方式">
                  {(
                    [
                      { id: 'scrolled', label: '滚动' },
                      { id: 'paginated', label: '翻页' }
                    ] as const
                  ).map((f) => {
                    const currentFlow = settings.readerTheme.flow ?? 'scrolled';
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => void updateThemePatch({ flow: f.id })}
                        className={`px-2 py-0.5 text-[11px] ${
                          currentFlow === f.id
                            ? 'bg-[#002FA7] text-white'
                            : 'bg-white text-[#4B5563] hover:bg-[#F7F7F8]'
                        }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeBook?.format === 'pdf' ? (
            <div className="mr-1 flex items-center gap-1 border-r border-[#E4E6EB] pr-2">
              <button
                type="button"
                title="缩小（也可按 Ctrl + 滚轮缩放）"
                onClick={() => {
                  const base = typeof pdfZoom === 'number' ? pdfZoom : pdfEffectiveScale;
                  handleZoom(Math.max(0.4, Number((base - 0.15).toFixed(2))));
                }}
                className="p-1 text-[#4B5563] hover:bg-[#F7F7F8]"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="恢复适合宽度（当前支持 Ctrl + 滚轮自由缩放）"
                onClick={() => handleZoom('fit-width')}
                className={`border px-2 py-0.5 text-[11px] tabular-nums ${
                  pdfZoom === 'fit-width'
                    ? 'border-[#002FA7] text-[#002FA7]'
                    : 'border-[#E4E6EB] text-[#4B5563]'
                }`}
              >
                {pdfZoom === 'fit-width' ? '适合宽度' : `${Math.round(pdfEffectiveScale * 100)}%`}
              </button>
              <button
                type="button"
                title="放大（也可按 Ctrl + 滚轮缩放）"
                onClick={() => {
                  const base = typeof pdfZoom === 'number' ? pdfZoom : pdfEffectiveScale;
                  handleZoom(Math.min(4.0, Number((base + 0.15).toFixed(2))));
                }}
                className="p-1 text-[#4B5563] hover:bg-[#F7F7F8]"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="按需框选 PDF 区域进行视觉识图翻译或问 AI（快捷键 S）"
                onClick={() => setSnipMode((v) => !v)}
                className={`ml-1 inline-flex items-center gap-1 border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  snipMode
                    ? 'border-[#002FA7] bg-[#002FA7] text-white'
                    : 'border-[#CDD1DA] bg-white text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]'
                }`}
              >
                <Crop className="h-3 w-3" />
                框选识图
              </button>
            </div>
          ) : null}

          {activeBook ? (
            <>
              <button
                type="button"
                title="添加书签"
                onClick={onAddCurrentBookmark}
                className="p-1.5 text-[#4B5563] hover:bg-[#F7F7F8] hover:text-[#002FA7]"
              >
                <BookmarkPlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="本书 AI 设定（BookProfile）"
                onClick={() => setProfileModalOpen(true)}
                className="inline-flex items-center gap-1 border border-[#CDD1DA] px-2 py-1 text-xs text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                本书设定
              </button>
            </>
          ) : null}

          <button
            type="button"
            title="设置与模型配置"
            onClick={() => setSettingsModalOpen(true)}
            className="p-1.5 text-[#4B5563] hover:bg-[#F7F7F8] hover:text-[#111318]"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            title={rightOpen ? '收起 AI 伴读面板' : '展开 AI 伴读面板'}
            onClick={() => setRightOpen(!rightOpen)}
            className={`p-1.5 ${
              rightOpen
                ? 'bg-[#EEF2FF] text-[#002FA7]'
                : 'text-[#4B5563] hover:bg-[#F7F7F8] hover:text-[#111318]'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Capability notice banners (scanned PDF / fixed-layout EPUB) */}
      {activeBook && !activeBook.hasTextLayer && activeBook.format === 'pdf' ? (
        <div className="flex items-center justify-between gap-2 border-b border-[#FDE68A] bg-[#FFFBEB] px-4 py-1.5 text-xs text-[#92400E]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>当前为扫描版 PDF，无文本层，AI 引用、翻译与搜索不可用（可使用「框选识图」或按 S 截图识图）</span>
          </div>
          <button
            type="button"
            onClick={() => setSnipMode(true)}
            className="shrink-0 border border-[#B45309] bg-white px-2 py-0.5 text-[11px] font-medium text-[#92400E] hover:bg-[#FEF3C7]"
          >
            立即框选
          </button>
        </div>
      ) : null}

      {activeBook && activeBook.isFixedLayout && activeBook.format !== 'pdf' ? (
        <div className="flex items-center gap-2 border-b border-[#E4E6EB] bg-[#F7F7F8] px-4 py-1.5 text-xs text-[#4B5563]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>当前为固定版式 EPUB，仅支持阅读，暂不支持选区引用、翻译与搜索</span>
        </div>
      ) : null}

      {/* Main Reading Viewport + Inline Translate Overlay */}
      <div
        ref={viewportContainerRef}
        onMouseDown={() => closeTranslateOverlay(false)}
        className="relative min-h-0 flex-1 overflow-hidden"
      >
        {!activeBook ? (
          <div className="flex h-full flex-col items-center justify-center px-8 text-center">
            <BookOpen className="mb-4 h-10 w-10 text-[#CDD1DA]" strokeWidth={1.25} />
            <h1 className="text-lg font-semibold tracking-tight text-[#111318]">Glossa</h1>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#767F8E]">
              本地优先、零打扰的 AI 增强电子书阅读器。导入 EPUB / MOBI / AZW3 / PDF / TXT，
              划选后按 Q 引用提问，按 T 快速查词译句与语法精析。
            </p>
            <button
              type="button"
              onClick={() => void importBooksFromDialog()}
              className="mt-5 border border-[#002FA7] bg-[#002FA7] px-4 py-2 text-xs font-medium text-white hover:bg-[#00227A]"
            >
              导入本地电子书
            </button>
          </div>
        ) : (
          <>
            <div ref={readerMountRef} className="h-full w-full" />

            {loading ? (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-white/85">
                <div className="inline-flex items-center gap-2 text-xs text-[#4B5563]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#002FA7]" />
                  正在打开书籍…
                </div>
              </div>
            ) : null}

            {mountError ? (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-white p-8">
                <div className="max-w-md border border-[#FECACA] bg-[#FEF2F2] p-5 text-xs text-[#991B1B]">
                  <div className="font-semibold">无法打开该书籍</div>
                  <p className="mt-1.5 leading-relaxed">{mountError}</p>
                </div>
              </div>
            ) : null}
          </>
        )}

        {/* On-demand PDF region snip overlay */}
        {activeBook?.format === 'pdf' ? (
          <PdfSnipOverlay
            active={snipMode}
            containerRef={viewportContainerRef}
            currentLocation={currentLocation}
            onQuote={(snap) => addQuoteFromSnapshot(snap)}
            onTranslate={(snap) => void openTranslateOverlay(snap, 'sentence')}
            onCancel={() => setSnipMode(false)}
          />
        ) : null}

        {/* Inline Translation & Syntax Study Overlay */}
        <TranslateOverlay containerRef={viewportContainerRef} onFollowUpInAi={onFollowUpInAi} />

        {/* Subtle non-blocking corner Toast ("已引用" etc.) */}
        {toastMessage ? (
          <div className="pointer-events-none absolute bottom-4 right-4 z-50 border border-[#111318] bg-[#111318] px-3 py-1.5 text-xs text-white">
            {toastMessage}
          </div>
        ) : null}
      </div>

      {/* Bottom Swiss folio navigation strip */}
      {activeBook ? (
        <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[#E4E6EB] bg-white px-4 text-xs text-[#767F8E]">
          <button
            type="button"
            onClick={() => {
              closeTranslateOverlay(false);
              void adapterRef.current?.prevSection();
            }}
            className="inline-flex items-center gap-1 hover:text-[#111318]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            {activeBook.format === 'pdf' ? '上一页' : '上一节'}
          </button>

          <div className="flex items-center gap-3 tabular-nums">
            {activeBook.format === 'pdf' && currentLocation?.pageNumber ? (
              <span>第 {currentLocation.pageNumber} 页</span>
            ) : null}
            <span>{progressPct}%</span>
          </div>

          <button
            type="button"
            onClick={() => {
              closeTranslateOverlay(false);
              void adapterRef.current?.nextSection();
            }}
            className="inline-flex items-center gap-1 hover:text-[#111318]"
          >
            {activeBook.format === 'pdf' ? '下一页' : '下一节'}
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </footer>
      ) : null}
    </main>
  );
};
