import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { IPC_CHANNELS } from '../../shared/ipc';
import type {
  AnalyzeSentenceRequest,
  GenerateBookProfileRequest,
  ModelEndpointUpsertInput,
  RetryChatRequest,
  SendChatRequest,
  StreamEvent,
  TranslateRequest
} from '../../shared/ipc';
import type {
  BookMetadataUpdate,
  BookProfile,
  LocationHint,
  ReaderThemeOptions
} from '../../shared/types';
import type { BookmarksRepository } from '../db/repositories/bookmarksRepo';
import type { BooksRepository } from '../db/repositories/booksRepo';
import type { MessagesRepository } from '../db/repositories/messagesRepo';
import type { ProfilesRepository } from '../db/repositories/profilesRepo';
import type { ThreadsRepository } from '../db/repositories/threadsRepo';
import type { ChatService } from '../services/chatService';
import type { LibraryService } from '../services/libraryService';
import type { LlmGateway } from '../services/llmGateway';
import type { SettingsService } from '../services/settingsService';
import type { TranslationService } from '../services/translationService';

export interface MainContainer {
  booksRepo: BooksRepository;
  profilesRepo: ProfilesRepository;
  bookmarksRepo: BookmarksRepository;
  threadsRepo: ThreadsRepository;
  messagesRepo: MessagesRepository;
  settingsService: SettingsService;
  libraryService: LibraryService;
  llmGateway: LlmGateway;
  chatService: ChatService;
  translationService: TranslationService;
}

export function registerIpcHandlers(container: MainContainer): void {
  const emitToSender =
    (webContents: Electron.WebContents) =>
    (event: StreamEvent): void => {
      if (!webContents.isDestroyed()) {
        webContents.send(IPC_CHANNELS.AI_STREAM_EVENT, event);
      }
    };

  // --- Books & Library ---
  ipcMain.handle(IPC_CHANNELS.BOOKS_LIST, () => container.booksRepo.listAll());

  ipcMain.handle(IPC_CHANNELS.BOOKS_GET, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.booksRepo.getById(bookId);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_OPEN_DIALOG, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '导入电子书',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '电子书（EPUB / MOBI / AZW3 / PDF / TXT）', extensions: ['epub', 'mobi', 'azw3', 'pdf', 'txt'] }
      ]
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_IMPORT, (_e, sourceFilePath: string) => {
    assertNonEmptyString(sourceFilePath, 'sourceFilePath');
    return container.libraryService.importBook(sourceFilePath);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_UPDATE_METADATA, (_e, update: BookMetadataUpdate) => {
    assertNonEmptyString(update?.bookId, 'bookId');
    return container.libraryService.updateBookMetadata(update);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_SAVE_LOCATION, (_e, bookId: string, location: LocationHint) => {
    assertNonEmptyString(bookId, 'bookId');
    container.booksRepo.saveLocation(bookId, location);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_DELETE, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    container.libraryService.deleteBook(bookId);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_SELECT_LIBRARY_DIR, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择新书库目录',
      properties: ['openDirectory', 'createDirectory']
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_CHANGE_LIBRARY_DIR, (_e, newDir: string) => {
    assertNonEmptyString(newDir, 'newDir');
    return container.libraryService.changeLibraryDir(newDir);
  });

  ipcMain.handle(IPC_CHANNELS.BOOKS_READ_TXT_DECODED, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.libraryService.readTxtBookDecoded(bookId);
  });

  // --- Book Profiles ---
  ipcMain.handle(IPC_CHANNELS.PROFILE_GET, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.profilesRepo.get(bookId);
  });

  ipcMain.handle(IPC_CHANNELS.PROFILE_SAVE, (_e, profile: Omit<BookProfile, 'updatedAt'>) => {
    assertNonEmptyString(profile?.bookId, 'bookId');
    return container.profilesRepo.upsert(profile);
  });

  ipcMain.handle(IPC_CHANNELS.PROFILE_APPEND_GLOSSARY, (_e, bookId: string, entry: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.profilesRepo.appendGlossary(bookId, entry ?? '');
  });

  ipcMain.handle(IPC_CHANNELS.PROFILE_GENERATE, (_e, req: GenerateBookProfileRequest) => {
    assertNonEmptyString(req?.bookId, 'bookId');
    assertNonEmptyString(req?.requestId, 'requestId');
    return container.chatService.generateBookProfile(req);
  });

  // --- Bookmarks ---
  ipcMain.handle(IPC_CHANNELS.BOOKMARKS_LIST, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.bookmarksRepo.listByBook(bookId);
  });

  ipcMain.handle(
    IPC_CHANNELS.BOOKMARKS_ADD,
    (
      _e,
      input: { bookId: string; title: string; excerpt: string; location: LocationHint }
    ) => {
      assertNonEmptyString(input?.bookId, 'bookId');
      return container.bookmarksRepo.create(input);
    }
  );

  ipcMain.handle(IPC_CHANNELS.BOOKMARKS_DELETE, (_e, bookmarkId: string) => {
    assertNonEmptyString(bookmarkId, 'bookmarkId');
    container.bookmarksRepo.delete(bookmarkId);
  });

  // --- Threads & Messages ---
  ipcMain.handle(IPC_CHANNELS.THREADS_LIST, (_e, bookId: string) => {
    assertNonEmptyString(bookId, 'bookId');
    return container.threadsRepo.listByBook(bookId);
  });

  ipcMain.handle(
    IPC_CHANNELS.THREADS_CREATE,
    (_e, bookId: string, title: string, chapterTitle?: string) => {
      assertNonEmptyString(bookId, 'bookId');
      return container.threadsRepo.create(bookId, title ?? '', chapterTitle ?? '');
    }
  );

  ipcMain.handle(IPC_CHANNELS.THREADS_RENAME, (_e, threadId: string, title: string) => {
    assertNonEmptyString(threadId, 'threadId');
    return container.threadsRepo.rename(threadId, title ?? '');
  });

  ipcMain.handle(IPC_CHANNELS.THREADS_DELETE, (_e, threadId: string) => {
    assertNonEmptyString(threadId, 'threadId');
    container.threadsRepo.delete(threadId);
  });

  ipcMain.handle(IPC_CHANNELS.MESSAGES_LIST, (_e, threadId: string) => {
    assertNonEmptyString(threadId, 'threadId');
    return container.messagesRepo.listByThread(threadId);
  });

  // --- AI Chat, Translate, Analyze ---
  ipcMain.handle(IPC_CHANNELS.AI_SEND_CHAT, (event, req: SendChatRequest) => {
    assertNonEmptyString(req?.requestId, 'requestId');
    assertNonEmptyString(req?.bookId, 'bookId');
    assertNonEmptyString(req?.threadId, 'threadId');
    return container.chatService.sendChat(req, emitToSender(event.sender));
  });

  ipcMain.handle(IPC_CHANNELS.AI_RETRY_CHAT, (event, req: RetryChatRequest) => {
    assertNonEmptyString(req?.requestId, 'requestId');
    assertNonEmptyString(req?.assistantMessageId, 'assistantMessageId');
    return container.chatService.retryChat(req, emitToSender(event.sender));
  });

  ipcMain.handle(IPC_CHANNELS.AI_TRANSLATE, (event, req: TranslateRequest) => {
    assertNonEmptyString(req?.requestId, 'requestId');
    if (!req?.imageDataUrl) {
      assertNonEmptyString(req?.selectedText, 'selectedText');
    }
    return container.translationService.translate(req, emitToSender(event.sender));
  });

  ipcMain.handle(IPC_CHANNELS.AI_ANALYZE_SENTENCE, (event, req: AnalyzeSentenceRequest) => {
    assertNonEmptyString(req?.requestId, 'requestId');
    assertNonEmptyString(req?.selectedText, 'selectedText');
    return container.translationService.analyzeSentence(req, emitToSender(event.sender));
  });

  ipcMain.handle(IPC_CHANNELS.AI_CANCEL_STREAM, (_e, requestId: string) => {
    if (typeof requestId === 'string' && requestId) {
      container.llmGateway.cancel(requestId);
    }
  });

  // --- Settings & Models ---
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, () => container.settingsService.getSettings());

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    (
      _e,
      patch: {
        targetLang?: string;
        globalReadingGoal?: string;
        readerTheme?: ReaderThemeOptions;
        chatModelId?: string | null;
        translateModelId?: string | null;
      }
    ) => container.settingsService.updateSettings(patch ?? {})
  );

  ipcMain.handle(IPC_CHANNELS.MODELS_UPSERT, (_e, input: ModelEndpointUpsertInput) => {
    assertNonEmptyString(input?.baseUrl, 'baseUrl');
    assertNonEmptyString(input?.modelId, 'modelId');
    return container.settingsService.upsertModel(input);
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_DELETE, (_e, modelId: string) => {
    assertNonEmptyString(modelId, 'modelId');
    container.settingsService.deleteModel(modelId);
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_TEST, (_e, input: ModelEndpointUpsertInput) => {
    assertNonEmptyString(input?.baseUrl, 'baseUrl');
    assertNonEmptyString(input?.modelId, 'modelId');
    const apiKey = container.settingsService.resolveApiKeyForInput(input);
    return container.llmGateway.testConnection({
      baseUrl: input.baseUrl,
      apiKey,
      allowInsecureHttp: input.allowInsecureHttp,
      modelId: input.modelId,
      thinkingMode: input.thinkingMode,
      reasoningEffort: input.reasoningEffort
    });
  });

  // --- Safe External URL Opening ---
  ipcMain.handle(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, async (_e, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });
}

function assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`参数 ${fieldName} 不能为空`);
  }
}
