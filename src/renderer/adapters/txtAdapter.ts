import {
  CHAPTER_FALLBACK_WINDOW_HALF_CHARS,
  CHAPTER_MAX_CHARS,
  SURROUNDING_MAX_CHARS
} from '../../shared/constants';
import type {
  AnchorRect,
  ChapterContextResult,
  LocationHint,
  ReaderAdapter,
  ReaderMountResult,
  ReaderThemeOptions,
  SearchMatch,
  SelectionSnapshot,
  TocItem
} from '../../shared/types';
import { resolveReaderShortcut } from '../hooks/shortcutMachine';

interface TxtSection {
  index: number;
  title: string;
  paragraphs: string[];
  rawText: string;
  charOffset: number;
}

const CHAPTER_HEADING_RE =
  /^(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷部篇节集][\s　:：\-—].{0,40}|第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷部篇节集]|(?:Chapter|CHAPTER|Part|PART|Section|SECTION)\s+(?:[0-9]+|[IVXLCDM]+)(?:[\s:.\-—].{0,60})?|(?:序章|前言|引言|引子|尾声|后记|番外|Prologue|PROLOGUE|Epilogue|EPILOGUE|Preface|PREFACE|Introduction|INTRODUCTION))$/;

export function splitTxtIntoSections(fullText: string): { sections: TxtSection[]; hasExplicitChapters: boolean } {
  const normalized = fullText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const headingIndices: Array<{ lineIdx: number; title: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length > 0 && trimmed.length <= 64 && CHAPTER_HEADING_RE.test(trimmed)) {
      headingIndices.push({ lineIdx: i, title: trimmed });
    }
  }

  // Use heuristic chapters when at least 2 headings are detected
  if (headingIndices.length >= 2) {
    const sections: TxtSection[] = [];
    let charCursor = 0;

    // Leading preface before first heading
    if (headingIndices[0].lineIdx > 0) {
      const preText = lines.slice(0, headingIndices[0].lineIdx).join('\n').trim();
      if (preText.length > 0) {
        const paragraphs = splitParagraphs(preText);
        sections.push({
          index: sections.length,
          title: '卷首',
          paragraphs,
          rawText: paragraphs.join('\n\n'),
          charOffset: charCursor
        });
        charCursor += preText.length + 1;
      }
    }

    for (let h = 0; h < headingIndices.length; h++) {
      const startLine = headingIndices[h].lineIdx;
      const endLine = h + 1 < headingIndices.length ? headingIndices[h + 1].lineIdx : lines.length;
      const bodyText = lines.slice(startLine + 1, endLine).join('\n').trim();
      const paragraphs = splitParagraphs(bodyText);
      const rawText = paragraphs.join('\n\n');
      sections.push({
        index: sections.length,
        title: headingIndices[h].title,
        paragraphs,
        rawText,
        charOffset: charCursor
      });
      charCursor += rawText.length + 1;
    }

    return { sections, hasExplicitChapters: true };
  }

  // Fallback: chunk into virtual sections of ~8000 chars on paragraph boundaries
  const allParagraphs = splitParagraphs(normalized);
  const sections: TxtSection[] = [];
  let bucket: string[] = [];
  let bucketLen = 0;
  let charCursor = 0;

  for (const para of allParagraphs) {
    if (bucket.length > 0 && bucketLen + para.length > 8000) {
      const rawText = bucket.join('\n\n');
      sections.push({
        index: sections.length,
        title: `第 ${sections.length + 1} 节`,
        paragraphs: bucket,
        rawText,
        charOffset: charCursor
      });
      charCursor += rawText.length + 2;
      bucket = [];
      bucketLen = 0;
    }
    bucket.push(para);
    bucketLen += para.length + 2;
  }

  if (bucket.length > 0 || sections.length === 0) {
    const rawText = bucket.join('\n\n');
    sections.push({
      index: sections.length,
      title: sections.length === 0 ? '全文' : `第 ${sections.length + 1} 节`,
      paragraphs: bucket,
      rawText,
      charOffset: charCursor
    });
  }

  return { sections, hasExplicitChapters: false };
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const THEME_STYLES: Record<ReaderThemeOptions['theme'], { bg: string; fg: string; muted: string }> = {
  light: { bg: '#FFFFFF', fg: '#111827', muted: '#6B7280' },
  dark: { bg: '#141518', fg: '#E5E7EB', muted: '#9CA3AF' },
  paper: { bg: '#F5EFE0', fg: '#2C2418', muted: '#6E5E49' }
};

export class TxtReaderAdapter implements ReaderAdapter {
  readonly format = 'txt' as const;

  private container: HTMLElement | null = null;
  private scrollEl: HTMLDivElement | null = null;
  private articleEl: HTMLElement | null = null;
  private sections: TxtSection[] = [];
  private hasExplicitChapters = false;
  private totalChars = 1;
  private currentSectionIdx = 0;
  private bookId = '';
  private themeOpts: ReaderThemeOptions = { fontSize: 17, lineHeight: 1.75, theme: 'light' };

  private locationListeners = new Set<(loc: LocationHint) => void>();
  private shortcutListeners = new Set<(action: 'quote' | 'translate', snapshot: SelectionSnapshot) => void>();
  private contextMenuListeners = new Set<(pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void>();
  private wheelZoomListeners = new Set<(deltaY: number) => void>();
  private cleanupFns: Array<() => void> = [];

  constructor(private readonly decodedLoader: (bookId: string) => Promise<{ text: string; encoding: string }>) {}

  async mount(
    container: HTMLElement,
    bookUrl: string,
    initialLocation?: LocationHint
  ): Promise<ReaderMountResult> {
    this.container = container;
    this.bookId = extractBookIdFromUrl(bookUrl);

    const { text } = await this.decodedLoader(this.bookId);
    const parsed = splitTxtIntoSections(text);
    this.sections = parsed.sections;
    this.hasExplicitChapters = parsed.hasExplicitChapters;
    this.totalChars = Math.max(
      1,
      this.sections.reduce((acc, s) => acc + s.rawText.length, 0)
    );

    const scrollEl = document.createElement('div');
    scrollEl.className = 'glossa-txt-scroll h-full w-full overflow-y-auto px-8 py-10 outline-none';
    scrollEl.tabIndex = 0;

    const articleEl = document.createElement('article');
    articleEl.className = 'mx-auto max-w-[720px] select-text pb-24';

    scrollEl.appendChild(articleEl);
    container.innerHTML = '';
    container.appendChild(scrollEl);

    this.scrollEl = scrollEl;
    this.articleEl = articleEl;

    this.applyTheme(this.themeOpts);

    // Event bindings
    const onScroll = (): void => {
      this.emitLocation();
    };
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    this.cleanupFns.push(() => scrollEl.removeEventListener('scroll', onScroll));

    // Highest-priority Ctrl/Cmd + Wheel font-size zoom
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY !== 0) {
        for (const cb of this.wheelZoomListeners) {
          cb(e.deltaY);
        }
      }
    };
    scrollEl.addEventListener('wheel', onWheel, { passive: false, capture: true });
    this.cleanupFns.push(() => scrollEl.removeEventListener('wheel', onWheel, true));

    const onKeyDown = (e: KeyboardEvent): void => {
      const snap = this.getCurrentSelection();
      const intent = resolveReaderShortcut(e, {
        hasReaderSelection: Boolean(snap),
        activeElement: document.activeElement
      });
      if ((intent === 'quote' || intent === 'translate') && snap) {
        e.preventDefault();
        e.stopPropagation();
        for (const cb of this.shortcutListeners) {
          cb(intent, snap);
        }
      }
    };
    scrollEl.addEventListener('keydown', onKeyDown);
    this.cleanupFns.push(() => scrollEl.removeEventListener('keydown', onKeyDown));

    // Freeze SelectionSnapshot immediately when contextmenu fires (spec §4.2)
    const onContextMenu = (e: MouseEvent): void => {
      const snap = this.getCurrentSelection();
      if (!snap) return;
      e.preventDefault();
      for (const cb of this.contextMenuListeners) {
        cb({ x: e.clientX, y: e.clientY }, snap);
      }
    };
    scrollEl.addEventListener('contextmenu', onContextMenu);
    this.cleanupFns.push(() => scrollEl.removeEventListener('contextmenu', onContextMenu));

    // Initial section render
    if (initialLocation) {
      await this.goTo(initialLocation);
    } else {
      this.renderSection(0, 0);
    }

    const toc: TocItem[] = this.sections.map((sec) => ({
      id: `txt-sec-${sec.index}`,
      title: sec.title,
      level: 0,
      location: {
        format: 'txt',
        sectionIndex: sec.index,
        scrollOffset: 0,
        progress: sec.charOffset / this.totalChars
      }
    }));

    return {
      toc,
      isFixedLayout: false,
      hasTextLayer: true
    };
  }

  destroy(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.container = null;
    this.scrollEl = null;
    this.articleEl = null;
    this.locationListeners.clear();
    this.shortcutListeners.clear();
    this.contextMenuListeners.clear();
    this.wheelZoomListeners.clear();
  }

  async goTo(location: LocationHint): Promise<void> {
    if (this.sections.length === 0) return;

    let targetIdx = 0;
    if (typeof location.sectionIndex === 'number' && location.sectionIndex >= 0) {
      targetIdx = Math.min(this.sections.length - 1, location.sectionIndex);
    } else if (typeof location.progress === 'number') {
      const targetChar = Math.max(0, Math.min(1, location.progress)) * this.totalChars;
      for (let i = this.sections.length - 1; i >= 0; i--) {
        if (this.sections[i].charOffset <= targetChar) {
          targetIdx = i;
          break;
        }
      }
    }

    this.renderSection(targetIdx, location.scrollOffset ?? 0);
  }

  async nextSection(): Promise<void> {
    if (this.currentSectionIdx + 1 < this.sections.length) {
      this.renderSection(this.currentSectionIdx + 1, 0);
    }
  }

  async prevSection(): Promise<void> {
    if (this.currentSectionIdx > 0) {
      this.renderSection(this.currentSectionIdx - 1, 0);
    }
  }

  applyTheme(opts: ReaderThemeOptions): void {
    this.themeOpts = opts;
    if (!this.scrollEl || !this.articleEl) return;
    const palette = THEME_STYLES[opts.theme] || THEME_STYLES.light;
    this.scrollEl.style.backgroundColor = palette.bg;
    this.scrollEl.style.color = palette.fg;
    this.articleEl.style.fontSize = `${opts.fontSize}px`;
    this.articleEl.style.lineHeight = String(opts.lineHeight);
  }

  getCurrentLocation(): LocationHint {
    const sec = this.sections[this.currentSectionIdx];
    const scrollTop = this.scrollEl?.scrollTop ?? 0;
    const maxScroll = Math.max(1, (this.scrollEl?.scrollHeight ?? 1) - (this.scrollEl?.clientHeight ?? 0));
    const withinSectionRatio = Math.max(0, Math.min(1, scrollTop / maxScroll));
    const charPos = (sec?.charOffset ?? 0) + withinSectionRatio * (sec?.rawText.length ?? 0);

    return {
      format: 'txt',
      sectionIndex: this.currentSectionIdx,
      scrollOffset: Math.round(scrollTop),
      progress: Math.max(0, Math.min(1, charPos / this.totalChars))
    };
  }

  getCurrentSelection(): SelectionSnapshot | null {
    if (!this.container || !this.articleEl) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const range = sel.getRangeAt(0);
    if (!this.articleEl.contains(range.commonAncestorContainer)) return null;

    const selectedText = sel.toString().trim();
    if (!selectedText) return null;

    const containerRect = this.container.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    const anchorRect: AnchorRect = {
      x: rangeRect.left - containerRect.left,
      y: rangeRect.top - containerRect.top,
      width: rangeRect.width,
      height: rangeRect.height
    };

    const { surroundingBefore, surroundingAfter } = this.extractSurroundingParagraphs(range);
    const sec = this.sections[this.currentSectionIdx];

    return {
      selectedText,
      surroundingBefore,
      surroundingAfter,
      chapterTitle: sec?.title || '',
      locationHint: this.getCurrentLocation(),
      anchorRect
    };
  }

  async getCurrentChapterContext(maxChars = CHAPTER_MAX_CHARS): Promise<ChapterContextResult> {
    const sec = this.sections[this.currentSectionIdx];
    if (!sec) {
      return { chapterTitle: '', text: '', truncated: false, strategy: 'full_chapter' };
    }

    if (this.hasExplicitChapters && sec.rawText.length <= maxChars) {
      return {
        chapterTitle: sec.title,
        text: sec.rawText,
        truncated: false,
        strategy: 'full_chapter'
      };
    }

    // Circuit breaker or no explicit chapters -> window around current scroll position
    const scrollRatio = this.getSectionScrollRatio();
    const full = sec.rawText;
    if (full.length <= maxChars) {
      return {
        chapterTitle: sec.title,
        text: full,
        truncated: false,
        strategy: this.hasExplicitChapters ? 'full_chapter' : 'window'
      };
    }

    const center = Math.floor(full.length * scrollRatio);
    const start = Math.max(0, center - CHAPTER_FALLBACK_WINDOW_HALF_CHARS);
    const end = Math.min(full.length, center + CHAPTER_FALLBACK_WINDOW_HALF_CHARS);
    return {
      chapterTitle: sec.title,
      text: full.slice(start, end).trim(),
      truncated: true,
      strategy: 'window'
    };
  }

  async getViewportContext(): Promise<{ chapterTitle: string; text: string }> {
    const sec = this.sections[this.currentSectionIdx];
    if (!sec || !this.articleEl || !this.scrollEl) {
      return { chapterTitle: sec?.title || '', text: '' };
    }

    const scrollRect = this.scrollEl.getBoundingClientRect();
    const pEls = Array.from(this.articleEl.querySelectorAll('p[data-para-idx]'));
    const visible: string[] = [];
    for (const p of pEls) {
      const r = p.getBoundingClientRect();
      if (r.bottom >= scrollRect.top - 80 && r.top <= scrollRect.bottom + 80) {
        const text = p.textContent?.trim();
        if (text) visible.push(text);
      }
      if (visible.join('\n\n').length > 2000) break;
    }

    return {
      chapterTitle: sec.title,
      text: visible.join('\n\n') || sec.paragraphs.slice(0, 5).join('\n\n')
    };
  }

  async getOpeningExcerpt(maxChars: number): Promise<string> {
    const parts: string[] = [];
    let len = 0;
    for (const sec of this.sections) {
      if (len >= maxChars) break;
      const chunk = `${sec.title}\n${sec.rawText}`;
      parts.push(chunk);
      len += chunk.length;
    }
    return parts.join('\n\n').slice(0, maxChars);
  }

  async *search(query: string, signal: AbortSignal): AsyncGenerator<SearchMatch> {
    const needle = query.trim().toLowerCase();
    if (!needle) return;

    let matchCounter = 0;
    for (const sec of this.sections) {
      if (signal.aborted) return;
      const lower = sec.rawText.toLowerCase();
      let fromIndex = 0;

      while (fromIndex < lower.length) {
        if (signal.aborted) return;
        const pos = lower.indexOf(needle, fromIndex);
        if (pos === -1) break;

        const start = Math.max(0, pos - 40);
        const end = Math.min(sec.rawText.length, pos + needle.length + 60);
        const excerpt =
          (start > 0 ? '…' : '') +
          sec.rawText.slice(start, end).replace(/\s+/g, ' ').trim() +
          (end < sec.rawText.length ? '…' : '');

        matchCounter += 1;
        yield {
          id: `txt-match-${sec.index}-${matchCounter}`,
          chapterTitle: sec.title,
          excerpt,
          locationHint: {
            format: 'txt',
            sectionIndex: sec.index,
            scrollOffset: 0,
            progress: (sec.charOffset + pos) / this.totalChars
          }
        };

        fromIndex = pos + needle.length;
        if (matchCounter >= 200) return;
      }

      // Yield to event loop between sections
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onLocationChange(cb: (loc: LocationHint) => void): () => void {
    this.locationListeners.add(cb);
    return () => this.locationListeners.delete(cb);
  }

  onShortcutAction(cb: (action: 'quote' | 'translate', snapshot: SelectionSnapshot) => void): () => void {
    this.shortcutListeners.add(cb);
    return () => this.shortcutListeners.delete(cb);
  }

  onContextMenu(cb: (pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void): () => void {
    this.contextMenuListeners.add(cb);
    return () => this.contextMenuListeners.delete(cb);
  }

  onWheelZoom(cb: (deltaY: number) => void): () => void {
    this.wheelZoomListeners.add(cb);
    return () => this.wheelZoomListeners.delete(cb);
  }

  private renderSection(idx: number, scrollOffset: number): void {
    if (!this.articleEl || !this.scrollEl) return;
    const sec = this.sections[idx];
    if (!sec) return;

    this.currentSectionIdx = idx;
    this.articleEl.innerHTML = '';

    const heading = document.createElement('h1');
    heading.className = 'mb-6 text-xl font-semibold tracking-tight';
    heading.textContent = sec.title;
    this.articleEl.appendChild(heading);

    const frag = document.createDocumentFragment();
    sec.paragraphs.forEach((para, pIdx) => {
      const p = document.createElement('p');
      p.dataset.paraIdx = String(pIdx);
      p.className = 'mb-4 whitespace-pre-wrap';
      p.textContent = para;
      frag.appendChild(p);
    });
    this.articleEl.appendChild(frag);

    this.scrollEl.scrollTop = scrollOffset;
    this.emitLocation();
  }

  private extractSurroundingParagraphs(range: Range): {
    surroundingBefore: string;
    surroundingAfter: string;
  } {
    const sec = this.sections[this.currentSectionIdx];
    if (!sec) return { surroundingBefore: '', surroundingAfter: '' };

    const findParaIndex = (node: Node): number => {
      let curr: Node | null = node;
      while (curr && curr !== this.articleEl) {
        if (curr instanceof HTMLElement && curr.dataset.paraIdx !== undefined) {
          return Number.parseInt(curr.dataset.paraIdx, 10);
        }
        curr = curr.parentNode;
      }
      return -1;
    };

    const startIdx = findParaIndex(range.startContainer);
    const endIdx = findParaIndex(range.endContainer);

    if (startIdx < 0 || endIdx < 0) {
      return { surroundingBefore: '', surroundingAfter: '' };
    }

    const beforeSlice = sec.paragraphs.slice(Math.max(0, startIdx - 3), startIdx).join('\n\n');
    const afterSlice = sec.paragraphs.slice(endIdx + 1, endIdx + 4).join('\n\n');

    return {
      surroundingBefore: beforeSlice.slice(-SURROUNDING_MAX_CHARS),
      surroundingAfter: afterSlice.slice(0, SURROUNDING_MAX_CHARS)
    };
  }

  private getSectionScrollRatio(): number {
    if (!this.scrollEl) return 0;
    const maxScroll = Math.max(1, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    return Math.max(0, Math.min(1, this.scrollEl.scrollTop / maxScroll));
  }

  private emitLocation(): void {
    const loc = this.getCurrentLocation();
    for (const cb of this.locationListeners) {
      cb(loc);
    }
  }
}

function extractBookIdFromUrl(bookUrl: string): string {
  try {
    const parsed = new URL(bookUrl);
    return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  } catch {
    return bookUrl;
  }
}
