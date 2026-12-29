import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  flattenTocOutline
} from '../../shared/constants';
import type {
  GenerateBookProfileRequest,
  GeneratedBookProfileDraft,
  LlmErrorCode,
  RetryChatRequest,
  SendChatRequest,
  StreamEvent
} from '../../shared/ipc';
import type { ChatContextMeta, TocItem, TokenUsage } from '../../shared/types';
import type { BooksRepository } from '../db/repositories/booksRepo';
import type { MessagesRepository } from '../db/repositories/messagesRepo';
import type { ProfilesRepository } from '../db/repositories/profilesRepo';
import type { ThreadsRepository } from '../db/repositories/threadsRepo';
import { assembleChatContext, type LlmChatMessage } from './contextAssembler';
import { parseGeneratedBookProfile } from './jsonExtractor';
import type { LlmError, LlmGateway } from './llmGateway';
import {
  renderBookProfileGenSystemPrompt,
  renderBookProfileGenUserPrompt
} from './promptTemplates';
import type { SettingsService } from './settingsService';

export class ChatService {
  constructor(
    private readonly booksRepo: BooksRepository,
    private readonly profilesRepo: ProfilesRepository,
    private readonly threadsRepo: ThreadsRepository,
    private readonly messagesRepo: MessagesRepository,
    private readonly settingsService: SettingsService,
    private readonly llmGateway: LlmGateway
  ) {}

  async sendChat(
    req: SendChatRequest,
    emit: (event: StreamEvent) => void
  ): Promise<{ userMessageId: string; assistantMessageId: string }> {
    const resolved = this.settingsService.resolveModelForRole('chat');
    if (!resolved) {
      throw new Error('MODEL_UNBOUND:chat');
    }
    if (req.quotes.some((q) => Boolean(q.imageDataUrl)) && !resolved.config.supportsVision) {
      throw new Error('MODEL_NO_VISION:chat');
    }

    const book = this.booksRepo.getById(req.bookId);
    if (!book) {
      throw new Error(`未找到书籍：${req.bookId}`);
    }

    const thread = this.threadsRepo.getById(req.threadId);
    if (!thread) {
      throw new Error(`未找到话题：${req.threadId}`);
    }

    const profile = this.profilesRepo.get(req.bookId);
    const settings = this.settingsService.getSettings();
    const history = this.messagesRepo.listByThread(req.threadId);
    const toc = safeParseToc(book.tocJson);
    const tocOutline = flattenTocOutline(toc);

    const assembled = assembleChatContext({
      bookTitle: book.title,
      bookAuthor: book.author,
      tocOutline,
      profile,
      globalReadingGoal: settings.globalReadingGoal,
      scope: req.scope,
      question: req.question,
      quotes: req.quotes,
      history,
      currentChapterTitle: req.currentChapterTitle,
      readingProgress: req.readingProgress,
      chapterContextText: req.chapterContextText,
      chapterContextStrategy: req.chapterContextStrategy,
      chapterContextTruncated: req.chapterContextTruncated,
      viewportContextText: req.viewportContextText,
      contextWindow: resolved.config.contextWindow || DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: resolved.config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS
    });

    if (!assembled.ok) {
      throw new Error(`CONTEXT_BLOCKED:${assembled.code}:${assembled.message}`);
    }

    const contextMeta: ChatContextMeta = {
      chapterTitle: req.currentChapterTitle,
      readingProgress: req.readingProgress,
      chapterTruncated: assembled.chapterTruncated,
      chapterStrategy: assembled.chapterStrategy,
      estimatedTokens: assembled.estimatedTokens,
      historyTrimmedCount: assembled.historyTrimmedCount,
      viewportContextText: req.viewportContextText
    };

    // Persist user message + streaming assistant placeholder
    const now = Date.now();
    const userMsg = this.messagesRepo.insert({
      bookId: req.bookId,
      threadId: req.threadId,
      role: 'user',
      content: req.question.trim(),
      scope: req.scope,
      quotes: req.quotes,
      contextMeta,
      status: 'completed',
      createdAt: now
    });

    const assistantMsg = this.messagesRepo.insert({
      bookId: req.bookId,
      threadId: req.threadId,
      role: 'assistant',
      content: '',
      scope: req.scope,
      contextMeta,
      status: 'streaming',
      createdAt: now + 1
    });

    // Auto-title brand-new default thread with user's first question
    if (history.length === 0 && (thread.title === '新话题' || thread.title === thread.chapterTitle)) {
      const snippet = req.question.trim().replace(/\s+/g, ' ').slice(0, 28);
      if (snippet) {
        this.threadsRepo.rename(thread.id, snippet);
      }
    }
    this.threadsRepo.touch(thread.id, req.currentChapterTitle);

    this.runAssistantStream({
      requestId: req.requestId,
      assistantMessageId: assistantMsg.id,
      messages: assembled.messages,
      config: resolved.config,
      apiKey: resolved.apiKey,
      emit
    });

    return {
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id
    };
  }

  /**
   * Retries a failed/stopped/completed assistant message by reusing its preceding user message,
   * original quotes, and original scope — NEVER inserting a duplicate user bubble (spec §7.4 & §7.6).
   */
  async retryChat(
    req: RetryChatRequest,
    emit: (event: StreamEvent) => void
  ): Promise<{ assistantMessageId: string }> {
    const resolved = this.settingsService.resolveModelForRole('chat');
    if (!resolved) {
      throw new Error('MODEL_UNBOUND:chat');
    }

    const assistantMsg = this.messagesRepo.getById(req.assistantMessageId);
    if (!assistantMsg || assistantMsg.role !== 'assistant') {
      throw new Error('未找到可重试的 AI 回复消息');
    }

    const threadMessages = this.messagesRepo.listByThread(assistantMsg.threadId);
    const assistantIdx = threadMessages.findIndex((m) => m.id === assistantMsg.id);
    if (assistantIdx <= 0) {
      throw new Error('未找到对应的用户提问消息');
    }

    // Find the immediately preceding user message
    let userIdx = assistantIdx - 1;
    while (userIdx >= 0 && threadMessages[userIdx].role !== 'user') {
      userIdx -= 1;
    }
    if (userIdx < 0) {
      throw new Error('未找到对应的用户提问消息');
    }

    const userMsg = threadMessages[userIdx];
    if (userMsg.quotes.some((q) => Boolean(q.imageDataUrl)) && !resolved.config.supportsVision) {
      throw new Error('MODEL_NO_VISION:chat');
    }
    const priorHistory = threadMessages.slice(0, userIdx);
    const book = this.booksRepo.getById(assistantMsg.bookId);
    if (!book) {
      throw new Error(`未找到书籍：${assistantMsg.bookId}`);
    }

    const profile = this.profilesRepo.get(book.id);
    const settings = this.settingsService.getSettings();
    const toc = safeParseToc(book.tocJson);
    const tocOutline = flattenTocOutline(toc);
    const scope = userMsg.scope || 'selection_with_context';

    const assembled = assembleChatContext({
      bookTitle: book.title,
      bookAuthor: book.author,
      tocOutline,
      profile,
      globalReadingGoal: settings.globalReadingGoal,
      scope,
      question: userMsg.content,
      quotes: userMsg.quotes,
      history: priorHistory,
      currentChapterTitle: req.currentChapterTitle || userMsg.contextMeta?.chapterTitle || '',
      readingProgress: req.readingProgress,
      chapterContextText: req.chapterContextText,
      chapterContextStrategy: req.chapterContextStrategy,
      chapterContextTruncated: req.chapterContextTruncated,
      viewportContextText: req.viewportContextText ?? userMsg.contextMeta?.viewportContextText,
      contextWindow: resolved.config.contextWindow || DEFAULT_CONTEXT_WINDOW,
      maxOutputTokens: resolved.config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS
    });

    if (!assembled.ok) {
      throw new Error(`CONTEXT_BLOCKED:${assembled.code}:${assembled.message}`);
    }

    const updatedMeta: ChatContextMeta = {
      chapterTitle: req.currentChapterTitle || userMsg.contextMeta?.chapterTitle || '',
      readingProgress: req.readingProgress,
      chapterTruncated: assembled.chapterTruncated,
      chapterStrategy: assembled.chapterStrategy,
      estimatedTokens: assembled.estimatedTokens,
      historyTrimmedCount: assembled.historyTrimmedCount,
      viewportContextText: req.viewportContextText ?? userMsg.contextMeta?.viewportContextText
    };

    // Reset target assistant message in place (zero duplicate user messages)
    this.messagesRepo.updateContentAndStatus(assistantMsg.id, {
      content: '',
      status: 'streaming',
      errorCode: null,
      contextMeta: updatedMeta
    });
    this.threadsRepo.touch(assistantMsg.threadId);

    this.runAssistantStream({
      requestId: req.requestId,
      assistantMessageId: assistantMsg.id,
      messages: assembled.messages,
      config: resolved.config,
      apiKey: resolved.apiKey,
      emit
    });

    return { assistantMessageId: assistantMsg.id };
  }

  async generateBookProfile(req: GenerateBookProfileRequest): Promise<GeneratedBookProfileDraft> {
    const resolved = this.settingsService.resolveModelForRole('chat');
    if (!resolved) {
      throw new Error('MODEL_UNBOUND:chat');
    }

    const book = this.booksRepo.getById(req.bookId);
    if (!book) {
      throw new Error(`未找到书籍：${req.bookId}`);
    }

    const toc = safeParseToc(book.tocJson);
    const tocOutline = flattenTocOutline(toc);

    const rawText = await this.llmGateway.streamChatCompletion({
      requestId: req.requestId,
      baseUrl: resolved.config.baseUrl,
      apiKey: resolved.apiKey,
      allowInsecureHttp: resolved.config.allowInsecureHttp,
      modelId: resolved.config.modelId,
      thinkingMode: resolved.config.thinkingMode,
      reasoningEffort: resolved.config.reasoningEffort,
      messages: [
        { role: 'system', content: renderBookProfileGenSystemPrompt() },
        {
          role: 'user',
          content: renderBookProfileGenUserPrompt({
            title: book.title,
            author: book.author,
            tocOutline,
            openingExcerpt: req.openingExcerpt.slice(0, 3500)
          })
        }
      ],
      temperature: 0.3,
      maxTokens: Math.min(2048, resolved.config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS),
      onDelta: () => {}
    });

    return parseGeneratedBookProfile(rawText);
  }

  private runAssistantStream(params: {
    requestId: string;
    assistantMessageId: string;
    messages: LlmChatMessage[];
    config: {
      baseUrl: string;
      modelId: string;
      allowInsecureHttp?: boolean;
      maxOutputTokens: number;
      thinkingMode?: 'default' | 'enabled' | 'disabled';
      reasoningEffort?: 'low' | 'medium' | 'high';
    };
    apiKey?: string;
    emit: (event: StreamEvent) => void;
  }): void {
    const { requestId, assistantMessageId, messages, config, apiKey, emit } = params;
    let accumulated = '';
    let lastPersistAt = 0;
    let finalUsage: TokenUsage | undefined;

    void (async () => {
      try {
        const finalText = await this.llmGateway.streamChatCompletion({
          requestId,
          baseUrl: config.baseUrl,
          apiKey,
          allowInsecureHttp: config.allowInsecureHttp,
          modelId: config.modelId,
          thinkingMode: config.thinkingMode,
          reasoningEffort: config.reasoningEffort,
          messages,
          temperature: 0.5,
          maxTokens: config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS,
          onUsage: (u) => {
            finalUsage = u;
          },
          onDelta: (delta) => {
            accumulated += delta;
            emit({ requestId, type: 'delta', text: delta });
            const now = Date.now();
            if (now - lastPersistAt > 500) {
              lastPersistAt = now;
              this.messagesRepo.updateContentAndStatus(assistantMessageId, {
                content: accumulated,
                status: 'streaming'
              });
            }
          }
        });

        const existingMsg = this.messagesRepo.getById(assistantMessageId);
        const mergedMeta =
          finalUsage && existingMsg?.contextMeta
            ? { ...existingMsg.contextMeta, usage: finalUsage }
            : existingMsg?.contextMeta;

        this.messagesRepo.updateContentAndStatus(assistantMessageId, {
          content: finalText,
          status: 'completed',
          errorCode: null,
          contextMeta: mergedMeta
        });
        emit({ requestId, type: 'done', finalText, usage: finalUsage });
      } catch (err) {
        const llmErr = err as LlmError;
        const code = (llmErr.code as LlmErrorCode) || 'NETWORK_ERROR';
        const isStopped = code === 'ABORTED' || (code === 'STREAM_INTERRUPTED' && accumulated.length > 0);
        this.messagesRepo.updateContentAndStatus(assistantMessageId, {
          content: accumulated,
          status: isStopped ? 'stopped' : 'error',
          errorCode: code
        });
        emit({
          requestId,
          type: 'error',
          code,
          message: llmErr.message || '请求失败'
        });
      }
    })();
  }
}

function safeParseToc(tocJson: string): TocItem[] {
  try {
    const parsed = JSON.parse(tocJson);
    return Array.isArray(parsed) ? (parsed as TocItem[]) : [];
  } catch {
    return [];
  }
}
