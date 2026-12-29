import type {
  BookMetadataUpdate,
  BookProfile,
  BookRecord,
  BookmarkRecord,
  ChatMessage,
  ChatThread,
  ContextScope,
  LocationHint,
  Quote,
  ReaderThemeOptions,
  TokenUsage,
  TranslateMode
} from './types';

export type ThinkingMode = 'default' | 'enabled' | 'disabled';
export type ReasoningEffort = 'low' | 'medium' | 'high';

export type LlmErrorCode =
  | 'AUTH_ERROR'
  | 'MODEL_NOT_FOUND'
  | 'RATE_LIMIT'
  | 'INSUFFICIENT_QUOTA'
  | 'CONTEXT_TOO_LONG'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'STREAM_INTERRUPTED'
  | 'ABORTED';

export interface ModelEndpointConfig {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  hasApiKey: boolean; // Renderer never receives plaintext API keys
  allowInsecureHttp?: boolean;
  supportsVision?: boolean; // Enables multimodal PDF region snip translation & chat
  thinkingMode?: ThinkingMode; // 'default' | 'enabled' | 'disabled'
  reasoningEffort?: ReasoningEffort; // 'low' | 'medium' | 'high' when thinkingMode === 'enabled'
  contextWindow: number;
  maxOutputTokens: number;
}

export interface ModelEndpointUpsertInput {
  id?: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey?: string; // undefined = keep existing key; '' = clear key
  allowInsecureHttp?: boolean;
  supportsVision?: boolean;
  thinkingMode?: ThinkingMode;
  reasoningEffort?: ReasoningEffort;
  contextWindow: number;
  maxOutputTokens: number;
}

export interface AppSettings {
  libraryDir: string;
  targetLang: string;
  globalReadingGoal: string;
  readerTheme: ReaderThemeOptions;
  chatModelId?: string;
  translateModelId?: string;
  models: ModelEndpointConfig[];
  safeStorageAvailable: boolean;
}

export type StreamEvent =
  | { requestId: string; type: 'delta'; text: string }
  | { requestId: string; type: 'done'; finalText: string; usage?: TokenUsage }
  | { requestId: string; type: 'error'; code: LlmErrorCode; message: string };

export interface ImportBookResult {
  book: BookRecord;
  duplicate: boolean;
}

export interface SendChatRequest {
  requestId: string;
  bookId: string;
  threadId: string;
  question: string;
  scope: ContextScope;
  quotes: Quote[];
  currentChapterTitle: string;
  readingProgress: number;
  chapterContextText?: string;
  chapterContextStrategy?: 'full_chapter' | 'window';
  chapterContextTruncated?: boolean;
  viewportContextText?: string;
}

export interface RetryChatRequest {
  requestId: string;
  assistantMessageId: string;
  currentChapterTitle: string;
  readingProgress: number;
  chapterContextText?: string;
  chapterContextStrategy?: 'full_chapter' | 'window';
  chapterContextTruncated?: boolean;
  viewportContextText?: string;
}

export interface TranslateRequest {
  requestId: string;
  mode: TranslateMode;
  selectedText: string;
  imageDataUrl?: string;
  surroundingBefore: string;
  surroundingAfter: string;
  targetLang: string;
  bypassCache?: boolean;
}

export interface AnalyzeSentenceRequest {
  requestId: string;
  selectedText: string;
  imageDataUrl?: string;
  surroundingBefore: string;
  surroundingAfter: string;
  targetLang: string;
  bypassCache?: boolean;
}

export interface GenerateBookProfileRequest {
  requestId: string;
  bookId: string;
  openingExcerpt: string;
}

export interface GeneratedBookProfileDraft {
  summary: string;
  domainContext: string;
  glossary: string;
}

export interface IpcApi {
  // Library & Books
  listBooks(): Promise<BookRecord[]>;
  getBook(bookId: string): Promise<BookRecord | null>;
  openBookDialog(): Promise<string[]>;
  importBook(sourceFilePath: string): Promise<ImportBookResult>;
  updateBookMetadata(update: BookMetadataUpdate): Promise<BookRecord>;
  saveReadingLocation(bookId: string, location: LocationHint): Promise<void>;
  deleteBook(bookId: string): Promise<void>;
  selectLibraryDirDialog(): Promise<string | null>;
  changeLibraryDir(newDir: string): Promise<{ libraryDir: string; migratedCount: number }>;

  // Book Profile
  getBookProfile(bookId: string): Promise<BookProfile>;
  saveBookProfile(profile: Omit<BookProfile, 'updatedAt'>): Promise<BookProfile>;
  appendGlossaryEntry(bookId: string, entry: string): Promise<BookProfile>;
  generateBookProfile(req: GenerateBookProfileRequest): Promise<GeneratedBookProfileDraft>;

  // Bookmarks
  listBookmarks(bookId: string): Promise<BookmarkRecord[]>;
  addBookmark(input: {
    bookId: string;
    title: string;
    excerpt: string;
    location: LocationHint;
  }): Promise<BookmarkRecord>;
  deleteBookmark(bookmarkId: string): Promise<void>;

  // Threads & Messages
  listThreads(bookId: string): Promise<ChatThread[]>;
  createThread(bookId: string, title: string, chapterTitle?: string): Promise<ChatThread>;
  renameThread(threadId: string, title: string): Promise<ChatThread>;
  deleteThread(threadId: string): Promise<void>;
  listMessages(threadId: string): Promise<ChatMessage[]>;

  // AI Chat, Translate, Analyze
  sendChat(req: SendChatRequest): Promise<{ userMessageId: string; assistantMessageId: string }>;
  retryChat(req: RetryChatRequest): Promise<{ assistantMessageId: string }>;
  translate(req: TranslateRequest): Promise<{ cached: boolean; translatedText?: string }>;
  analyzeSentence(req: AnalyzeSentenceRequest): Promise<{ cached: boolean; analysisText?: string }>;
  cancelStream(requestId: string): Promise<void>;
  onStreamEvent(cb: (event: StreamEvent) => void): () => void;

  // Settings & Models
  getSettings(): Promise<AppSettings>;
  updateSettings(patch: {
    targetLang?: string;
    globalReadingGoal?: string;
    readerTheme?: ReaderThemeOptions;
    chatModelId?: string | null;
    translateModelId?: string | null;
  }): Promise<AppSettings>;
  upsertModel(input: ModelEndpointUpsertInput): Promise<ModelEndpointConfig>;
  deleteModel(modelId: string): Promise<void>;
  testModelConnection(input: ModelEndpointUpsertInput): Promise<{ ok: boolean; latencyMs: number; message: string; code?: LlmErrorCode }>;

  // Utilities
  openExternalUrl(url: string): Promise<void>;
  readBookTextDecoded(bookId: string): Promise<{ text: string; encoding: string }>;
}

export const IPC_CHANNELS = {
  BOOKS_LIST: 'books:list',
  BOOKS_GET: 'books:get',
  BOOKS_OPEN_DIALOG: 'books:openDialog',
  BOOKS_IMPORT: 'books:import',
  BOOKS_UPDATE_METADATA: 'books:updateMetadata',
  BOOKS_SAVE_LOCATION: 'books:saveLocation',
  BOOKS_DELETE: 'books:delete',
  BOOKS_SELECT_LIBRARY_DIR: 'books:selectLibraryDir',
  BOOKS_CHANGE_LIBRARY_DIR: 'books:changeLibraryDir',
  BOOKS_READ_TXT_DECODED: 'books:readTxtDecoded',

  PROFILE_GET: 'profile:get',
  PROFILE_SAVE: 'profile:save',
  PROFILE_APPEND_GLOSSARY: 'profile:appendGlossary',
  PROFILE_GENERATE: 'profile:generate',

  BOOKMARKS_LIST: 'bookmarks:list',
  BOOKMARKS_ADD: 'bookmarks:add',
  BOOKMARKS_DELETE: 'bookmarks:delete',

  THREADS_LIST: 'threads:list',
  THREADS_CREATE: 'threads:create',
  THREADS_RENAME: 'threads:rename',
  THREADS_DELETE: 'threads:delete',
  MESSAGES_LIST: 'messages:list',

  AI_SEND_CHAT: 'ai:sendChat',
  AI_RETRY_CHAT: 'ai:retryChat',
  AI_TRANSLATE: 'ai:translate',
  AI_ANALYZE_SENTENCE: 'ai:analyzeSentence',
  AI_CANCEL_STREAM: 'ai:cancelStream',
  AI_STREAM_EVENT: 'ai:streamEvent',

  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',
  MODELS_UPSERT: 'models:upsert',
  MODELS_DELETE: 'models:delete',
  MODELS_TEST: 'models:test',

  SHELL_OPEN_EXTERNAL: 'shell:openExternal'
} as const;
