import { describe, expect, it } from 'vitest';
import {
  CHAPTER_MAX_CHARS,
  estimateTokens
} from '../../src/shared/constants';
import type { BookProfile, ChatMessage, Quote } from '../../src/shared/types';
import {
  applyChapterCircuitBreaker,
  assembleChatContext,
  normalizeHistoryTurns
} from '../../src/main/services/contextAssembler';

const sampleProfile: BookProfile = {
  bookId: 'book-1',
  summary: '本书探讨分布式系统的可靠性与一致性。',
  domainContext: '计算机科学 / 分布式系统',
  glossary: 'Consensus：共识算法\nLinearizability：线性一致性',
  readingGoal: '关注核心权衡与工程边界',
  customInstructions: '',
  updatedAt: 1000
};

function makeQuote(text: string): Quote {
  return {
    id: 'q1',
    selectedText: text,
    surroundingBefore: '前文铺垫内容。',
    surroundingAfter: '后文展开说明。',
    chapterTitle: '第 3 章 复制',
    locationHint: { format: 'epub', progress: 0.25 },
    createdAt: 1000
  };
}

function makeMsg(
  role: 'user' | 'assistant',
  content: string,
  status: ChatMessage['status'] = 'completed',
  id = Math.random().toString()
): ChatMessage {
  return {
    id,
    bookId: 'book-1',
    threadId: 't1',
    role,
    content,
    quotes: [],
    status,
    createdAt: Date.now()
  };
}

describe('ContextAssembler & Prefix Caching', () => {
  it('estimates CJK and Latin tokens conservatively per spec formula', () => {
    expect(estimateTokens('你好世界', 0)).toBe(Math.ceil(4 * 1.5)); // 6
    expect(estimateTokens('hello world', 0)).toBe(Math.ceil(11 * 0.35)); // 4
    expect(estimateTokens('测试test', 16)).toBe(Math.ceil(2 * 1.5 + 4 * 0.35) + 16);
  });

  it('keeps exactly one system message and byte-identical prefix across same-chapter turns', () => {
    const chapterText = '这是第三章的完整正文内容，讨论主从复制与异步复制的权衡。'.repeat(20);

    const turn1 = assembleChatContext({
      bookTitle: 'DDIA',
      bookAuthor: 'Martin Kleppmann',
      tocOutline: '- 第 1 章\n- 第 3 章 复制',
      profile: sampleProfile,
      scope: 'current_chapter',
      question: '异步复制有什么风险？',
      quotes: [makeQuote('异步复制可能导致数据丢失')],
      history: [],
      currentChapterTitle: '第 3 章 复制',
      readingProgress: 0.2,
      chapterContextText: chapterText
    });

    const turn2 = assembleChatContext({
      bookTitle: 'DDIA',
      bookAuthor: 'Martin Kleppmann',
      tocOutline: '- 第 1 章\n- 第 3 章 复制',
      profile: sampleProfile,
      scope: 'current_chapter',
      question: '那半同步复制如何缓解？',
      quotes: [],
      history: [
        makeMsg('user', '异步复制有什么风险？'),
        makeMsg('assistant', '主节点宕机时未同步的写入可能丢失。')
      ],
      currentChapterTitle: '第 3 章 复制',
      readingProgress: 0.35, // readingProgress changed, system message MUST remain identical!
      chapterContextText: chapterText
    });

    expect(turn1.ok).toBe(true);
    expect(turn2.ok).toBe(true);
    if (!turn1.ok || !turn2.ok) return;

    // Single system message only
    expect(turn1.messages.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(turn2.messages.filter((m) => m.role === 'system')).toHaveLength(1);

    // Same-chapter consecutive turns have byte-identical system message (Prefix Cache hit!)
    expect(turn1.messages[0].content).toBe(turn2.messages[0].content);
    // Reading progress is in dynamic user message, NOT in system message
    expect(turn1.messages[0].content).not.toContain('20%');
    expect(turn2.messages[0].content).not.toContain('35%');
    expect(turn2.messages[turn2.messages.length - 1].content).toContain('35%');
  });

  it('keeps book-level system prefix free of currentChapterTitle in selection_with_context mode', () => {
    const res = assembleChatContext({
      bookTitle: 'DDIA',
      bookAuthor: 'Martin Kleppmann',
      tocOutline: '- 第 1 章',
      profile: sampleProfile,
      scope: 'selection_with_context',
      question: '解释这段话',
      quotes: [makeQuote('原文片段')],
      history: [],
      currentChapterTitle: '第 9 章 唯一章节标识XYZ',
      readingProgress: 0.88
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.messages[0].content).not.toContain('唯一章节标识XYZ');
    expect(res.messages[0].content).not.toContain('88%');
    expect(res.messages[res.messages.length - 1].content).toContain('唯一章节标识XYZ');
  });

  it('triggers 15,000 char single-chapter circuit breaker and downgrades to +-4000 window', () => {
    const hugeChapter = 'A'.repeat(CHAPTER_MAX_CHARS + 5000);
    const broken = applyChapterCircuitBreaker(hugeChapter, 0.5);
    expect(broken.truncated).toBe(true);
    expect(broken.strategy).toBe('window');
    expect(broken.text.length).toBeLessThanOrEqual(8000);

    const res = assembleChatContext({
      bookTitle: 'Long Book',
      bookAuthor: 'Author',
      tocOutline: '- Ch 1',
      profile: sampleProfile,
      scope: 'current_chapter',
      question: '总结核心观点',
      quotes: [],
      history: [],
      currentChapterTitle: 'Ch 1',
      readingProgress: 0.5,
      chapterContextText: hugeChapter
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.chapterTruncated).toBe(true);
    expect(res.chapterStrategy).toBe('window');
    expect(res.messages[0].content.length).toBeLessThan(12000);
  });

  it('normalizes history to strict user/assistant alternation, drops errors, and caps at 6 turns', () => {
    const messy: ChatMessage[] = [
      makeMsg('assistant', '孤立的助手消息'),
      makeMsg('user', '未得到回复的问题1'),
      makeMsg('user', '问题2'),
      makeMsg('assistant', '回答2'),
      makeMsg('user', '触发报错的问题3'),
      makeMsg('assistant', '失败', 'error'),
      ...Array.from({ length: 8 }, (_, idx) => [
        makeMsg('user', `历史问题 ${idx}`),
        makeMsg('assistant', `历史回答 ${idx}`)
      ]).flat()
    ];

    const pairs = normalizeHistoryTurns(messy, 6);
    expect(pairs).toHaveLength(6);
    expect(pairs[0].user.content).toBe('历史问题 2');
    expect(pairs[5].assistant.content).toBe('历史回答 7');

    // Verify assembled messages strictly alternate user/assistant after system
    const assembled = assembleChatContext({
      bookTitle: 'Test',
      bookAuthor: 'Author',
      tocOutline: '',
      profile: sampleProfile,
      scope: 'selection_with_context',
      question: '最新问题',
      quotes: [],
      history: messy,
      currentChapterTitle: 'Ch 1',
      readingProgress: 0.1
    });

    expect(assembled.ok).toBe(true);
    if (!assembled.ok) return;
    const roles = assembled.messages.map((m) => m.role);
    expect(roles[0]).toBe('system');
    for (let i = 1; i < roles.length; i++) {
      expect(roles[i]).toBe(i % 2 === 1 ? 'user' : 'assistant');
    }
    expect(roles[roles.length - 1]).toBe('user');
  });

  it('blocks sending instead of silently truncating when Quote.selectedText exceeds budget', () => {
    const hugeQuote = makeQuote('这是一段非常长的引用原文。'.repeat(2000));
    const res = assembleChatContext({
      bookTitle: 'Test',
      bookAuthor: 'Author',
      tocOutline: '',
      profile: sampleProfile,
      scope: 'quotes_only',
      question: '请分析',
      quotes: [hugeQuote],
      history: [],
      currentChapterTitle: 'Ch 1',
      readingProgress: 0.1,
      contextWindow: 4096,
      maxOutputTokens: 1024
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('CONTEXT_TOO_LONG');
  });

  it('prunes oldest history turns first when approaching token budget', () => {
    const history: ChatMessage[] = [];
    for (let i = 0; i < 6; i++) {
      history.push(makeMsg('user', `问题 ${i}: ` + '长文本背景说明。'.repeat(60)));
      history.push(makeMsg('assistant', `回答 ${i}: ` + '详细分析内容。'.repeat(60)));
    }

    const res = assembleChatContext({
      bookTitle: 'Test',
      bookAuthor: 'Author',
      tocOutline: '',
      profile: sampleProfile,
      scope: 'selection_with_context',
      question: '简短新问题',
      quotes: [makeQuote('短引用')],
      history,
      currentChapterTitle: 'Ch 1',
      readingProgress: 0.5,
      contextWindow: 4096,
      maxOutputTokens: 1024
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.historyTrimmedCount).toBeGreaterThan(0);
    // Remaining messages still strictly alternate
    const roles = res.messages.map((m) => m.role);
    expect(roles[roles.length - 1]).toBe('user');
  });

  it('builds OpenAI Vision content parts for PDF snip image quotes and strips base64 from history', () => {
    const imgDataUrl = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    const imgQuote: Quote = {
      id: 'q-img',
      selectedText: '[PDF 框选截图 · 第 2 页]',
      imageDataUrl: imgDataUrl,
      surroundingBefore: '',
      surroundingAfter: '',
      chapterTitle: '第 2 页（截图）',
      locationHint: { format: 'pdf', pageNumber: 2, progress: 0.2 },
      createdAt: 1000
    };

    const res = assembleChatContext({
      bookTitle: 'Paper PDF',
      bookAuthor: 'Researcher',
      tocOutline: '',
      profile: sampleProfile,
      scope: 'quotes_only',
      question: '请解释图中的公式含义',
      quotes: [imgQuote],
      history: [
        {
          ...makeMsg('user', '上一轮的截图问题'),
          quotes: [imgQuote]
        },
        makeMsg('assistant', '上一轮的回答')
      ],
      currentChapterTitle: '第 2 页',
      readingProgress: 0.2
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // History turn must NOT re-embed raw base64 data URLs
    const histUser = res.messages[1];
    expect(typeof histUser.content).toBe('string');
    expect(histUser.content as string).not.toContain('data:image/');

    // Current user turn MUST be a multimodal array containing text + image_url
    const currUser = res.messages[res.messages.length - 1];
    expect(Array.isArray(currUser.content)).toBe(true);
    const parts = currUser.content as Array<{ type: string; image_url?: { url: string } }>;
    expect(parts[0].type).toBe('text');
    expect(parts[1]).toEqual({ type: 'image_url', image_url: { url: imgDataUrl } });
  });
});
