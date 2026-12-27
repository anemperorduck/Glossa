import type { Quote, ReaderThemeOptions, TocItem, TranslateMode } from './types';

export const CHAPTER_MAX_CHARS = 15000;
export const CHAPTER_FALLBACK_WINDOW_HALF_CHARS = 4000;
export const SURROUNDING_MAX_CHARS = 800;
export const TOC_OUTLINE_MAX_CHARS = 1500;
export const OPENING_EXCERPT_MAX_CHARS = 3000;
export const MAX_HISTORY_TURNS = 6; // 6 turns = 12 messages
export const MAX_HISTORY_MESSAGES = MAX_HISTORY_TURNS * 2;
export const DEFAULT_CONTEXT_WINDOW = 32768;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
export const TOKEN_SAFETY_MARGIN = 0.1;
export const MESSAGE_TOKEN_OVERHEAD = 16;
export const IMAGE_TOKEN_ESTIMATE = 768;

export const PDF_HEADER_FOOTER_CUTOFF_RATIO = 0.06;
export const PDF_LINE_MERGE_THRESHOLD = 1.4;
export const PDF_CHAPTER_WINDOW_PAGES = 8;

export const DEFAULT_TARGET_LANG = '简体中文';
export const DEFAULT_GLOBAL_READING_GOAL = '先给清晰结论，再展开解释；语言与用户提问保持一致';

export const DEFAULT_READER_THEME: ReaderThemeOptions = {
  fontSize: 17,
  lineHeight: 1.75,
  theme: 'light',
  flow: 'scrolled'
};

export const PROMPT_VERSIONS = {
  CHAT: 'CHAT_PROMPT_V1',
  TRANSLATE_WORD: 'TRANSLATE_WORD_PROMPT_V1',
  TRANSLATE_SENTENCE: 'TRANSLATE_SENTENCE_PROMPT_V1',
  TRANSLATE_IMAGE: 'TRANSLATE_IMAGE_PROMPT_V1',
  ANALYZE_SENTENCE: 'ANALYZE_SENTENCE_PROMPT_V1',
  BOOK_PROFILE_GEN: 'BOOK_PROFILE_GEN_V1'
} as const;

export const SUPPORTED_BOOK_EXTENSIONS = ['epub', 'mobi', 'azw3', 'pdf', 'txt'] as const;

const CJK_REGEX = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/g;

/**
 * Conservative token estimator per spec §5.2:
 * Math.ceil(cjkChars * 1.5 + nonCjkChars * 0.35) + overhead
 */
export function estimateTokens(text: string, overhead = 0): number {
  if (!text) return overhead;
  const cjkMatches = text.match(CJK_REGEX);
  const cjkChars = cjkMatches ? cjkMatches.length : 0;
  const nonCjkChars = text.length - cjkChars;
  return Math.ceil(cjkChars * 1.5 + nonCjkChars * 0.35) + overhead;
}

/**
 * Automatic word/phrase vs sentence detection per spec §4.4:
 * Primarily Latin characters, <= 4 whitespace-separated tokens, and no sentence-ending punctuation (. ! ?).
 */
export function detectTranslateMode(rawText: string): TranslateMode {
  const text = rawText.trim();
  if (!text) return 'sentence';

  // Sentence-ending punctuation check
  if (/[.!?。！？]/.test(text)) {
    return 'sentence';
  }

  // Must not contain newlines indicating multi-line paragraph
  if (/[\r\n]/.test(text)) {
    return 'sentence';
  }

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) {
    return 'sentence';
  }

  // Count Latin letters vs total non-whitespace/non-punctuation characters
  const lettersOnly = text.replace(/[\s'’\-–—,;:()[\]"]/g, '');
  if (!lettersOnly) return 'sentence';
  const latinMatches = lettersOnly.match(/[A-Za-z\u00C0-\u024F]/g);
  const latinCount = latinMatches ? latinMatches.length : 0;

  if (latinCount / lettersOnly.length >= 0.7) {
    return 'word';
  }
  return 'sentence';
}

export function normalizeContextForCache(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function flattenTocOutline(toc: TocItem[], maxChars = TOC_OUTLINE_MAX_CHARS): string {
  if (!toc || toc.length === 0) return '（无目录）';

  const renderAtMaxLevel = (items: TocItem[], maxLevel: number): string[] => {
    const lines: string[] = [];
    const walk = (nodes: TocItem[], depth: number): void => {
      for (const node of nodes) {
        const effectiveLevel = Math.max(depth, node.level || 0);
        if (effectiveLevel <= maxLevel) {
          const indent = '  '.repeat(effectiveLevel);
          lines.push(`${indent}- ${node.title.trim()}`);
        }
        if (node.children && node.children.length > 0 && effectiveLevel < maxLevel) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(items, 0);
    return lines;
  };

  // Try full tree, then prefer level <= 2, then level <= 1, then truncate
  for (const levelLimit of [10, 2, 1, 0]) {
    const joined = renderAtMaxLevel(toc, levelLimit).join('\n');
    if (joined.length <= maxChars) {
      return joined || '（无目录）';
    }
  }

  const topLevel = renderAtMaxLevel(toc, 1).join('\n');
  return `${topLevel.slice(0, maxChars - 12)}\n...（目录已截断）`;
}

export function formatQuoteAsMarkdown(quote: Quote, bookTitle: string, bookAuthor?: string): string {
  const quotedLines = quote.selectedText
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  const sourceParts = [`《${bookTitle}》`];
  if (bookAuthor && bookAuthor.trim()) {
    sourceParts.push(bookAuthor.trim());
  }
  if (quote.chapterTitle && quote.chapterTitle.trim()) {
    sourceParts.push(quote.chapterTitle.trim());
  }
  return `${quotedLines}\n>\n> —— ${sourceParts.join(' · ')}`;
}

export function formatQuotesAsMarkdown(quotes: Quote[], bookTitle: string, bookAuthor?: string): string {
  return quotes.map((q) => formatQuoteAsMarkdown(q, bookTitle, bookAuthor)).join('\n\n');
}

export const LLM_ERROR_MESSAGES: Record<string, string> = {
  AUTH_ERROR: '认证失败，请检查 API Key 是否正确或已失效。',
  MODEL_NOT_FOUND: '未找到指定模型，请检查 Model ID 是否正确。',
  RATE_LIMIT: '请求频率超限（429），请稍后重试。',
  INSUFFICIENT_QUOTA: '账户额度不足，请检查服务商余额或配额。',
  CONTEXT_TOO_LONG: '上下文超出模型限制，请缩小选区或切换为“选区 + 周边”模式。',
  TIMEOUT: '请求超时，请检查网络连接或服务端响应状态。',
  NETWORK_ERROR: '网络连接失败，请检查 Base URL 及本地网络设置。',
  STREAM_INTERRUPTED: '流式传输意外中断，已保留当前已接收内容。',
  ABORTED: '已停止生成。'
};
