import React, { useEffect, useRef, useState } from 'react';
import { BookMarked, Library, List, Search, SlidersHorizontal } from 'lucide-react';
import type { LocationHint, ReaderAdapter } from '../shared/types';
import { AiPanel } from './components/AiPanel';
import { BookProfileModal } from './components/BookProfileModal';
import { BookmarksPanel } from './components/BookmarksPanel';
import { Bookshelf } from './components/Bookshelf';
import { ContextMenu } from './components/ContextMenu';
import { ReaderHost } from './components/ReaderHost';
import { SearchPanel } from './components/SearchPanel';
import { SettingsModal } from './components/SettingsModal';
import { TocPanel } from './components/TocPanel';
import { resolveReaderShortcut } from './hooks/shortcutMachine';
import { useAppStore, type LeftTab } from './stores/useAppStore';

export const App: React.FC = () => {
  const bootstrap = useAppStore((s) => s.bootstrap);
  const handleStreamEvent = useAppStore((s) => s.handleStreamEvent);
  const leftOpen = useAppStore((s) => s.leftOpen);
  const leftTab = useAppStore((s) => s.leftTab);
  const rightOpen = useAppStore((s) => s.rightOpen);
  const activeBookId = useAppStore((s) => s.activeBookId);
  const currentChapterTitle = useAppStore((s) => s.currentChapterTitle);

  const setLeftTab = useAppStore((s) => s.setLeftTab);
  const setRightOpen = useAppStore((s) => s.setRightOpen);
  const setProfileModalOpen = useAppStore((s) => s.setProfileModalOpen);
  const addBookmark = useAppStore((s) => s.addBookmark);
  const addQuoteFromSnapshot = useAppStore((s) => s.addQuoteFromSnapshot);
  const openTranslateOverlay = useAppStore((s) => s.openTranslateOverlay);
  const closeTranslateOverlay = useAppStore((s) => s.closeTranslateOverlay);

  const adapterRef = useRef<ReaderAdapter | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);

  // Resizable sidebar widths (persisted in localStorage)
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('glossa.leftWidth'));
    return Number.isFinite(saved) && saved >= 200 && saved <= 480 ? saved : 268;
  });
  const [rightWidth, setRightWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('glossa.rightWidth'));
    return Number.isFinite(saved) && saved >= 300 && saved <= 620 ? saved : 380;
  });
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);

  useEffect(() => {
    if (!resizingSide) return;
    const onMove = (e: MouseEvent): void => {
      if (resizingSide === 'left') {
        const next = Math.max(200, Math.min(480, Math.round(e.clientX)));
        setLeftWidth(next);
        localStorage.setItem('glossa.leftWidth', String(next));
      } else {
        const next = Math.max(300, Math.min(620, Math.round(window.innerWidth - e.clientX)));
        setRightWidth(next);
        localStorage.setItem('glossa.rightWidth', String(next));
      }
    };
    const onUp = (): void => setResizingSide(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingSide]);

  // Initial load + global IPC stream listener
  useEffect(() => {
    void bootstrap();
    const unsub = window.glossa.onStreamEvent((event) => {
      handleStreamEvent(event);
    });
    return unsub;
  }, [bootstrap, handleStreamEvent]);

  // Global host-window keyboard shortcuts (Ctrl+F, Esc, and Q/T fallback when focus is in host window)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const snap = adapterRef.current?.getCurrentSelection() ?? null;
      const intent = resolveReaderShortcut(e, {
        hasReaderSelection: Boolean(snap),
        activeElement: document.activeElement
      });

      if (intent === 'search') {
        e.preventDefault();
        setLeftTab('search');
        setSearchFocusTrigger((n) => n + 1);
      } else if (intent === 'escape') {
        closeTranslateOverlay(false);
      } else if (intent === 'quote' && snap) {
        e.preventDefault();
        addQuoteFromSnapshot(snap);
      } else if (intent === 'translate' && snap) {
        e.preventDefault();
        void openTranslateOverlay(snap);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setLeftTab, closeTranslateOverlay, addQuoteFromSnapshot, openTranslateOverlay]);

  const handleNavigate = (loc: LocationHint): void => {
    closeTranslateOverlay(false);
    void adapterRef.current?.goTo(loc);
  };

  const handleAddCurrentBookmark = (): void => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    const loc = adapter.getCurrentLocation();
    void adapter.getViewportContext().then((vp) => {
      const title =
        vp.chapterTitle ||
        currentChapterTitle ||
        (loc.pageNumber ? `第 ${loc.pageNumber} 页` : `${Math.round(loc.progress * 100)}%`);
      const excerpt = vp.text.slice(0, 120);
      void addBookmark(title, excerpt, loc);
    });
  };

  const handleFollowUpInAi = (): void => {
    setRightOpen(true);
    setTimeout(() => {
      composerRef.current?.focus();
    }, 30);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white text-[#111318]">
      {/* Left Collapsible & Resizable Sidebar */}
      {leftOpen ? (
        <>
          <aside
            data-testid="left-sidebar"
            style={{ width: leftWidth }}
            className="flex h-full shrink-0 flex-col bg-[#F7F7F8]"
          >
            <nav className="grid grid-cols-4 border-b border-[#E4E6EB] bg-white">
              {(
                [
                  { id: 'bookshelf', label: '书架', icon: Library },
                  { id: 'toc', label: '目录', icon: List },
                  { id: 'bookmarks', label: '书签', icon: BookMarked },
                  { id: 'search', label: '搜索', icon: Search }
                ] as Array<{ id: LeftTab; label: string; icon: React.ComponentType<{ className?: string }> }>
              ).map((item) => {
                const Icon = item.icon;
                const active = leftTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setLeftTab(item.id)}
                    className={`flex flex-col items-center justify-center gap-0.5 border-b-2 py-2 text-[10px] font-medium transition-colors ${
                      active
                        ? 'border-[#002FA7] text-[#002FA7]'
                        : 'border-transparent text-[#767F8E] hover:text-[#111318]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="min-h-0 flex-1 overflow-hidden">
              {leftTab === 'bookshelf' ? <Bookshelf /> : null}
              {leftTab === 'toc' ? <TocPanel onNavigate={handleNavigate} /> : null}
              {leftTab === 'bookmarks' ? (
                <BookmarksPanel
                  onNavigate={handleNavigate}
                  onAddCurrentBookmark={handleAddCurrentBookmark}
                />
              ) : null}
              {leftTab === 'search' ? (
                <SearchPanel
                  adapterRef={adapterRef}
                  onNavigate={handleNavigate}
                  focusTrigger={searchFocusTrigger}
                />
              ) : null}
            </div>

            {/* Left-panel quick entry to BookProfile (spec §4.1) */}
            {activeBookId ? (
              <div className="border-t border-[#E4E6EB] bg-white p-2.5">
                <button
                  type="button"
                  onClick={() => setProfileModalOpen(true)}
                  className="flex w-full items-center justify-center gap-1.5 border border-[#CDD1DA] bg-white py-1.5 text-xs font-medium text-[#111318] hover:border-[#002FA7] hover:text-[#002FA7]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  本书 AI 设定（BookProfile）
                </button>
              </div>
            ) : null}
          </aside>

          {/* Left Sidebar Resize Handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左侧栏宽度"
            data-testid="left-resize-handle"
            onMouseDown={(e) => {
              e.preventDefault();
              setResizingSide('left');
            }}
            className={`w-1 shrink-0 cursor-col-resize border-r border-[#E4E6EB] transition-colors hover:bg-[#002FA7]/25 ${
              resizingSide === 'left' ? 'bg-[#002FA7]/40' : 'bg-transparent'
            }`}
          />
        </>
      ) : null}

      {/* Center Pure Reading Area */}
      <ReaderHost
        adapterRef={adapterRef}
        onFollowUpInAi={handleFollowUpInAi}
        onAddCurrentBookmark={handleAddCurrentBookmark}
      />

      {/* Right Collapsible & Resizable Multi-Thread AI Panel */}
      {rightOpen ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整右侧 AI 面板宽度"
            data-testid="right-resize-handle"
            onMouseDown={(e) => {
              e.preventDefault();
              setResizingSide('right');
            }}
            className={`w-1 shrink-0 cursor-col-resize border-l border-[#E4E6EB] transition-colors hover:bg-[#002FA7]/25 ${
              resizingSide === 'right' ? 'bg-[#002FA7]/40' : 'bg-transparent'
            }`}
          />
          <AiPanel
            width={rightWidth}
            adapterRef={adapterRef}
            composerRef={composerRef}
            onNavigate={handleNavigate}
          />
        </>
      ) : null}

      {/* Transparent drag shield prevents reader iframes from stealing mouse events during resize */}
      {resizingSide ? <div className="fixed inset-0 z-50 cursor-col-resize" /> : null}

      {/* Modals & Right-Click Context Menu */}
      <BookProfileModal adapterRef={adapterRef} />
      <SettingsModal />
      <ContextMenu />
    </div>
  );
};
