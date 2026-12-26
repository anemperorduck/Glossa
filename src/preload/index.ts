import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type IpcApi, type StreamEvent } from '../shared/ipc';

const api: IpcApi = {
  // Library & Books
  listBooks: () => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_LIST),
  getBook: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_GET, bookId),
  openBookDialog: () => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_OPEN_DIALOG),
  importBook: (sourceFilePath) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_IMPORT, sourceFilePath),
  updateBookMetadata: (update) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_UPDATE_METADATA, update),
  saveReadingLocation: (bookId, location) =>
    ipcRenderer.invoke(IPC_CHANNELS.BOOKS_SAVE_LOCATION, bookId, location),
  deleteBook: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_DELETE, bookId),
  selectLibraryDirDialog: () => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_SELECT_LIBRARY_DIR),
  changeLibraryDir: (newDir) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_CHANGE_LIBRARY_DIR, newDir),
  readBookTextDecoded: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.BOOKS_READ_TXT_DECODED, bookId),

  // Book Profile
  getBookProfile: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_GET, bookId),
  saveBookProfile: (profile) => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_SAVE, profile),
  appendGlossaryEntry: (bookId, entry) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROFILE_APPEND_GLOSSARY, bookId, entry),
  generateBookProfile: (req) => ipcRenderer.invoke(IPC_CHANNELS.PROFILE_GENERATE, req),

  // Bookmarks
  listBookmarks: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARKS_LIST, bookId),
  addBookmark: (input) => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARKS_ADD, input),
  deleteBookmark: (bookmarkId) => ipcRenderer.invoke(IPC_CHANNELS.BOOKMARKS_DELETE, bookmarkId),

  // Threads & Messages
  listThreads: (bookId) => ipcRenderer.invoke(IPC_CHANNELS.THREADS_LIST, bookId),
  createThread: (bookId, title, chapterTitle) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_CREATE, bookId, title, chapterTitle),
  renameThread: (threadId, title) => ipcRenderer.invoke(IPC_CHANNELS.THREADS_RENAME, threadId, title),
  deleteThread: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.THREADS_DELETE, threadId),
  listMessages: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.MESSAGES_LIST, threadId),

  // AI Chat, Translate, Analyze
  sendChat: (req) => ipcRenderer.invoke(IPC_CHANNELS.AI_SEND_CHAT, req),
  retryChat: (req) => ipcRenderer.invoke(IPC_CHANNELS.AI_RETRY_CHAT, req),
  translate: (req) => ipcRenderer.invoke(IPC_CHANNELS.AI_TRANSLATE, req),
  analyzeSentence: (req) => ipcRenderer.invoke(IPC_CHANNELS.AI_ANALYZE_SENTENCE, req),
  cancelStream: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.AI_CANCEL_STREAM, requestId),
  onStreamEvent: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: StreamEvent): void => {
      cb(payload);
    };
    ipcRenderer.on(IPC_CHANNELS.AI_STREAM_EVENT, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.AI_STREAM_EVENT, listener);
    };
  },

  // Settings & Models
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  updateSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  upsertModel: (input) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_UPSERT, input),
  deleteModel: (modelId) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_DELETE, modelId),
  testModelConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.MODELS_TEST, input),

  // Utilities
  openExternalUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, url)
};

contextBridge.exposeInMainWorld('glossa', api);
