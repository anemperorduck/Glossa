export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'pdf' | 'txt';
export type ContextScope = 'quotes_only' | 'selection_with_context' | 'current_chapter';
export type ModelRole = 'chat' | 'translate';
export type TranslateMode = 'word' | 'sentence';
export type TranslationCacheMode = 'word' | 'sentence' | 'analyze';
export type ReaderThemeMode = 'light' | 'dark' | 'paper';
export type ReaderFlowMode = 'scrolled' | 'paginated';
export type ChatMessageStatus = 'streaming' | 'completed' | 'stopped' | 'error';

export interface ReaderThemeOptions {
  fontSize: number;
  lineHeight: number;
  theme: ReaderThemeMode;
  flow?: ReaderFlowMode; // Reflowable EPUB/MOBI/AZW3 reading flow: default 'scrolled'
}

export interface LocationHint {
  format: BookFormat;
  progress: number; // 0..1, fallback full-book ratio
  cfi?: string; // EPUB / MOBI / AZW3
  pageNumber?: number; // PDF (1-indexed)
  sectionIndex?: number; // TXT
  scrollOffset?: number;
}

export interface TocItem {
  id: string;
  title: string;
  level: number;
  location: LocationHint;
  children?: TocItem[];
}

export interface SearchMatch {
  id: string;
  chapterTitle: string;
  excerpt: string;
  locationHint: LocationHint;
}

export interface BookRecord {
  id: string; // SHA-256 of original file bytes
  title: string;
  author: string;
  format: BookFormat;
  fileName: string;
  filePath: string; // relative to libraryDir
  coverPath?: string;
  isFixedLayout: boolean;
  hasTextLayer: boolean; // false for scanned PDF
  tocJson: string;
  lastLocationJson?: string;
  lastOpenedAt: number;
  createdAt: number;
}

export interface BookMetadataUpdate {
  bookId: string;
  title?: string;
  author?: string;
  coverDataUrl?: string;
  toc?: TocItem[];
  isFixedLayout?: boolean;
  hasTextLayer?: boolean;
}

export interface BookProfile {
  bookId: string;
  summary: string;
  domainContext: string;
  glossary: string;
  readingGoal: string;
  customInstructions: string;
  updatedAt: number;
}

export interface BookmarkRecord {
  id: string;
  bookId: string;
  title: string;
  excerpt: string;
  location: LocationHint;
  createdAt: number;
}

export interface ChatThread {
  id: string;
  bookId: string;
  title: string;
  chapterTitle: string;
  createdAt: number;
  updatedAt: number;
}

export interface Quote {
  id: string;
  selectedText: string;
  imageDataUrl?: string; // Optional high-DPI PDF region snip (data:image/webp|png;base64,...)
  surroundingBefore: string;
  surroundingAfter: string;
  chapterTitle: string;
  locationHint: LocationHint;
  createdAt: number;
}

export interface TokenUsage {
  promptTokens: number;
  cachedTokens?: number;
  completionTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
}

export interface ChatContextMeta {
  chapterTitle: string;
  readingProgress: number;
  chapterTruncated?: boolean;
  chapterStrategy?: 'full_chapter' | 'window';
  estimatedTokens: number;
  historyTrimmedCount: number;
  viewportContextText?: string;
  usage?: TokenUsage;
}

export interface ChatMessage {
  id: string;
  bookId: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  scope?: ContextScope;
  quotes: Quote[];
  contextMeta?: ChatContextMeta;
  status: ChatMessageStatus;
  errorCode?: string;
  createdAt: number;
}

export interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectionSnapshot {
  selectedText: string; // cleaned via PDF coordinate line-height cleaner when format === 'pdf'
  imageDataUrl?: string; // populated when created via PDF on-demand region snip
  surroundingBefore: string;
  surroundingAfter: string;
  chapterTitle: string;
  locationHint: LocationHint;
  anchorRect: AnchorRect; // transformed into reading pane overlay coordinate space
}

export interface ReaderMountResult {
  title?: string;
  author?: string;
  coverDataUrl?: string;
  toc: TocItem[];
  isFixedLayout: boolean;
  hasTextLayer: boolean;
}

export interface ChapterContextResult {
  chapterTitle: string;
  text: string;
  truncated: boolean;
  strategy: 'full_chapter' | 'window';
}

export interface ReaderAdapter {
  readonly format: BookFormat;
  mount(container: HTMLElement, bookUrl: string, initialLocation?: LocationHint): Promise<ReaderMountResult>;
  destroy(): void;
  goTo(location: LocationHint): Promise<void>;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;
  applyTheme(opts: ReaderThemeOptions): void;
  setZoom?(scale: number | 'fit-width'): void;
  getCurrentLocation(): LocationHint;
  getCurrentSelection(): SelectionSnapshot | null;
  getCurrentChapterContext(maxChars?: number): Promise<ChapterContextResult>;
  getViewportContext(): Promise<{ chapterTitle: string; text: string }>;
  getOpeningExcerpt(maxChars: number): Promise<string>;
  search(query: string, signal: AbortSignal): AsyncGenerator<SearchMatch>;
  onLocationChange(cb: (loc: LocationHint) => void): () => void;
  onShortcutAction(cb: (action: 'quote' | 'translate', snapshot: SelectionSnapshot) => void): () => void;
  onContextMenu?(cb: (pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void): () => void;
  onZoomChange?(cb: (scale: number) => void): () => void;
  onWheelZoom?(cb: (deltaY: number) => void): () => void;
}
