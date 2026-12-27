import {
  CHAPTER_FALLBACK_WINDOW_HALF_CHARS,
  CHAPTER_MAX_CHARS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  IMAGE_TOKEN_ESTIMATE,
  MAX_HISTORY_TURNS,
  MESSAGE_TOKEN_OVERHEAD,
  TOKEN_SAFETY_MARGIN,
  estimateTokens
} from '../../shared/constants';
import type { LlmErrorCode } from '../../shared/ipc';
import type { BookProfile, ChatMessage, ContextScope, Quote } from '../../shared/types';
import { renderChatSystemPrompt } from './promptTemplates';

export type LlmMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmMessageContentPart[];
}

export interface AssembleContextInput {
  bookTitle: string;
  bookAuthor: string;
  tocOutline: string;
  profile: BookProfile;
  globalReadingGoal?: string;
  scope: ContextScope;
  question: string;
  quotes: Quote[];
  history: ChatMessage[];
  currentChapterTitle: string;
  readingProgress: number;
  chapterContextText?: string;
  chapterContextStrategy?: 'full_chapter' | 'window';
  chapterContextTruncated?: boolean;
  viewportContextText?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
}

export interface AssembleContextSuccess {
  ok: true;
  messages: LlmChatMessage[];
  estimatedTokens: number;
  historyTrimmedCount: number;
  chapterTruncated: boolean;
  chapterStrategy?: 'full_chapter' | 'window';
}

export interface AssembleContextFailure {
  ok: false;
  code: LlmErrorCode;
  message: string;
  estimatedTokens: number;
}

export type AssembleContextResult = AssembleContextSuccess | AssembleContextFailure;

export function applyChapterCircuitBreaker(
  rawText: string,
  readingProgress = 0.5,
  maxChars = CHAPTER_MAX_CHARS,
  halfWindowChars = CHAPTER_FALLBACK_WINDOW_HALF_CHARS
): { text: string; truncated: boolean; strategy: 'full_chapter' | 'window' } {
  const cleaned = rawText.trim();
  if (cleaned.length <= maxChars) {
    return { text: cleaned, truncated: false, strategy: 'full_chapter' };
  }
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(readingProgress) ? readingProgress : 0.5));
  const center = Math.floor(cleaned.length * clampedRatio);
  const start = Math.max(0, center - halfWindowChars);
  const end = Math.min(cleaned.length, center + halfWindowChars);
  const slice = cleaned.slice(start, end).trim();
  return {
    text: slice,
    truncated: true,
    strategy: 'window'
  };
}

/**
 * Normalizes raw thread history into strictly alternating user/assistant turns.
 * - Drops messages with status === 'error' or empty content
 * - Merges or drops consecutive same-role messages
 * - Ensures sequence starts with 'user' and ends with 'assistant' (ready for next 'user')
 * - Caps at MAX_HISTORY_TURNS pairs (12 messages)
 */
export function normalizeHistoryTurns(
  history: ChatMessage[],
  maxTurns = MAX_HISTORY_TURNS
): Array<{ user: LlmChatMessage; assistant: LlmChatMessage }> {
  const valid = history.filter(
    (m) => m.status !== 'error' && m.content && m.content.trim().length > 0
  );

  const pairs: Array<{ user: LlmChatMessage; assistant: LlmChatMessage }> = [];
  let pendingUserContent: string | null = null;

  for (const msg of valid) {
    if (msg.role === 'user') {
      // If two user messages appear consecutively without an assistant reply, keep the latest user message
      // (the older unanswered one is dropped to preserve strict alternation).
      pendingUserContent = formatHistoryUserMessage(msg);
    } else if (msg.role === 'assistant') {
      if (pendingUserContent !== null) {
        pairs.push({
          user: { role: 'user', content: pendingUserContent },
          assistant: { role: 'assistant', content: msg.content.trim() }
        });
        pendingUserContent = null;
      }
      // Stray assistant message without preceding user is ignored
    }
  }

  if (pairs.length > maxTurns) {
    return pairs.slice(pairs.length - maxTurns);
  }
  return pairs;
}

function formatHistoryUserMessage(msg: ChatMessage): string {
  // Never re-embed full chapter text or raw base64 screenshots in history turns
  if (msg.quotes && msg.quotes.length > 0) {
    const quoteBlocks = msg.quotes
      .map((q, idx) =>
        q.imageDataUrl
          ? `[图片引用 ${idx + 1}（${q.chapterTitle || 'PDF 截图'}）]`
          : `[引用 ${idx + 1}] ${q.selectedText.trim()}`
      )
      .join('\n');
    return `${quoteBlocks}\n\n${msg.content.trim()}`;
  }
  return msg.content.trim();
}

function buildDynamicUserMessage(params: {
  scope: ContextScope;
  question: string;
  quotes: Quote[];
  currentChapterTitle: string;
  readingProgress: number;
  viewportContextText?: string;
  includeSurrounding: boolean;
}): string | LlmMessageContentPart[] {
  const {
    scope,
    question,
    quotes,
    currentChapterTitle,
    readingProgress,
    viewportContextText,
    includeSurrounding
  } = params;

  const pct = Math.round(Math.max(0, Math.min(1, readingProgress)) * 100);
  const parts: string[] = [];
  parts.push(`【当前阅读位置】章节：${currentChapterTitle || '未知章节'}（进度 ${pct}%）`);

  const imageQuotes: Quote[] = [];
  if (quotes.length > 0) {
    const quoteSections = quotes.map((q, i) => {
      if (q.imageDataUrl) {
        imageQuotes.push(q);
        return `--- 图片引用 ${i + 1}（${q.chapterTitle || currentChapterTitle || 'PDF 截图'}）---\n（详见随附截图 ${imageQuotes.length}）`;
      }
      const lines: string[] = [];
      lines.push(`--- 引用 ${i + 1}（${q.chapterTitle || currentChapterTitle || '正文'}）---`);
      if (includeSurrounding && q.surroundingBefore.trim()) {
        lines.push(`<context_before>\n${q.surroundingBefore.trim()}\n</context_before>`);
      }
      lines.push(`<quote>\n${q.selectedText.trim()}\n</quote>`);
      if (includeSurrounding && q.surroundingAfter.trim()) {
        lines.push(`<context_after>\n${q.surroundingAfter.trim()}\n</context_after>`);
      }
      return lines.join('\n');
    });
    parts.push(`【用户选中的引用材料】\n${quoteSections.join('\n\n')}`);
  } else if (scope === 'selection_with_context' && viewportContextText?.trim()) {
    parts.push(`【当前视口附近正文】\n<viewport_context>\n${viewportContextText.trim()}\n</viewport_context>`);
  }

  parts.push(`【用户提问】\n${question.trim()}`);
  const textBody = parts.join('\n\n');

  if (imageQuotes.length === 0) {
    return textBody;
  }

  return [
    { type: 'text', text: textBody },
    ...imageQuotes.map((q) => ({
      type: 'image_url' as const,
      image_url: { url: q.imageDataUrl! }
    }))
  ];
}

function estimateContentTokens(content: string | LlmMessageContentPart[]): number {
  if (typeof content === 'string') {
    return estimateTokens(content, MESSAGE_TOKEN_OVERHEAD);
  }
  let total = MESSAGE_TOKEN_OVERHEAD;
  for (const part of content) {
    if (part.type === 'text') {
      total += estimateTokens(part.text, 0);
    } else if (part.type === 'image_url') {
      total += IMAGE_TOKEN_ESTIMATE;
    }
  }
  return total;
}

function totalMessageTokens(messages: LlmChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateContentTokens(m.content), 0);
}

export function assembleChatContext(input: AssembleContextInput): AssembleContextResult {
  const contextWindow = input.contextWindow || DEFAULT_CONTEXT_WINDOW;
  const maxOutputTokens = input.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
  const rawBudget = Math.max(512, contextWindow - maxOutputTokens);
  const availableInputTokens = Math.floor(rawBudget * (1 - TOKEN_SAFETY_MARGIN));

  if (input.scope === 'quotes_only' && input.quotes.length === 0) {
    return {
      ok: false,
      code: 'CONTEXT_TOO_LONG',
      message: '“仅引用”模式下至少需要添加一条引用原文。',
      estimatedTokens: 0
    };
  }

  // 1. Base system prompt (book-level Prefix Cache layer 1 — NO currentChapter or readingProgress!)
  const baseSystemPrompt = renderChatSystemPrompt({
    bookTitle: input.bookTitle,
    bookAuthor: input.bookAuthor,
    tocOutline: input.tocOutline,
    profile: input.profile,
    globalReadingGoal: input.globalReadingGoal
  });

  // Check mandatory core budget: Priority 1 (baseSystem) + 2 (question) + 3 (ALL Quote.selectedText)
  const mandatoryUserContent = buildDynamicUserMessage({
    scope: input.scope,
    question: input.question,
    quotes: input.quotes,
    currentChapterTitle: input.currentChapterTitle,
    readingProgress: input.readingProgress,
    includeSurrounding: false
  });

  const mandatoryTokens = totalMessageTokens([
    { role: 'system', content: baseSystemPrompt },
    { role: 'user', content: mandatoryUserContent }
  ]);

  if (mandatoryTokens > availableInputTokens) {
    return {
      ok: false,
      code: 'CONTEXT_TOO_LONG',
      message: `基础设定、问题与全部引用原文合计约 ${mandatoryTokens} tokens，已超出模型可用输入上限（${availableInputTokens} tokens）。请缩小选区或更换更大上下文模型。`,
      estimatedTokens: mandatoryTokens
    };
  }

  // 2. Optional chapter-level Prefix Cache layer 2 (appended to the SAME single system message)
  let systemContent = baseSystemPrompt;
  let chapterTruncated = Boolean(input.chapterContextTruncated);
  let chapterStrategy: 'full_chapter' | 'window' | undefined = input.chapterContextStrategy;

  if (input.scope === 'current_chapter' && input.chapterContextText?.trim()) {
    const breaker = applyChapterCircuitBreaker(input.chapterContextText, input.readingProgress);
    chapterTruncated = chapterTruncated || breaker.truncated;
    chapterStrategy = breaker.truncated
      ? 'window'
      : input.chapterContextStrategy || breaker.strategy;

    const chapterLabel =
      chapterStrategy === 'window'
        ? `当前位置周边窗口（${input.currentChapterTitle || '正文'}）`
        : `当前章节全文（${input.currentChapterTitle || '正文'}）`;

    systemContent = `${baseSystemPrompt}\n\n---\n\n【${chapterLabel}】\n<chapter_context>\n${breaker.text}\n</chapter_context>`;
  }

  // 3. Build current user message with surrounding context if applicable
  const includeSurrounding = input.scope !== 'quotes_only';
  let currentUserContent = buildDynamicUserMessage({
    scope: input.scope,
    question: input.question,
    quotes: input.quotes,
    currentChapterTitle: input.currentChapterTitle,
    readingProgress: input.readingProgress,
    viewportContextText: input.viewportContextText,
    includeSurrounding
  });

  let baseWithContextTokens = totalMessageTokens([
    { role: 'system', content: systemContent },
    { role: 'user', content: currentUserContent }
  ]);

  // If over budget due to surrounding/viewport context in selection_with_context mode, drop surrounding before failing (quotes are NEVER truncated)
  if (baseWithContextTokens > availableInputTokens && input.scope === 'selection_with_context') {
    currentUserContent = mandatoryUserContent;
    baseWithContextTokens = totalMessageTokens([
      { role: 'system', content: systemContent },
      { role: 'user', content: currentUserContent }
    ]);
  }

  // If still over budget in current_chapter mode, block sending and instruct user to switch mode
  if (baseWithContextTokens > availableInputTokens) {
    return {
      ok: false,
      code: 'CONTEXT_TOO_LONG',
      message: `附带当前章上下文后约 ${baseWithContextTokens} tokens，超出模型可用输入上限（${availableInputTokens} tokens）。请切换为“选区 + 周边”模式或更换更大上下文窗口的模型。`,
      estimatedTokens: baseWithContextTokens
    };
  }

  // 4. Add normalized history turns, pruning oldest turns first if needed
  const allPairs = normalizeHistoryTurns(input.history, MAX_HISTORY_TURNS);
  const keptPairs = [...allPairs];
  let historyTrimmedCount = 0;

  while (keptPairs.length > 0) {
    const candidateMessages: LlmChatMessage[] = [
      { role: 'system', content: systemContent },
      ...keptPairs.flatMap((p) => [p.user, p.assistant]),
      { role: 'user', content: currentUserContent }
    ];
    if (totalMessageTokens(candidateMessages) <= availableInputTokens) {
      break;
    }
    keptPairs.shift();
    historyTrimmedCount += 1;
  }

  const finalMessages: LlmChatMessage[] = [
    { role: 'system', content: systemContent },
    ...keptPairs.flatMap((p) => [p.user, p.assistant]),
    { role: 'user', content: currentUserContent }
  ];

  return {
    ok: true,
    messages: finalMessages,
    estimatedTokens: totalMessageTokens(finalMessages),
    historyTrimmedCount,
    chapterTruncated,
    chapterStrategy
  };
}
