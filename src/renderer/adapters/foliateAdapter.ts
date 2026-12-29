import 'foliate-js/view.js';
import { makeBook } from 'foliate-js/view.js';
import {
  CHAPTER_FALLBACK_WINDOW_HALF_CHARS,
  CHAPTER_MAX_CHARS,
  SURROUNDING_MAX_CHARS
} from '../../shared/constants';
import type {
  AnchorRect,
  BookFormat,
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
import { hasMobiDrm } from './mobiDrm';
import { sanitizeChapterDocument } from './xhtmlSanitizer';

interface FoliateViewElement extends HTMLElement {
  book: FoliateBook;
  isFixedLayout: boolean;
  lastLocation?: {
    fraction?: number;
    cfi?: string;
    tocItem?: { label?: string; href?: string };
    section?: { current?: number; total?: number };
    range?: Range;
  };
  renderer: HTMLElement & {
    setStyles?: (css: string) => void;
    getContents: () => Array<{ index: number; doc: Document; overlayer?: unknown }>;
    next: () => Promise<void>;
    prev: () => Promise<void>;
    nextSection?: () => Promise<void>;
    prevSection?: () => Promise<void>;
    start?: number;
    end?: number;
    viewSize?: number;
    atStart?: boolean;
    atEnd?: boolean;
  };
  open(book: unknown): Promise<void>;
  close(): void;
  init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  goTo(target: unknown): Promise<unknown>;
  goToFraction(frac: number): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  getCFI(index: number, range?: Range): string;
  search(opts: { query: string }): AsyncGenerator<unknown>;
  clearSearch(): void;
}

interface FoliateSection {
  id: string;
  href?: string;
  linear?: string;
  load?: () => Promise<string>;
  createDocument?: () => Promise<Document>;
  unload?: () => void;
}

interface FoliateTocNode {
  label?: string;
  href?: string;
  subitems?: FoliateTocNode[];
}

interface FoliateBook {
  metadata?: {
    title?: string | Record<string, string>;
    author?: unknown;
  };
  toc?: FoliateTocNode[];
  sections: FoliateSection[];
  getCover?: () => Promise<Blob | null>;
}

const THEME_PALETTES: Record<
  ReaderThemeOptions['theme'],
  { bg: string; fg: string; link: string }
> = {
  light: { bg: '#FFFFFF', fg: '#111827', link: '#002FA7' },
  dark: { bg: '#141518', fg: '#E5E7EB', link: '#60A5FA' },
  paper: { bg: '#F5EFE0', fg: '#2C2418', link: '#1D4ED8' }
};

export { hasMobiDrm };

export class FoliateReaderAdapter implements ReaderAdapter {
  readonly format: BookFormat;

  private container: HTMLElement | null = null;
  private view: FoliateViewElement | null = null;
  private book: FoliateBook | null = null;
  private isFixedLayout = false;
  private themeOpts: ReaderThemeOptions = {
    fontSize: 17,
    lineHeight: 1.75,
    theme: 'light',
    flow: 'scrolled'
  };
  private createdBlobUrls: string[] = [];
  private lastWheelTurnAt = 0;

  private locationListeners = new Set<(loc: LocationHint) => void>();
  private shortcutListeners = new Set<(action: 'quote' | 'translate', snapshot: SelectionSnapshot) => void>();
  private contextMenuListeners = new Set<(pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void>();
  private wheelZoomListeners = new Set<(deltaY: number) => void>();
  private cleanupFns: Array<() => void> = [];
  private docCleanups = new WeakMap<Document, () => void>();

  constructor(format: 'epub' | 'mobi' | 'azw3') {
    this.format = format;
  }

  async mount(
    container: HTMLElement,
    bookUrl: string,
    initialLocation?: LocationHint
  ): Promise<ReaderMountResult> {
    this.container = container;

    const res = await fetch(bookUrl);
    if (!res.ok) {
      throw new Error(`无法加载书籍资源（HTTP ${res.status}）`);
    }
    const blob = await res.blob();
    const arrayBuf = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);

    // Explicit DRM rejection for MOBI / AZW3 per spec §3.2
    if ((this.format === 'mobi' || this.format === 'azw3') && hasMobiDrm(bytes)) {
      throw new Error('检测到此电子书包含 DRM 版权保护，Glossa 不支持也不绕过 DRM，请使用无 DRM 版本。');
    }

    const file = new File([arrayBuf], `book.${this.format}`, { type: blob.type });

    let book: FoliateBook;
    try {
      book = (await makeBook(file)) as FoliateBook;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/drm|encrypt/i.test(msg)) {
        throw new Error('检测到此电子书包含 DRM 版权保护，Glossa 不支持也不绕过 DRM，请使用无 DRM 版本。');
      }
      throw new Error(`解析电子书失败：${msg}`);
    }

    // Wrap every section's load() to sanitize XHTML/HTML BEFORE the iframe loads it (spec §7.2)
    this.installPreLoadSanitizer(book);
    this.book = book;

    const view = document.createElement('foliate-view') as FoliateViewElement;
    view.style.display = 'block';
    view.style.width = '100%';
    view.style.height = '100%';

    container.innerHTML = '';
    container.appendChild(view);
    this.view = view;

    const onLoad = (event: Event): void => {
      const detail = (event as CustomEvent<{ doc: Document; index: number }>).detail;
      if (!detail?.doc) return;
      this.attachToChapterDocument(detail.doc, detail.index);
    };
    view.addEventListener('load', onLoad);
    this.cleanupFns.push(() => view.removeEventListener('load', onLoad));

    const onRelocate = (): void => {
      const loc = this.getCurrentLocation();
      for (const cb of this.locationListeners) {
        cb(loc);
      }
    };
    view.addEventListener('relocate', onRelocate);
    this.cleanupFns.push(() => view.removeEventListener('relocate', onRelocate));

    const onExternalLink = (event: Event): void => {
      event.preventDefault();
      const detail = (event as CustomEvent<{ href?: string }>).detail;
      if (detail?.href && /^https?:\/\//i.test(detail.href)) {
        void window.glossa.openExternalUrl(detail.href);
      }
    };
    view.addEventListener('external-link', onExternalLink);
    this.cleanupFns.push(() => view.removeEventListener('external-link', onExternalLink));

    await view.open(book);
    this.isFixedLayout = Boolean(view.isFixedLayout);
    this.applyTheme(this.themeOpts);

    if (initialLocation?.cfi) {
      await view.init({ lastLocation: initialLocation.cfi });
    } else if (initialLocation && typeof initialLocation.progress === 'number' && initialLocation.progress > 0) {
      await view.init({ showTextStart: true });
      await view.goToFraction(initialLocation.progress);
    } else {
      await view.init({ showTextStart: true });
    }

    const title = extractFoliateTitle(book.metadata?.title);
    const author = extractFoliateAuthor(book.metadata?.author);
    const coverDataUrl = await this.extractCoverDataUrl(book);
    const toc = this.convertToc(book.toc ?? [], 0);

    return {
      title,
      author,
      coverDataUrl,
      toc,
      isFixedLayout: this.isFixedLayout,
      hasTextLayer: !this.isFixedLayout
    };
  }

  destroy(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];

    try {
      const contents = this.view?.renderer?.getContents?.() ?? [];
      for (const item of contents) {
        this.docCleanups.get(item.doc)?.();
      }
    } catch {
      // ignore
    }

    try {
      this.view?.close();
    } catch {
      // ignore
    }

    for (const url of this.createdBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.createdBlobUrls = [];

    if (this.container) {
      this.container.innerHTML = '';
    }
    this.container = null;
    this.view = null;
    this.book = null;
    this.locationListeners.clear();
    this.shortcutListeners.clear();
    this.contextMenuListeners.clear();
    this.wheelZoomListeners.clear();
  }

  async goTo(location: LocationHint): Promise<void> {
    if (!this.view) return;
    if (location.cfi) {
      await this.view.goTo(location.cfi);
    } else if (typeof location.progress === 'number') {
      await this.view.goToFraction(Math.max(0, Math.min(1, location.progress)));
    }
  }

  async nextSection(): Promise<void> {
    await this.view?.next();
  }

  async prevSection(): Promise<void> {
    await this.view?.prev();
  }

  applyTheme(opts: ReaderThemeOptions): void {
    this.themeOpts = { ...opts, flow: opts.flow ?? 'scrolled' };
    if (!this.view || this.isFixedLayout) return;

    const flow = this.themeOpts.flow ?? 'scrolled';
    try {
      if (this.view.renderer.getAttribute('flow') !== flow) {
        this.view.renderer.setAttribute('flow', flow);
      }
      this.view.renderer.setAttribute('max-inline-size', flow === 'scrolled' ? '760px' : '720px');
      this.view.renderer.setAttribute('margin', flow === 'scrolled' ? '36' : '44');
      this.view.renderer.setAttribute('gap', '5%');
    } catch {
      // ignore if renderer not mounted yet
    }

    const palette = THEME_PALETTES[opts.theme] || THEME_PALETTES.light;
    if (this.container) {
      this.container.style.backgroundColor = palette.bg;
    }

    const css = `
      html, body {
        background-color: ${palette.bg} !important;
        color: ${palette.fg} !important;
        font-size: ${opts.fontSize}px !important;
        line-height: ${opts.lineHeight} !important;
      }
      p, li, div, span, blockquote {
        line-height: ${opts.lineHeight} !important;
      }
      a, a:visited {
        color: ${palette.link} !important;
      }
      img, svg {
        max-width: 100% !important;
        height: auto !important;
      }
    `;

    try {
      this.view.renderer?.setStyles?.(css);
    } catch {
      // ignore if renderer not mounted yet
    }
  }

  getCurrentLocation(): LocationHint {
    const loc = this.view?.lastLocation;
    return {
      format: this.format,
      progress: typeof loc?.fraction === 'number' ? loc.fraction : 0,
      cfi: loc?.cfi
    };
  }

  getCurrentSelection(): SelectionSnapshot | null {
    if (!this.view || !this.container || this.isFixedLayout) return null;

    const contents = this.view.renderer?.getContents?.() ?? [];
    for (const item of contents) {
      const doc = item.doc;
      const win = doc.defaultView;
      if (!win) continue;
      const sel = win.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) continue;

      const selectedText = sel.toString().trim();
      if (!selectedText) continue;

      const range = sel.getRangeAt(0);
      const anchorRect = this.computeOverlayAnchorRect(doc, range);
      const { surroundingBefore, surroundingAfter } = extractDocumentSurrounding(doc, range);

      let cfi: string | undefined;
      try {
        cfi = this.view.getCFI(item.index, range);
      } catch {
        cfi = this.view.lastLocation?.cfi;
      }

      const chapterTitle = this.view.lastLocation?.tocItem?.label || `第 ${item.index + 1} 节`;

      return {
        selectedText,
        surroundingBefore,
        surroundingAfter,
        chapterTitle,
        locationHint: {
          format: this.format,
          cfi,
          progress: this.view.lastLocation?.fraction ?? 0
        },
        anchorRect
      };
    }

    return null;
  }

  async getCurrentChapterContext(maxChars = CHAPTER_MAX_CHARS): Promise<ChapterContextResult> {
    if (!this.view || !this.book) {
      return { chapterTitle: '', text: '', truncated: false, strategy: 'full_chapter' };
    }

    const contents = this.view.renderer?.getContents?.() ?? [];
    const active = contents[0];
    const chapterTitle =
      this.view.lastLocation?.tocItem?.label ||
      (active ? `第 ${active.index + 1} 节` : '');

    if (!active?.doc?.body) {
      return { chapterTitle, text: '', truncated: false, strategy: 'full_chapter' };
    }

    const fullText = extractReadableBlockText(active.doc.body);
    if (fullText.length <= maxChars) {
      return {
        chapterTitle,
        text: fullText,
        truncated: false,
        strategy: 'full_chapter'
      };
    }

    // Circuit breaker: take +-4000 chars around current visible range
    let anchorPos = Math.floor(fullText.length * 0.5);
    const rangeText = this.view.lastLocation?.range?.toString()?.trim();
    if (rangeText) {
      const found = fullText.indexOf(rangeText.slice(0, 60));
      if (found >= 0) anchorPos = found;
    }

    const start = Math.max(0, anchorPos - CHAPTER_FALLBACK_WINDOW_HALF_CHARS);
    const end = Math.min(fullText.length, anchorPos + CHAPTER_FALLBACK_WINDOW_HALF_CHARS);
    return {
      chapterTitle,
      text: fullText.slice(start, end).trim(),
      truncated: true,
      strategy: 'window'
    };
  }

  async getViewportContext(): Promise<{ chapterTitle: string; text: string }> {
    const chapterTitle = this.view?.lastLocation?.tocItem?.label || '';
    const contents = this.view?.renderer?.getContents?.() ?? [];
    const active = contents[0];
    if (!active?.doc?.body) {
      return { chapterTitle, text: '' };
    }
    const text = extractReadableBlockText(active.doc.body);
    const rangeText = this.view?.lastLocation?.range?.toString()?.trim();
    if (rangeText) {
      const idx = text.indexOf(rangeText.slice(0, 60));
      if (idx >= 0) {
        return {
          chapterTitle,
          text: text.slice(Math.max(0, idx - 600), idx + 1400).trim()
        };
      }
    }
    return { chapterTitle, text: text.slice(0, 2000) };
  }

  async getOpeningExcerpt(maxChars: number): Promise<string> {
    if (!this.book) return '';
    const parts: string[] = [];
    let total = 0;

    for (const sec of this.book.sections) {
      if (total >= maxChars) break;
      if (!sec.createDocument) continue;
      try {
        const doc = await sec.createDocument();
        sanitizeChapterDocument(doc);
        const text = extractReadableBlockText(doc.body || doc.documentElement);
        if (text) {
          parts.push(text);
          total += text.length;
        }
      } catch {
        // skip unreadable frontmatter section
      }
    }

    return parts.join('\n\n').slice(0, maxChars);
  }

  async *search(query: string, signal: AbortSignal): AsyncGenerator<SearchMatch> {
    if (!this.view || this.isFixedLayout || !query.trim()) return;

    let counter = 0;
    try {
      for await (const raw of this.view.search({ query: query.trim() })) {
        if (signal.aborted) {
          this.view.clearSearch();
          return;
        }
        if (raw === 'done' || !raw || typeof raw !== 'object') continue;
        const result = raw as {
          label?: string;
          cfi?: string;
          excerpt?: { pre?: string; match?: string; post?: string } | string;
          subitems?: Array<{
            cfi: string;
            excerpt: { pre?: string; match?: string; post?: string } | string;
          }>;
        };

        if (Array.isArray(result.subitems)) {
          for (const sub of result.subitems) {
            if (signal.aborted) {
              this.view.clearSearch();
              return;
            }
            counter += 1;
            yield {
              id: `foliate-match-${counter}`,
              chapterTitle: result.label || '正文',
              excerpt: formatFoliateExcerpt(sub.excerpt),
              locationHint: {
                format: this.format,
                cfi: sub.cfi,
                progress: 0
              }
            };
            if (counter >= 200) return;
          }
        } else if (result.cfi) {
          counter += 1;
          yield {
            id: `foliate-match-${counter}`,
            chapterTitle: result.label || '正文',
            excerpt: formatFoliateExcerpt(result.excerpt),
            locationHint: {
              format: this.format,
              cfi: result.cfi,
              progress: 0
            }
          };
          if (counter >= 200) return;
        }
      }
    } catch {
      // Ignore abort / search teardown errors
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

  /**
   * Defense-in-depth Layer 1: intercept foliate-js section.load() so chapter XHTML/HTML
   * is parsed and stripped of <script>, on*, remote imgs, etc. BEFORE the iframe opens it.
   */
  private installPreLoadSanitizer(book: FoliateBook): void {
    if (!Array.isArray(book.sections)) return;

    for (const sec of book.sections) {
      if (typeof sec.load !== 'function') continue;
      const originalLoad = sec.load.bind(sec);
      sec.load = async (): Promise<string> => {
        const blobUrl = await originalLoad();
        if (!blobUrl || typeof blobUrl !== 'string') return blobUrl;
        try {
          const resp = await fetch(blobUrl);
          const contentType = resp.headers.get('content-type') || 'application/xhtml+xml';
          const rawText = await resp.text();
          const isXml = contentType.includes('xml') || contentType.includes('xhtml');
          const parser = new DOMParser();
          let doc = parser.parseFromString(
            rawText,
            isXml ? 'application/xhtml+xml' : 'text/html'
          );
          if (isXml && doc.querySelector('parsererror')) {
            doc = parser.parseFromString(rawText, 'text/html');
          }
          sanitizeChapterDocument(doc);
          const serialized = isXml && !doc.querySelector('parsererror')
            ? new XMLSerializer().serializeToString(doc)
            : `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
          const cleanBlob = new Blob([serialized], {
            type: isXml && !doc.querySelector('parsererror')
              ? 'application/xhtml+xml;charset=utf-8'
              : 'text/html;charset=utf-8'
          });
          const cleanUrl = URL.createObjectURL(cleanBlob);
          this.createdBlobUrls.push(cleanUrl);
          return cleanUrl;
        } catch {
          return blobUrl;
        }
      };
    }
  }

  private attachToChapterDocument(doc: Document, _index: number): void {
    // Defense-in-depth Layer 2: ensure loaded iframe DOM is also sanitized
    sanitizeChapterDocument(doc);

    this.docCleanups.get(doc)?.();

    const onKeyDown = (e: KeyboardEvent): void => {
      const snap = this.getCurrentSelection();
      const intent = resolveReaderShortcut(e, {
        hasReaderSelection: Boolean(snap),
        activeElement: doc.activeElement
      });
      if ((intent === 'quote' || intent === 'translate') && snap) {
        e.preventDefault();
        e.stopPropagation();
        for (const cb of this.shortcutListeners) {
          cb(intent, snap);
        }
      } else if (intent === 'search') {
        // Bubble Ctrl+F from inside chapter iframe to host window
        e.preventDefault();
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true })
        );
      } else if (intent === 'escape') {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
      } else if (!snap && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.code === 'ArrowRight') {
          e.preventDefault();
          void this.nextSection();
        } else if (e.code === 'ArrowLeft') {
          e.preventDefault();
          void this.prevSection();
        }
      }
    };

    const onWheel = (e: WheelEvent): void => {
      // Highest priority: Ctrl/Cmd + Wheel adjusts reading font size (never scrolls or turns page)
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.deltaY !== 0) {
          for (const cb of this.wheelZoomListeners) {
            cb(e.deltaY);
          }
        }
        return;
      }

      if (!this.view?.renderer || this.isFixedLayout) return;
      const flow = this.themeOpts.flow ?? 'scrolled';
      const now = Date.now();

      if (flow === 'paginated') {
        if (Math.abs(e.deltaY) < 12 && Math.abs(e.deltaX) < 12) return;
        e.preventDefault();
        if (now - this.lastWheelTurnAt < 260) return;
        this.lastWheelTurnAt = now;
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (delta > 0) void this.nextSection();
        else if (delta < 0) void this.prevSection();
        return;
      }

      // In scrolled mode, allow native smooth vertical scrolling; gently advance section at chapter boundaries
      const r = this.view.renderer;
      if (typeof r.start !== 'number' || typeof r.end !== 'number' || typeof r.viewSize !== 'number') {
        return;
      }
      if (now - this.lastWheelTurnAt < 500) return;
      const atBottomOfSection = r.viewSize - r.end <= 2;
      const atTopOfSection = r.start <= 1;
      if (e.deltaY > 40 && atBottomOfSection && !r.atEnd && r.nextSection) {
        this.lastWheelTurnAt = now;
        void r.nextSection();
      } else if (e.deltaY < -40 && atTopOfSection && !r.atStart && r.prevSection) {
        this.lastWheelTurnAt = now;
        void r.prevSection();
      }
    };

    const onContextMenu = (e: MouseEvent): void => {
      const snap = this.getCurrentSelection();
      if (!snap) return;
      e.preventDefault();

      // Convert iframe viewport clientX/Y into host window clientX/Y
      const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
      const frameRect = frameEl?.getBoundingClientRect();
      const hostX = (frameRect?.left ?? 0) + e.clientX;
      const hostY = (frameRect?.top ?? 0) + e.clientY;

      for (const cb of this.contextMenuListeners) {
        cb({ x: hostX, y: hostY }, snap);
      }
    };

    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('wheel', onWheel, { passive: false, capture: true });
    doc.addEventListener('contextmenu', onContextMenu, true);

    this.docCleanups.set(doc, () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('wheel', onWheel, true);
      doc.removeEventListener('contextmenu', onContextMenu, true);
    });
  }

  private computeOverlayAnchorRect(doc: Document, range: Range): AnchorRect {
    const containerRect = this.container?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const rangeRect = range.getBoundingClientRect();
    const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
    const frameRect = frameEl?.getBoundingClientRect() ?? { left: 0, top: 0 };

    return {
      x: frameRect.left + rangeRect.left - containerRect.left,
      y: frameRect.top + rangeRect.top - containerRect.top,
      width: rangeRect.width,
      height: rangeRect.height
    };
  }

  private convertToc(nodes: FoliateTocNode[], level: number): TocItem[] {
    let idx = 0;
    const walk = (items: FoliateTocNode[], lvl: number): TocItem[] =>
      items.map((item) => {
        idx += 1;
        return {
          id: `foliate-toc-${lvl}-${idx}`,
          title: (item.label || '未命名章节').trim(),
          level: lvl,
          location: {
            format: this.format,
            cfi: item.href,
            progress: 0
          },
          children: item.subitems?.length ? walk(item.subitems, lvl + 1) : undefined
        };
      });
    return walk(nodes, level);
  }

  private async extractCoverDataUrl(book: FoliateBook): Promise<string | undefined> {
    if (!book.getCover) return undefined;
    try {
      const blob = await book.getCover();
      if (!blob || blob.size === 0) return undefined;
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } catch {
      return undefined;
    }
  }
}

function extractFoliateTitle(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    const vals = Object.values(raw as Record<string, unknown>);
    const first = vals.find((v) => typeof v === 'string' && v.trim());
    if (typeof first === 'string') return first.trim();
  }
  return undefined;
}

function extractFoliateAuthor(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (Array.isArray(raw)) {
    const names = raw
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object' && 'name' in item) {
          return extractFoliateTitle((item as { name: unknown }).name) || '';
        }
        return '';
      })
      .filter(Boolean);
    return names.join(', ') || undefined;
  }
  if (raw && typeof raw === 'object' && 'name' in raw) {
    return extractFoliateTitle((raw as { name: unknown }).name);
  }
  return undefined;
}

function extractReadableBlockText(root: Element | null): string {
  if (!root) return '';
  const blocks = root.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre');
  if (blocks.length > 0) {
    const parts: string[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const text = blocks[i].textContent?.replace(/\s+/g, ' ').trim();
      if (text) parts.push(text);
    }
    if (parts.length > 0) return parts.join('\n\n');
  }
  return (root.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function extractDocumentSurrounding(
  doc: Document,
  range: Range
): { surroundingBefore: string; surroundingAfter: string } {
  const blocks = Array.from(doc.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, div'));
  const leafBlocks = blocks.filter((el) => {
    const text = el.textContent?.trim();
    if (!text) return false;
    if (el.tagName.toLowerCase() === 'div' && el.querySelector('p, li, blockquote')) {
      return false;
    }
    return true;
  });

  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < leafBlocks.length; i++) {
    if (startIdx === -1 && leafBlocks[i].contains(range.startContainer)) {
      startIdx = i;
    }
    if (leafBlocks[i].contains(range.endContainer)) {
      endIdx = i;
    }
  }

  if (startIdx >= 0) {
    const effectiveEnd = endIdx >= startIdx ? endIdx : startIdx;
    const before = leafBlocks
      .slice(Math.max(0, startIdx - 3), startIdx)
      .map((el) => el.textContent?.trim() || '')
      .filter(Boolean)
      .join('\n\n');
    const after = leafBlocks
      .slice(effectiveEnd + 1, effectiveEnd + 4)
      .map((el) => el.textContent?.trim() || '')
      .filter(Boolean)
      .join('\n\n');
    return {
      surroundingBefore: before.slice(-SURROUNDING_MAX_CHARS),
      surroundingAfter: after.slice(0, SURROUNDING_MAX_CHARS)
    };
  }

  const fullText = extractReadableBlockText(doc.body);
  const selected = range.toString().trim();
  const pos = fullText.indexOf(selected);
  if (pos >= 0) {
    return {
      surroundingBefore: fullText.slice(Math.max(0, pos - SURROUNDING_MAX_CHARS), pos).trim(),
      surroundingAfter: fullText
        .slice(pos + selected.length, pos + selected.length + SURROUNDING_MAX_CHARS)
        .trim()
    };
  }
  return { surroundingBefore: '', surroundingAfter: '' };
}

function formatFoliateExcerpt(
  excerpt: { pre?: string; match?: string; post?: string } | string | undefined
): string {
  if (!excerpt) return '';
  if (typeof excerpt === 'string') return excerpt.replace(/\s+/g, ' ').trim();
  return `${excerpt.pre || ''}${excerpt.match || ''}${excerpt.post || ''}`
    .replace(/\s+/g, ' ')
    .trim();
}
