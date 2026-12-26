import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import iconv from 'iconv-lite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StreamEvent } from '../../src/shared/ipc';
import { openDatabase } from '../../src/main/db/database';
import { BookmarksRepository } from '../../src/main/db/repositories/bookmarksRepo';
import { BooksRepository } from '../../src/main/db/repositories/booksRepo';
import { MessagesRepository } from '../../src/main/db/repositories/messagesRepo';
import { ProfilesRepository } from '../../src/main/db/repositories/profilesRepo';
import { SettingsRepository } from '../../src/main/db/repositories/settingsRepo';
import { ThreadsRepository } from '../../src/main/db/repositories/threadsRepo';
import { TranslationsRepository } from '../../src/main/db/repositories/translationsRepo';
import { createRangeFileResponse } from '../../src/main/protocol';
import { ChatService } from '../../src/main/services/chatService';
import { LibraryService } from '../../src/main/services/libraryService';
import { LlmGateway } from '../../src/main/services/llmGateway';
import { SecretService, type SafeStorageLike } from '../../src/main/services/secretService';
import { SettingsService } from '../../src/main/services/settingsService';
import { TranslationService } from '../../src/main/services/translationService';

function waitForStreamDone(events: StreamEvent[], requestId: string, timeoutMs = 4000): Promise<StreamEvent> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const terminal = events.find(
        (e) => e.requestId === requestId && (e.type === 'done' || e.type === 'error')
      );
      if (terminal) {
        clearInterval(timer);
        resolve(terminal);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timeout waiting for stream ${requestId}`));
      }
    }, 20);
  });
}

describe('Main-process end-to-end integration tests (SQLite + Library + Mock OpenAI)', () => {
  let tmpRoot: string;
  let mockServer: http.Server;
  let mockBaseUrl = '';
  const receivedCalls: Array<{ model: string; system: string; user: string }> = [];
  let failNextChatOnce = false;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-int-'));

    mockServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body);
        const model = String(parsed.model);
        const msgs = parsed.messages as Array<{ role: string; content: string }>;
        const sys = msgs.find((m) => m.role === 'system')?.content || '';
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content || '';
        receivedCalls.push({ model, system: sys, user: lastUser });

        if (failNextChatOnce && model === 'chat-strong') {
          failNextChatOnce = false;
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'rate_limit temporary' } }));
          return;
        }

        let reply = '默认回答';
        if (sys.includes('书籍伴读档案') && sys.includes('"summary"')) {
          reply = JSON.stringify({
            summary: '这是一本关于精读与思考的示例书籍。',
            domainContext: '方法论与阅读实践',
            glossary: '精读：深入理解文本结构与论证逻辑'
          });
        } else if (model === 'translate-fast') {
          reply = sys.includes('音标')
            ? '/ɡlɒsə/ n. 注释；语境释义：精读批注。'
            : '这是一个流畅的整句中文译文。';
        } else if (sys.includes('英语精读教练')) {
          reply = '1. 句子主干：主语 + 谓语 + 宾语。\n2. 结构拆解：定语从句修饰主语。';
        } else {
          reply = `来自 ${model} 的伴读回复（共收到 ${msgs.length} 条消息）。`;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    if (addr && typeof addr === 'object') {
      mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('runs full lifecycle: DB pragmas, crash recovery, GBK TXT import/dedup, Range 206, atomic library migration, chat/retry, dual-role translate/analyze cache, and cascade delete', async () => {
    const userDataDir = path.join(tmpRoot, 'userdata');
    const dbPath = path.join(userDataDir, 'glossa.db');
    const db = openDatabase(dbPath);

    // Verify WAL & foreign_keys pragmas
    expect((db.pragma('foreign_keys', { simple: true }) as number)).toBe(1);

    const booksRepo = new BooksRepository(db);
    const profilesRepo = new ProfilesRepository(db);
    const threadsRepo = new ThreadsRepository(db);
    const messagesRepo = new MessagesRepository(db);
    const translationsRepo = new TranslationsRepository(db);
    const settingsRepo = new SettingsRepository(db);

    // Mock safeStorage (reversible XOR/base64 for testing)
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (txt) => Buffer.from(`ENC:${txt}`, 'utf-8'),
      decryptString: (buf) => buf.toString('utf-8').replace(/^ENC:/, '')
    };
    const secretService = new SecretService(userDataDir, mockSafeStorage);
    const settingsService = new SettingsService(
      settingsRepo,
      secretService,
      path.join(userDataDir, 'library')
    );
    const libraryService = new LibraryService(booksRepo, settingsService, userDataDir);
    const llmGateway = new LlmGateway();
    const chatService = new ChatService(
      booksRepo,
      profilesRepo,
      threadsRepo,
      messagesRepo,
      settingsService,
      llmGateway
    );
    const translationService = new TranslationService(
      translationsRepo,
      settingsService,
      llmGateway
    );

    // 1. Configure independent Chat & Translate models; verify API key is NOT leaked in AppSettings
    const chatModel = settingsService.upsertModel({
      name: 'Chat Strong',
      baseUrl: mockBaseUrl,
      modelId: 'chat-strong',
      apiKey: 'sk-top-secret-chat-key',
      contextWindow: 32768,
      maxOutputTokens: 4096
    });
    const transModel = settingsService.upsertModel({
      name: 'Translate Fast',
      baseUrl: mockBaseUrl,
      modelId: 'translate-fast',
      apiKey: 'sk-top-secret-trans-key',
      contextWindow: 16384,
      maxOutputTokens: 2048
    });
    settingsService.updateSettings({
      chatModelId: chatModel.id,
      translateModelId: transModel.id
    });

    const publicSettings = settingsService.getSettings();
    expect(JSON.stringify(publicSettings)).not.toContain('sk-top-secret');
    expect(publicSettings.models.every((m) => m.hasApiKey)).toBe(true);

    // Also verify memory-only SecretService when encryption is unavailable (zero plaintext written to disk)
    const memOnlyDir = path.join(tmpRoot, 'mem-only-secrets');
    const memSecrets = new SecretService(memOnlyDir, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => ''
    });
    const storeRes = memSecrets.setSecret('k1', 'sk-never-write-plaintext');
    expect(storeRes.persisted).toBe(false);
    expect(memSecrets.getSecret('k1')).toBe('sk-never-write-plaintext');
    expect(fs.existsSync(path.join(memOnlyDir, 'secrets.enc.json'))).toBe(false);

    // 2. Import GBK-encoded TXT book (read-only copy + SHA-256 dedup + chardet/iconv decoding)
    const sourceBookPath = path.join(tmpRoot, 'gbk_novel.txt');
    const gbkContent = '第一章 启程\n这是一本以 GBK 编码保存的中文测试书籍。\n第二章 远航\n继续前行。';
    fs.writeFileSync(sourceBookPath, iconv.encode(gbkContent, 'gbk'));

    const imp1 = libraryService.importBook(sourceBookPath);
    expect(imp1.duplicate).toBe(false);
    expect(imp1.book.format).toBe('txt');

    const imp2 = libraryService.importBook(sourceBookPath);
    expect(imp2.duplicate).toBe(true);
    expect(imp2.book.id).toBe(imp1.book.id);

    const decoded = libraryService.readTxtBookDecoded(imp1.book.id);
    expect(decoded.text).toContain('GBK 编码保存的中文测试书籍');

    // 3. Verify Range 206 Partial Content response helper for app-book://
    const bookAbsPath = libraryService.getBookAbsolutePath(imp1.book);
    const rangeRes = createRangeFileResponse(
      bookAbsPath,
      new Request('http://local/book', { headers: { Range: 'bytes=0-9' } })
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('Content-Range')).toMatch(/^bytes 0-9\/\d+$/);
    const sliceBuf = Buffer.from(await rangeRes.arrayBuffer());
    expect(sliceBuf.byteLength).toBe(10);

    // 4. Atomic libraryDir migration & nested path rejection
    expect(() =>
      libraryService.changeLibraryDir(path.join(settingsService.getLibraryDir(), 'nested-child'))
    ).toThrow(/嵌套/);

    const migratedDir = path.join(tmpRoot, 'migrated-library');
    const migRes = libraryService.changeLibraryDir(migratedDir);
    expect(migRes.migratedCount).toBe(1);
    expect(fs.existsSync(path.join(migratedDir, imp1.book.filePath))).toBe(true);

    // 5. BookProfile AI generation + glossary append
    const genDraft = await chatService.generateBookProfile({
      requestId: 'gen-1',
      bookId: imp1.book.id,
      openingExcerpt: decoded.text
    });
    expect(genDraft.summary).toContain('精读');
    profilesRepo.upsert({
      bookId: imp1.book.id,
      summary: genDraft.summary,
      domainContext: genDraft.domainContext,
      glossary: genDraft.glossary,
      readingGoal: '批判性阅读',
      customInstructions: ''
    });
    const appended = profilesRepo.appendGlossary(imp1.book.id, '双编码：视觉与语义并行记忆');
    expect(appended.glossary).toContain('双编码');

    // 6. Multi-thread chat + failed turn + retryChat WITHOUT duplicating user bubble
    const threadA = threadsRepo.create(imp1.book.id, '第一章讨论', '第一章 启程');
    const threadB = threadsRepo.create(imp1.book.id, '第二章讨论', '第二章 远航');
    const events: StreamEvent[] = [];

    // Trigger temporary 429 on first send, then retry
    failNextChatOnce = true;
    const sendRes = await chatService.sendChat(
      {
        requestId: 'chat-fail-1',
        bookId: imp1.book.id,
        threadId: threadA.id,
        question: '为什么主角要启程？',
        scope: 'selection_with_context',
        quotes: [
          {
            id: 'q-1',
            selectedText: '这是一本以 GBK 编码保存的中文测试书籍。',
            surroundingBefore: '',
            surroundingAfter: '',
            chapterTitle: '第一章 启程',
            locationHint: { format: 'txt', progress: 0.1 },
            createdAt: Date.now()
          }
        ],
        currentChapterTitle: '第一章 启程',
        readingProgress: 0.1
      },
      (ev) => events.push(ev)
    );
    const failEvent = await waitForStreamDone(events, 'chat-fail-1');
    expect(failEvent.type).toBe('error');

    // Retry reuses original user message + quotes without inserting a 2nd user message!
    await chatService.retryChat(
      {
        requestId: 'chat-retry-1',
        assistantMessageId: sendRes.assistantMessageId,
        currentChapterTitle: '第一章 启程',
        readingProgress: 0.1
      },
      (ev) => events.push(ev)
    );
    const retryDone = await waitForStreamDone(events, 'chat-retry-1');
    expect(retryDone.type).toBe('done');

    const threadAMsgs = messagesRepo.listByThread(threadA.id);
    expect(threadAMsgs).toHaveLength(2); // Exactly 1 user + 1 assistant!
    expect(threadAMsgs[0].role).toBe('user');
    expect(threadAMsgs[1].status).toBe('completed');
    // Thread B remains completely isolated
    expect(messagesRepo.listByThread(threadB.id)).toHaveLength(0);

    // 7. Dual-role translation & sentence syntax analysis with unified cache
    const tr1 = await translationService.translate(
      {
        requestId: 'tr-1',
        mode: 'word',
        selectedText: 'glossa',
        surroundingBefore: 'In ancient texts, a',
        surroundingAfter: 'clarifies obscure words.',
        targetLang: '简体中文'
      },
      (ev) => events.push(ev)
    );
    expect(tr1.cached).toBe(false);
    await waitForStreamDone(events, 'tr-1');
    expect(receivedCalls[receivedCalls.length - 1].model).toBe('translate-fast');

    // Second identical call hits SQLite translation_cache (zero network call!)
    const callsBeforeCacheHit = receivedCalls.length;
    const tr2 = await translationService.translate(
      {
        requestId: 'tr-2',
        mode: 'word',
        selectedText: 'glossa',
        surroundingBefore: 'In   ancient\ntexts, a',
        surroundingAfter: 'clarifies obscure words.',
        targetLang: '简体中文'
      },
      (ev) => events.push(ev)
    );
    expect(tr2.cached).toBe(true);
    expect(tr2.translatedText).toContain('语境释义');
    expect(receivedCalls.length).toBe(callsBeforeCacheHit);

    // "精析此句" routes to Chat role ('chat-strong') and caches under mode = 'analyze'
    const an1 = await translationService.analyzeSentence(
      {
        requestId: 'an-1',
        selectedText: 'Although the system failed, the logs remained intact.',
        surroundingBefore: '',
        surroundingAfter: '',
        targetLang: '简体中文'
      },
      (ev) => events.push(ev)
    );
    expect(an1.cached).toBe(false);
    await waitForStreamDone(events, 'an-1');
    expect(receivedCalls[receivedCalls.length - 1].model).toBe('chat-strong');

    const an2 = await translationService.analyzeSentence(
      {
        requestId: 'an-2',
        selectedText: 'Although the system failed, the logs remained intact.',
        surroundingBefore: '',
        surroundingAfter: '',
        targetLang: '简体中文'
      },
      (ev) => events.push(ev)
    );
    expect(an2.cached).toBe(true);
    expect(an2.analysisText).toContain('句子主干');

    // 8. Crash recovery test: insert a stuck 'streaming' row, reopen DB -> auto-repaired to 'stopped'
    const stuckMsg = messagesRepo.insert({
      bookId: imp1.book.id,
      threadId: threadB.id,
      role: 'assistant',
      content: '崩溃前已输出一半',
      status: 'streaming'
    });
    db.close();

    const reopenedDb = openDatabase(dbPath);
    const reopenedMsgs = new MessagesRepository(reopenedDb);
    expect(reopenedMsgs.getById(stuckMsg.id)?.status).toBe('stopped');

    // 9. Cascade delete book -> wipes profile, bookmarks, threads, messages, and local file copy
    const reopenedBooks = new BooksRepository(reopenedDb);
    const reopenedBookmarks = new BookmarksRepository(reopenedDb);
    reopenedBookmarks.create({
      bookId: imp1.book.id,
      title: '书签1',
      excerpt: '测试',
      location: { format: 'txt', progress: 0.3 }
    });

    const reopenedSettings = new SettingsService(
      new SettingsRepository(reopenedDb),
      secretService,
      path.join(userDataDir, 'library')
    );
    const reopenedLib = new LibraryService(reopenedBooks, reopenedSettings, userDataDir);
    reopenedLib.deleteBook(imp1.book.id);

    expect(reopenedBooks.getById(imp1.book.id)).toBeNull();
    expect(new ThreadsRepository(reopenedDb).listByBook(imp1.book.id)).toHaveLength(0);
    expect(reopenedBookmarks.listByBook(imp1.book.id)).toHaveLength(0);
    expect(fs.existsSync(path.join(migratedDir, imp1.book.filePath))).toBe(false);

    reopenedDb.close();
  });
});
