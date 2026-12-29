import path from 'node:path';
import { BrowserWindow, Menu, app, safeStorage } from 'electron';
import type Database from 'better-sqlite3';
import { openDatabase } from './db/database';
import { BookmarksRepository } from './db/repositories/bookmarksRepo';
import { BooksRepository } from './db/repositories/booksRepo';
import { MessagesRepository } from './db/repositories/messagesRepo';
import { ProfilesRepository } from './db/repositories/profilesRepo';
import { SettingsRepository } from './db/repositories/settingsRepo';
import { ThreadsRepository } from './db/repositories/threadsRepo';
import { TranslationsRepository } from './db/repositories/translationsRepo';
import { registerIpcHandlers } from './ipc/registerHandlers';
import { installAppBookProtocol, registerAppBookScheme } from './protocol';
import { hardenWindow, installSessionSecurity, type NetworkBlockStats } from './security';
import { ChatService } from './services/chatService';
import { LibraryService } from './services/libraryService';
import { LlmGateway } from './services/llmGateway';
import { SecretService } from './services/secretService';
import { SettingsService } from './services/settingsService';
import { TranslationService } from './services/translationService';

// Must be called BEFORE app.whenReady() per spec §7.1
registerAppBookScheme();

// Optional override of userData directory for isolated E2E testing
if (process.env.GLOSSA_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.GLOSSA_USER_DATA_DIR));
}

let mainWindow: BrowserWindow | null = null;
let dbInstance: Database.Database | null = null;
let gatewayInstance: LlmGateway | null = null;
const networkStats: NetworkBlockStats = { blockedUrls: [] };

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#FFFFFF',
    title: 'Glossa',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: !process.env.GLOSSA_HEADLESS
    }
  });

  hardenWindow(win);

  // Lock Chromium native page zoom so Ctrl+Wheel is 100% dedicated to reader document zoom
  win.webContents.once('did-finish-load', () => {
    void win.webContents.setVisualZoomLevelLimits(1, 1);
    win.webContents.setZoomFactor(1);
  });

  win.once('ready-to-show', () => {
    if (!process.env.GLOSSA_HEADLESS) {
      win.show();
    }
  });

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

app.whenReady().then(() => {
  // Minimalist Windows chrome: remove default native menu bar (spec §4.2)
  Menu.setApplicationMenu(null);

  installSessionSecurity(networkStats);

  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'glossa.db');
  const defaultLibraryDir = path.join(userDataDir, 'library');

  dbInstance = openDatabase(dbPath);

  const booksRepo = new BooksRepository(dbInstance);
  const profilesRepo = new ProfilesRepository(dbInstance);
  const bookmarksRepo = new BookmarksRepository(dbInstance);
  const threadsRepo = new ThreadsRepository(dbInstance);
  const messagesRepo = new MessagesRepository(dbInstance);
  const translationsRepo = new TranslationsRepository(dbInstance);
  const settingsRepo = new SettingsRepository(dbInstance);

  const secretService = new SecretService(userDataDir, safeStorage);
  const settingsService = new SettingsService(settingsRepo, secretService, defaultLibraryDir);
  const libraryService = new LibraryService(booksRepo, settingsService, userDataDir);
  const llmGateway = new LlmGateway();
  gatewayInstance = llmGateway;

  const chatService = new ChatService(
    booksRepo,
    profilesRepo,
    threadsRepo,
    messagesRepo,
    settingsService,
    llmGateway
  );
  const translationService = new TranslationService(translationsRepo, settingsService, llmGateway);

  installAppBookProtocol(booksRepo, libraryService);

  registerIpcHandlers({
    booksRepo,
    profilesRepo,
    bookmarksRepo,
    threadsRepo,
    messagesRepo,
    settingsService,
    libraryService,
    llmGateway,
    chatService,
    translationService
  });

  mainWindow = createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  gatewayInstance?.cancelAll();
  try {
    dbInstance?.close();
  } catch {
    // ignore
  }
});

export { mainWindow, networkStats };
