import { create } from 'zustand';
import { detectTranslateMode } from '../../shared/constants';
import type { AppSettings, StreamEvent } from '../../shared/ipc';
import type {
  BookProfile,
  BookRecord,
  BookmarkRecord,
  ChatMessage,
  ChatThread,
  ContextScope,
  LocationHint,
  Quote,
  SelectionSnapshot,
  TocItem,
  TranslateMode
} from '../../shared/types';

export type LeftTab = 'bookshelf' | 'toc' | 'bookmarks' | 'search';

export interface TranslateOverlayState {
  open: boolean;
  pinned: boolean;
  snapshot: SelectionSnapshot;
  mode: TranslateMode;
  targetLang: string;
  activeRequestId: string | null;
  translatedText: string;
  loading: boolean;
  cached: boolean;
  error: string | null;
  // On-demand syntax analysis ("精析此句")
  analyzeOpen: boolean;
  analyzeRequestId: string | null;
  analyzeText: string;
  analyzeLoading: boolean;
  analyzeCached: boolean;
  analyzeError: string | null;
  // User-dragged position when pinned
  dragOffset: { x: number; y: number };
}

export interface ContextMenuState {
  x: number;
  y: number;
  snapshot: SelectionSnapshot;
}

interface AppState {
  // Core Data
  settings: AppSettings | null;
  books: BookRecord[];
  activeBookId: string | null;
  activeBookToc: TocItem[];
  activeBookProfile: BookProfile | null;
  bookmarks: BookmarkRecord[];
  threads: ChatThread[];
  activeThreadId: string | null;
  messages: ChatMessage[];
  currentLocation: LocationHint | null;
  currentChapterTitle: string;

  // Layout & UI
  leftOpen: boolean;
  leftTab: LeftTab;
  rightOpen: boolean;
  profileModalOpen: boolean;
  settingsModalOpen: boolean;
  toastMessage: string | null;

  // Quotes & Chat Composer
  pendingQuotes: Quote[];
  contextScope: ContextScope;
  activeChatRequestId: string | null;
  activeAssistantMessageId: string | null;
  chatError: string | null;
  chapterNotice: string | null;

  // Translation Overlay & Context Menu
  translateOverlay: TranslateOverlayState | null;
  contextMenu: ContextMenuState | null;

  // Actions
  bootstrap: () => Promise<void>;
  refreshBooks: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  openBook: (bookId: string) => Promise<void>;
  importBooksFromDialog: () => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;

  setLeftOpen: (open: boolean) => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightOpen: (open: boolean) => void;
  setProfileModalOpen: (open: boolean) => void;
  setSettingsModalOpen: (open: boolean) => void;
  showToast: (msg: string) => void;

  setActiveBookToc: (toc: TocItem[]) => void;
  setCurrentLocation: (loc: LocationHint, chapterTitle?: string) => void;
  saveBookProfile: (profile: Omit<BookProfile, 'updatedAt'>) => Promise<void>;
  appendGlossary: (entry: string) => Promise<void>;

  addBookmark: (title: string, excerpt: string, location: LocationHint) => Promise<void>;
  deleteBookmark: (bookmarkId: string) => Promise<void>;

  selectThread: (threadId: string) => Promise<void>;
  createNewThread: (chapterTitle?: string) => Promise<ChatThread | null>;
  deleteThread: (threadId: string) => Promise<void>;

  addQuoteFromSnapshot: (snapshot: SelectionSnapshot) => void;
  removeQuote: (quoteId: string) => void;
  clearQuotes: () => void;
  setContextScope: (scope: ContextScope) => void;
  setChatError: (err: string | null) => void;
  setChapterNotice: (notice: string | null) => void;

  setActiveChatStream: (requestId: string | null, assistantMessageId: string | null) => void;
  refreshActiveMessages: () => Promise<void>;

  // Translation overlay actions
  openTranslateOverlay: (snapshot: SelectionSnapshot, forcedMode?: TranslateMode) => Promise<void>;
  switchTranslateMode: (mode: TranslateMode) => Promise<void>;
  switchTranslateTargetLang: (lang: string) => Promise<void>;
  retranslateCurrent: () => Promise<void>;
  triggerAnalyzeSentence: (bypassCache?: boolean) => Promise<void>;
  togglePinOverlay: () => void;
  setOverlayDragOffset: (offset: { x: number; y: number }) => void;
  closeTranslateOverlay: (force?: boolean) => void;

  // Context menu
  openContextMenu: (pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void;
  closeContextMenu: () => void;

  // Stream event dispatcher
  handleStreamEvent: (event: StreamEvent) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useAppStore = create<AppState>((set, get) => ({
  settings: null,
  books: [],
  activeBookId: null,
  activeBookToc: [],
  activeBookProfile: null,
  bookmarks: [],
  threads: [],
  activeThreadId: null,
  messages: [],
  currentLocation: null,
  currentChapterTitle: '',

  leftOpen: true,
  leftTab: 'bookshelf',
  rightOpen: false,
  profileModalOpen: false,
  settingsModalOpen: false,
  toastMessage: null,

  pendingQuotes: [],
  contextScope: 'selection_with_context',
  activeChatRequestId: null,
  activeAssistantMessageId: null,
  chatError: null,
  chapterNotice: null,

  translateOverlay: null,
  contextMenu: null,

  bootstrap: async () => {
    const [settings, books] = await Promise.all([
      window.glossa.getSettings(),
      window.glossa.listBooks()
    ]);
    set({ settings, books });
    if (books.length > 0 && !get().activeBookId) {
      await get().openBook(books[0].id);
    }
  },

  refreshBooks: async () => {
    const books = await window.glossa.listBooks();
    set({ books });
  },

  refreshSettings: async () => {
    const settings = await window.glossa.getSettings();
    set({ settings });
  },

  openBook: async (bookId: string) => {
    // Cancel any active translate overlay stream when switching books
    const prevOverlay = get().translateOverlay;
    if (prevOverlay?.activeRequestId) {
      void window.glossa.cancelStream(prevOverlay.activeRequestId);
    }
    if (prevOverlay?.analyzeRequestId) {
      void window.glossa.cancelStream(prevOverlay.analyzeRequestId);
    }

    const book = await window.glossa.getBook(bookId);
    if (!book) return;

    const [profile, bookmarks, threads] = await Promise.all([
      window.glossa.getBookProfile(bookId),
      window.glossa.listBookmarks(bookId),
      window.glossa.listThreads(bookId)
    ]);

    let activeThreads = threads;
    if (activeThreads.length === 0) {
      const created = await window.glossa.createThread(bookId, '新话题', '');
      activeThreads = [created];
    }

    const activeThreadId = activeThreads[0].id;
    const messages = await window.glossa.listMessages(activeThreadId);

    let parsedToc: TocItem[] = [];
    try {
      parsedToc = JSON.parse(book.tocJson || '[]') as TocItem[];
    } catch {
      parsedToc = [];
    }

    let parsedLoc: LocationHint | null = null;
    if (book.lastLocationJson) {
      try {
        parsedLoc = JSON.parse(book.lastLocationJson) as LocationHint;
      } catch {
        parsedLoc = null;
      }
    }

    set({
      activeBookId: bookId,
      activeBookToc: parsedToc,
      activeBookProfile: profile,
      bookmarks,
      threads: activeThreads,
      activeThreadId,
      messages,
      currentLocation: parsedLoc,
      pendingQuotes: [],
      chatError: null,
      chapterNotice: null,
      translateOverlay: null,
      contextMenu: null
    });
  },

  importBooksFromDialog: async () => {
    const paths = await window.glossa.openBookDialog();
    if (!paths || paths.length === 0) return;

    let lastBookId: string | null = null;
    for (const filePath of paths) {
      try {
        const res = await window.glossa.importBook(filePath);
        lastBookId = res.book.id;
        if (res.duplicate) {
          get().showToast(`《${res.book.title}》已在书库中，已直接定位`);
        }
      } catch (err) {
        get().showToast(err instanceof Error ? err.message : '导入失败');
      }
    }

    await get().refreshBooks();
    if (lastBookId) {
      await get().openBook(lastBookId);
    }
  },

  deleteBook: async (bookId: string) => {
    await window.glossa.deleteBook(bookId);
    const remaining = await window.glossa.listBooks();
    set({ books: remaining });
    if (get().activeBookId === bookId) {
      if (remaining.length > 0) {
        await get().openBook(remaining[0].id);
      } else {
        set({
          activeBookId: null,
          activeBookToc: [],
          activeBookProfile: null,
          bookmarks: [],
          threads: [],
          activeThreadId: null,
          messages: [],
          currentLocation: null,
          pendingQuotes: [],
          translateOverlay: null
        });
      }
    }
  },

  setLeftOpen: (open) => set({ leftOpen: open }),
  setLeftTab: (tab) => set({ leftTab: tab, leftOpen: true }),
  setRightOpen: (open) => set({ rightOpen: open }),
  setProfileModalOpen: (open) => set({ profileModalOpen: open }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => {
      set({ toastMessage: null });
    }, 1500);
  },

  setActiveBookToc: (toc) => set({ activeBookToc: toc }),

  setCurrentLocation: (loc, chapterTitle) => {
    set((s) => ({
      currentLocation: loc,
      currentChapterTitle: chapterTitle !== undefined ? chapterTitle : s.currentChapterTitle
    }));
  },

  saveBookProfile: async (profile) => {
    const saved = await window.glossa.saveBookProfile(profile);
    set({ activeBookProfile: saved });
    get().showToast('本书伴读档案已保存');
  },

  appendGlossary: async (entry) => {
    const bookId = get().activeBookId;
    if (!bookId || !entry.trim()) return;
    const saved = await window.glossa.appendGlossaryEntry(bookId, entry.trim());
    set({ activeBookProfile: saved });
    get().showToast('已追加至本书术语表');
  },

  addBookmark: async (title, excerpt, location) => {
    const bookId = get().activeBookId;
    if (!bookId) return;
    const bm = await window.glossa.addBookmark({ bookId, title, excerpt, location });
    set((s) => ({ bookmarks: [bm, ...s.bookmarks] }));
    get().showToast('已添加书签');
  },

  deleteBookmark: async (bookmarkId) => {
    await window.glossa.deleteBookmark(bookmarkId);
    set((s) => ({ bookmarks: s.bookmarks.filter((b) => b.id !== bookmarkId) }));
  },

  selectThread: async (threadId) => {
    const messages = await window.glossa.listMessages(threadId);
    set({ activeThreadId: threadId, messages, chatError: null });
  },

  createNewThread: async (chapterTitle) => {
    const bookId = get().activeBookId;
    if (!bookId) return null;
    const title = chapterTitle?.trim() || get().currentChapterTitle || '新话题';
    const thread = await window.glossa.createThread(bookId, title, chapterTitle || get().currentChapterTitle);
    set((s) => ({
      threads: [thread, ...s.threads],
      activeThreadId: thread.id,
      messages: [],
      chatError: null,
      chapterNotice: null
    }));
    return thread;
  },

  deleteThread: async (threadId) => {
    const bookId = get().activeBookId;
    if (!bookId) return;
    await window.glossa.deleteThread(threadId);
    let nextThreads = await window.glossa.listThreads(bookId);
    if (nextThreads.length === 0) {
      const created = await window.glossa.createThread(bookId, '新话题', '');
      nextThreads = [created];
    }
    const nextActiveId =
      get().activeThreadId === threadId ? nextThreads[0].id : get().activeThreadId || nextThreads[0].id;
    const messages = await window.glossa.listMessages(nextActiveId);
    set({ threads: nextThreads, activeThreadId: nextActiveId, messages });
  },

  addQuoteFromSnapshot: (snapshot) => {
    const quote: Quote = {
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      selectedText: snapshot.selectedText,
      imageDataUrl: snapshot.imageDataUrl,
      surroundingBefore: snapshot.surroundingBefore,
      surroundingAfter: snapshot.surroundingAfter,
      chapterTitle: snapshot.chapterTitle,
      locationHint: snapshot.locationHint,
      createdAt: Date.now()
    };
    // Spec §4.1 & §4.2: first Q expands right panel without stealing focus; lightweight toast feedback
    set((s) => ({
      pendingQuotes: [...s.pendingQuotes, quote],
      rightOpen: true
    }));
    get().showToast(snapshot.imageDataUrl ? '已引用截图' : '已引用');
  },

  removeQuote: (quoteId) => {
    set((s) => {
      const next = s.pendingQuotes.filter((q) => q.id !== quoteId);
      const nextScope =
        next.length === 0 && s.contextScope === 'quotes_only'
          ? 'selection_with_context'
          : s.contextScope;
      return { pendingQuotes: next, contextScope: nextScope };
    });
  },

  clearQuotes: () => {
    set((s) => ({
      pendingQuotes: [],
      contextScope: s.contextScope === 'quotes_only' ? 'selection_with_context' : s.contextScope
    }));
  },

  setContextScope: (scope) => set({ contextScope: scope }),
  setChatError: (err) => set({ chatError: err }),
  setChapterNotice: (notice) => set({ chapterNotice: notice }),

  setActiveChatStream: (requestId, assistantMessageId) =>
    set({ activeChatRequestId: requestId, activeAssistantMessageId: assistantMessageId }),

  refreshActiveMessages: async () => {
    const threadId = get().activeThreadId;
    const bookId = get().activeBookId;
    if (!threadId || !bookId) return;
    const [messages, threads] = await Promise.all([
      window.glossa.listMessages(threadId),
      window.glossa.listThreads(bookId)
    ]);
    set({ messages, threads });
  },

  openTranslateOverlay: async (snapshot, forcedMode) => {
    const prev = get().translateOverlay;
    // Concurrency race protection per spec §4.4: cancel prior stream before starting a new one
    if (prev?.activeRequestId) {
      void window.glossa.cancelStream(prev.activeRequestId);
    }
    if (prev?.analyzeRequestId) {
      void window.glossa.cancelStream(prev.analyzeRequestId);
    }

    const mode = forcedMode ?? detectTranslateMode(snapshot.selectedText);
    const targetLang = prev?.targetLang || get().settings?.targetLang || '简体中文';
    const requestId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    set({
      contextMenu: null,
      translateOverlay: {
        open: true,
        pinned: prev?.pinned ?? false,
        snapshot,
        mode,
        targetLang,
        activeRequestId: requestId,
        translatedText: '',
        loading: true,
        cached: false,
        error: null,
        analyzeOpen: false,
        analyzeRequestId: null,
        analyzeText: '',
        analyzeLoading: false,
        analyzeCached: false,
        analyzeError: null,
        dragOffset: prev?.pinned ? prev.dragOffset : { x: 0, y: 0 }
      }
    });

    await startTranslateRequest(get, set, requestId, snapshot, mode, targetLang, false);
  },

  switchTranslateMode: async (mode) => {
    const overlay = get().translateOverlay;
    if (!overlay) return;
    if (overlay.activeRequestId) {
      void window.glossa.cancelStream(overlay.activeRequestId);
    }
    const requestId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      translateOverlay: {
        ...overlay,
        mode,
        activeRequestId: requestId,
        translatedText: '',
        loading: true,
        cached: false,
        error: null
      }
    });
    await startTranslateRequest(get, set, requestId, overlay.snapshot, mode, overlay.targetLang, false);
  },

  switchTranslateTargetLang: async (lang) => {
    const overlay = get().translateOverlay;
    if (!overlay) return;
    if (overlay.activeRequestId) {
      void window.glossa.cancelStream(overlay.activeRequestId);
    }
    const requestId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      translateOverlay: {
        ...overlay,
        targetLang: lang,
        activeRequestId: requestId,
        translatedText: '',
        loading: true,
        cached: false,
        error: null
      }
    });
    await startTranslateRequest(get, set, requestId, overlay.snapshot, overlay.mode, lang, false);
  },

  retranslateCurrent: async () => {
    const overlay = get().translateOverlay;
    if (!overlay) return;
    if (overlay.activeRequestId) {
      void window.glossa.cancelStream(overlay.activeRequestId);
    }
    const requestId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      translateOverlay: {
        ...overlay,
        activeRequestId: requestId,
        translatedText: '',
        loading: true,
        cached: false,
        error: null
      }
    });
    await startTranslateRequest(get, set, requestId, overlay.snapshot, overlay.mode, overlay.targetLang, true);
  },

  triggerAnalyzeSentence: async (bypassCache = false) => {
    const overlay = get().translateOverlay;
    if (!overlay) return;
    if (overlay.analyzeRequestId) {
      void window.glossa.cancelStream(overlay.analyzeRequestId);
    }
    const requestId = `an_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set({
      translateOverlay: {
        ...overlay,
        analyzeOpen: true,
        analyzeRequestId: requestId,
        analyzeText: '',
        analyzeLoading: true,
        analyzeCached: false,
        analyzeError: null
      }
    });

    try {
      const res = await window.glossa.analyzeSentence({
        requestId,
        selectedText: overlay.snapshot.selectedText,
        surroundingBefore: overlay.snapshot.surroundingBefore,
        surroundingAfter: overlay.snapshot.surroundingAfter,
        targetLang: overlay.targetLang,
        bypassCache
      });
      // Guard against stale response if user switched selection
      const latest = get().translateOverlay;
      if (!latest || latest.analyzeRequestId !== requestId) return;

      if (res.cached && res.analysisText !== undefined) {
        set({
          translateOverlay: {
            ...latest,
            analyzeText: res.analysisText,
            analyzeLoading: false,
            analyzeCached: true,
            analyzeError: null
          }
        });
      }
    } catch (err) {
      const latest = get().translateOverlay;
      if (!latest || latest.analyzeRequestId !== requestId) return;
      const msg = err instanceof Error ? err.message : String(err);
      set({
        translateOverlay: {
          ...latest,
          analyzeLoading: false,
          analyzeError: msg.includes('MODEL_UNBOUND:chat')
            ? 'MODEL_UNBOUND:chat'
            : msg
        }
      });
    }
  },

  togglePinOverlay: () => {
    set((s) => {
      if (!s.translateOverlay) return {};
      return {
        translateOverlay: {
          ...s.translateOverlay,
          pinned: !s.translateOverlay.pinned
        }
      };
    });
  },

  setOverlayDragOffset: (offset) => {
    set((s) => {
      if (!s.translateOverlay) return {};
      return {
        translateOverlay: {
          ...s.translateOverlay,
          dragOffset: offset
        }
      };
    });
  },

  closeTranslateOverlay: (force = false) => {
    const overlay = get().translateOverlay;
    if (!overlay) return;
    if (overlay.pinned && !force) return;
    if (overlay.activeRequestId) {
      void window.glossa.cancelStream(overlay.activeRequestId);
    }
    if (overlay.analyzeRequestId) {
      void window.glossa.cancelStream(overlay.analyzeRequestId);
    }
    set({ translateOverlay: null });
  },

  openContextMenu: (pos, snapshot) => {
    set({ contextMenu: { x: pos.x, y: pos.y, snapshot } });
  },

  closeContextMenu: () => {
    if (get().contextMenu) set({ contextMenu: null });
  },

  handleStreamEvent: (event) => {
    const state = get();

    // 1. Route to active AI chat message
    if (state.activeChatRequestId && event.requestId === state.activeChatRequestId) {
      const targetId = state.activeAssistantMessageId;
      if (event.type === 'delta' && targetId) {
        set((s) => ({
          messages: s.messages.map((m) =>
            m.id === targetId ? { ...m, content: m.content + event.text, status: 'streaming' } : m
          )
        }));
      } else if (event.type === 'done') {
        set((s) => ({
          activeChatRequestId: null,
          activeAssistantMessageId: null,
          messages: s.messages.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  content: event.finalText,
                  status: 'completed',
                  errorCode: undefined,
                  contextMeta:
                    event.usage && m.contextMeta
                      ? { ...m.contextMeta, usage: event.usage }
                      : m.contextMeta
                }
              : m
          )
        }));
        void get().refreshActiveMessages();
      } else if (event.type === 'error') {
        set((s) => ({
          activeChatRequestId: null,
          activeAssistantMessageId: null,
          chatError: event.code === 'ABORTED' ? null : event.message,
          messages: s.messages.map((m) => {
            if (m.id !== targetId) return m;
            const isStopped = event.code === 'ABORTED' || (event.code === 'STREAM_INTERRUPTED' && m.content.length > 0);
            return {
              ...m,
              status: isStopped ? 'stopped' : 'error',
              errorCode: event.code
            };
          })
        }));
        void get().refreshActiveMessages();
      }
      return;
    }

    // 2. Route to active translation overlay — STRICTLY ignore mismatched requestIds (spec §4.4)
    const overlay = state.translateOverlay;
    if (overlay && overlay.activeRequestId === event.requestId) {
      if (event.type === 'delta') {
        set({
          translateOverlay: {
            ...overlay,
            translatedText: overlay.translatedText + event.text
          }
        });
      } else if (event.type === 'done') {
        set({
          translateOverlay: {
            ...overlay,
            translatedText: event.finalText,
            loading: false,
            error: null
          }
        });
      } else if (event.type === 'error') {
        if (event.code === 'ABORTED') return;
        set({
          translateOverlay: {
            ...overlay,
            loading: false,
            error: event.message
          }
        });
      }
      return;
    }

    // 3. Route to active sentence syntax analysis — STRICTLY ignore mismatched requestIds
    if (overlay && overlay.analyzeRequestId === event.requestId) {
      if (event.type === 'delta') {
        set({
          translateOverlay: {
            ...overlay,
            analyzeText: overlay.analyzeText + event.text
          }
        });
      } else if (event.type === 'done') {
        set({
          translateOverlay: {
            ...overlay,
            analyzeText: event.finalText,
            analyzeLoading: false,
            analyzeError: null
          }
        });
      } else if (event.type === 'error') {
        if (event.code === 'ABORTED') return;
        set({
          translateOverlay: {
            ...overlay,
            analyzeLoading: false,
            analyzeError: event.message
          }
        });
      }
    }
  }
}));

async function startTranslateRequest(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  requestId: string,
  snapshot: SelectionSnapshot,
  mode: TranslateMode,
  targetLang: string,
  bypassCache: boolean
): Promise<void> {
  try {
    const res = await window.glossa.translate({
      requestId,
      mode,
      selectedText: snapshot.selectedText,
      imageDataUrl: snapshot.imageDataUrl,
      surroundingBefore: snapshot.surroundingBefore,
      surroundingAfter: snapshot.surroundingAfter,
      targetLang,
      bypassCache
    });
    const latest = get().translateOverlay;
    if (!latest || latest.activeRequestId !== requestId) return;

    if (res.cached && res.translatedText !== undefined) {
      set({
        translateOverlay: {
          ...latest,
          translatedText: res.translatedText,
          loading: false,
          cached: true,
          error: null
        }
      });
    }
  } catch (err) {
    const latest = get().translateOverlay;
    if (!latest || latest.activeRequestId !== requestId) return;
    const msg = err instanceof Error ? err.message : String(err);
    const normalizedErr = msg.includes('MODEL_UNBOUND:translate')
      ? 'MODEL_UNBOUND:translate'
      : msg.includes('MODEL_NO_VISION:translate')
        ? 'MODEL_NO_VISION:translate'
        : msg;
    set({
      translateOverlay: {
        ...latest,
        loading: false,
        error: normalizedErr
      }
    });
  }
}
