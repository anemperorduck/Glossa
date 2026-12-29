import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  CHAPTER_MAX_CHARS,
  PDF_CHAPTER_WINDOW_PAGES,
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
import {
  cleanPdfPageItems,
  cleanRawPdfSelectionText,
  type PdfTextItemLike
} from './pdfTextCleaner';

// Load PDF.js worker as a blob: URL from privileged app-book:// local asset
// so it works reliably under both file:// (packaged) and http:// (dev) with strict CSP.
let workerInitPromise: Promise<void> | null = null;

async function ensurePdfWorkerReady(): Promise<void> {
  if (workerInitPromise) return workerInitPromise;
  workerInitPromise = (async () => {
    const resp = await fetch('app-book://asset/pdfjs/pdf.worker.min.mjs');
    if (!resp.ok) {
      throw new Error(`无法加载本地 PDF.js Worker (HTTP ${resp.status})`);
    }
    const code = await resp.text();
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    pdfjsLib.GlobalWorkerOptions.workerSrc = blobUrl;
  })();
  return workerInitPromise;
}

interface PageSlot {
  pageNumber: number;
  wrapper: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  textLayerDiv: HTMLDivElement | null;
  textDivs: HTMLElement[];
  rawItems: PdfTextItemLike[];
  unscaledHeight: number;
  renderedScale: number;
  rendering: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

export class PdfReaderAdapter implements ReaderAdapter {
  readonly format = 'pdf' as const;

  private container: HTMLElement | null = null;
  private scrollEl: HTMLDivElement | null = null;
  private pagesHost: HTMLDivElement | null = null;
  private pdfDoc: PDFDocumentProxy | null = null;
  private slots: PageSlot[] = [];
  private toc: TocItem[] = [];
  private pageTextCache = new Map<number, { paragraphs: string[]; fullText: string }>();

  private numPages = 0;
  private currentPage = 1;
  private zoomMode: number | 'fit-width' = 'fit-width';
  private basePageWidth = 612;
  private basePageHeight = 792;
  private hasTextLayer = true;
  private destroyed = false;

  private locationListeners = new Set<(loc: LocationHint) => void>();
  private shortcutListeners = new Set<(action: 'quote' | 'translate', snapshot: SelectionSnapshot) => void>();
  private contextMenuListeners = new Set<(pos: { x: number; y: number }, snapshot: SelectionSnapshot) => void>();
  private zoomListeners = new Set<(scale: number) => void>();
  private cleanupFns: Array<() => void> = [];
  private scrollRaf: number | null = null;
  private wheelZoomTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingZoomScale: number | null = null;

  async mount(
    container: HTMLElement,
    bookUrl: string,
    initialLocation?: LocationHint
  ): Promise<ReaderMountResult> {
    this.container = container;
    this.destroyed = false;

    await ensurePdfWorkerReady();

    const loadingTask = pdfjsLib.getDocument({
      url: bookUrl,
      cMapUrl: 'app-book://asset/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'app-book://asset/pdfjs/standard_fonts/',
      useSystemFonts: false,
      disableRange: false,
      disableStream: false
    });

    let pdfDoc: PDFDocumentProxy;
    try {
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/password/i.test(msg)) {
        throw new Error('暂不支持加密或受密码保护的 PDF 文件。');
      }
      throw new Error(`无法打开 PDF 文件：${msg}`);
    }

    if (this.destroyed) {
      await pdfDoc.destroy();
      return { toc: [], isFixedLayout: true, hasTextLayer: false };
    }

    this.pdfDoc = pdfDoc;
    this.numPages = pdfDoc.numPages;

    // Sample first page geometry and check whether PDF has selectable text layer
    const firstPage = await pdfDoc.getPage(1);
    const baseVp = firstPage.getViewport({ scale: 1 });
    this.basePageWidth = baseVp.width;
    this.basePageHeight = baseVp.height;

    this.hasTextLayer = await this.detectTextLayer(pdfDoc);

    // Extract metadata & outline
    const meta = await pdfDoc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const title = typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : undefined;
    const author =
      typeof info.Author === 'string' && info.Author.trim() ? info.Author.trim() : undefined;
    this.toc = await this.extractOutline(pdfDoc);

    // Render cover thumbnail from page 1
    const coverDataUrl = await this.renderCoverDataUrl(firstPage).catch(() => undefined);

    // Build continuous vertical scroll viewport
    const scrollEl = document.createElement('div');
    scrollEl.className = 'glossa-pdf-scroll h-full w-full overflow-y-auto bg-[#F0F1F4] py-6 outline-none';
    scrollEl.tabIndex = 0;

    const pagesHost = document.createElement('div');
    pagesHost.className = 'mx-auto flex flex-col items-center gap-4 px-4';
    scrollEl.appendChild(pagesHost);

    container.innerHTML = '';
    container.appendChild(scrollEl);
    this.scrollEl = scrollEl;
    this.pagesHost = pagesHost;

    // Create lightweight placeholder slots for every page (virtualized rendering)
    const initialScale = this.computeEffectiveScale();
    const slotW = Math.round(this.basePageWidth * initialScale);
    const slotH = Math.round(this.basePageHeight * initialScale);

    this.slots = [];
    const frag = document.createDocumentFragment();
    for (let p = 1; p <= this.numPages; p++) {
      const wrapper = document.createElement('div');
      wrapper.dataset.pageNumber = String(p);
      wrapper.className =
        'glossa-pdf-page relative bg-white shadow-sm border border-[#E2E4E9] overflow-hidden';
      wrapper.style.width = `${slotW}px`;
      wrapper.style.height = `${slotH}px`;
      frag.appendChild(wrapper);

      this.slots.push({
        pageNumber: p,
        wrapper,
        canvas: null,
        textLayerDiv: null,
        textDivs: [],
        rawItems: [],
        unscaledHeight: this.basePageHeight,
        renderedScale: 0,
        rendering: false,
        viewportWidth: slotW,
        viewportHeight: slotH
      });
    }
    pagesHost.appendChild(frag);

    // Bind scroll virtualization, resize, keyboard Q/T, and contextmenu
    const onScroll = (): void => {
      if (this.scrollRaf !== null) return;
      this.scrollRaf = requestAnimationFrame(() => {
        this.scrollRaf = null;
        this.updateVisiblePages();
      });
    };
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    this.cleanupFns.push(() => scrollEl.removeEventListener('scroll', onScroll));

    // Highest-priority Ctrl/Cmd + Wheel zoom (capture phase prevents browser page zoom & scroll hijack)
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;

      const visibleRendered = this.slots[this.currentPage - 1]?.renderedScale || 0;
      const baseScale =
        this.pendingZoomScale ??
        (visibleRendered > 0 ? visibleRendered : this.computeEffectiveScale());
      const stepFactor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nextScale = Math.round(Math.max(0.4, Math.min(4.0, baseScale * stepFactor)) * 100) / 100;
      this.pendingZoomScale = nextScale;

      if (this.wheelZoomTimer === null) {
        this.wheelZoomTimer = setTimeout(() => {
          this.wheelZoomTimer = null;
          const target = this.pendingZoomScale;
          this.pendingZoomScale = null;
          if (target !== null && this.scrollEl) {
            const ratio = this.scrollEl.scrollTop / Math.max(1, this.scrollEl.scrollHeight);
            this.setZoom(target);
            this.scrollEl.scrollTop = Math.round(ratio * this.scrollEl.scrollHeight);
          }
        }, 16);
      }
    };
    scrollEl.addEventListener('wheel', onWheel, { passive: false, capture: true });
    this.cleanupFns.push(() => scrollEl.removeEventListener('wheel', onWheel, true));

    const resizeObserver = new ResizeObserver(() => {
      if (this.zoomMode === 'fit-width') {
        this.resizeAllSlotsAndRerender();
      }
    });
    resizeObserver.observe(scrollEl);
    this.cleanupFns.push(() => resizeObserver.disconnect());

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

    // Clear PDF.js official .selecting guard on pointer release so endOfContent resets cleanly
    const onGlobalMouseUp = (): void => {
      for (const slot of this.slots) {
        slot.textLayerDiv?.classList.remove('selecting');
      }
    };
    window.addEventListener('mouseup', onGlobalMouseUp);
    this.cleanupFns.push(() => window.removeEventListener('mouseup', onGlobalMouseUp));

    if (initialLocation) {
      await this.goTo(initialLocation);
    } else {
      this.currentPage = 1;
      this.updateVisiblePages();
    }

    return {
      title,
      author,
      coverDataUrl,
      toc: this.toc,
      isFixedLayout: true,
      hasTextLayer: this.hasTextLayer
    };
  }

  destroy(): void {
    this.destroyed = true;
    if (this.scrollRaf !== null) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = null;
    }
    if (this.wheelZoomTimer !== null) {
      clearTimeout(this.wheelZoomTimer);
      this.wheelZoomTimer = null;
    }
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
    this.slots = [];
    this.pageTextCache.clear();
    if (this.pdfDoc) {
      void this.pdfDoc.destroy();
      this.pdfDoc = null;
    }
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.container = null;
    this.scrollEl = null;
    this.pagesHost = null;
    this.locationListeners.clear();
    this.shortcutListeners.clear();
    this.contextMenuListeners.clear();
    this.zoomListeners.clear();
  }

  async goTo(location: LocationHint): Promise<void> {
    if (!this.scrollEl || this.slots.length === 0) return;

    let targetPage = 1;
    if (typeof location.pageNumber === 'number' && location.pageNumber >= 1) {
      targetPage = Math.min(this.numPages, Math.floor(location.pageNumber));
    } else if (typeof location.progress === 'number') {
      targetPage = Math.max(
        1,
        Math.min(this.numPages, Math.round(location.progress * Math.max(1, this.numPages - 1)) + 1)
      );
    }

    const slot = this.slots[targetPage - 1];
    if (slot) {
      this.currentPage = targetPage;
      slot.wrapper.scrollIntoView({ behavior: 'instant', block: 'start' });
      this.updateVisiblePages();
      this.emitLocation();
    }
  }

  async nextSection(): Promise<void> {
    if (this.currentPage < this.numPages) {
      await this.goTo({
        format: 'pdf',
        pageNumber: this.currentPage + 1,
        progress: this.currentPage / Math.max(1, this.numPages)
      });
    }
  }

  async prevSection(): Promise<void> {
    if (this.currentPage > 1) {
      await this.goTo({
        format: 'pdf',
        pageNumber: this.currentPage - 1,
        progress: (this.currentPage - 2) / Math.max(1, this.numPages)
      });
    }
  }

  applyTheme(opts: ReaderThemeOptions): void {
    if (!this.scrollEl) return;
    // PDFs are not reflowed; only adapt backdrop canvas for visual comfort
    this.scrollEl.style.backgroundColor =
      opts.theme === 'dark' ? '#1E2025' : opts.theme === 'paper' ? '#EAE2CE' : '#F0F1F4';
  }

  setZoom(scale: number | 'fit-width'): void {
    this.zoomMode = scale;
    this.resizeAllSlotsAndRerender(true);
    this.emitZoom(this.computeEffectiveScale());
  }

  onZoomChange(cb: (scale: number) => void): () => void {
    this.zoomListeners.add(cb);
    return () => this.zoomListeners.delete(cb);
  }

  private emitZoom(scale: number): void {
    for (const cb of this.zoomListeners) {
      cb(scale);
    }
  }

  getCurrentLocation(): LocationHint {
    return {
      format: 'pdf',
      pageNumber: this.currentPage,
      progress: this.numPages > 1 ? (this.currentPage - 1) / (this.numPages - 1) : 0
    };
  }

  getCurrentSelection(): SelectionSnapshot | null {
    if (!this.hasTextLayer || !this.container || !this.pagesHost) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const range = sel.getRangeAt(0);
    if (!this.pagesHost.contains(range.commonAncestorContainer)) return null;

    const rawSelection = sel.toString();
    const cleanedSelection = cleanRawPdfSelectionText(rawSelection);
    if (!cleanedSelection) return null;

    // Identify page number from selection container
    const pageEl = findParentPageElement(range.startContainer);
    const pageNum = pageEl ? Number.parseInt(pageEl.dataset.pageNumber || '1', 10) : this.currentPage;

    const containerRect = this.container.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    const anchorRect: AnchorRect = {
      x: rangeRect.left - containerRect.left,
      y: rangeRect.top - containerRect.top,
      width: rangeRect.width,
      height: rangeRect.height
    };

    // Prefer exact DOM-span -> PdfTextItem coordinate mapping so multi-column & repeated text clean accurately
    const slot = this.slots[pageNum - 1];
    const pageCache = this.pageTextCache.get(pageNum);
    let finalSelected = cleanedSelection;
    let surroundingBefore = '';
    let surroundingAfter = '';

    const mapped = slot ? extractCoordinateSelectionFromSlot(slot, range) : null;
    if (mapped && mapped.selectedText) {
      finalSelected = mapped.selectedText;
      surroundingBefore = mapped.surroundingBefore;
      surroundingAfter = mapped.surroundingAfter;
    } else if (pageCache && pageCache.fullText) {
      const full = pageCache.fullText;
      const idx = findApproximateMatchIndex(full, cleanedSelection);
      if (idx >= 0) {
        surroundingBefore = full.slice(Math.max(0, idx - SURROUNDING_MAX_CHARS), idx).trim();
        surroundingAfter = full
          .slice(idx + cleanedSelection.length, idx + cleanedSelection.length + SURROUNDING_MAX_CHARS)
          .trim();
        const exactMatch = full.slice(idx, idx + cleanedSelection.length).trim();
        if (exactMatch.length >= cleanedSelection.length * 0.8) {
          finalSelected = exactMatch;
        }
      } else {
        surroundingBefore = pageCache.paragraphs.slice(0, 2).join('\n\n').slice(-SURROUNDING_MAX_CHARS);
        surroundingAfter = pageCache.paragraphs.slice(-2).join('\n\n').slice(0, SURROUNDING_MAX_CHARS);
      }
    }

    const chapterTitle = this.resolveChapterTitleForPage(pageNum);

    return {
      selectedText: finalSelected,
      surroundingBefore,
      surroundingAfter,
      chapterTitle,
      locationHint: {
        format: 'pdf',
        pageNumber: pageNum,
        progress: this.numPages > 1 ? (pageNum - 1) / (this.numPages - 1) : 0
      },
      anchorRect
    };
  }

  async getCurrentChapterContext(maxChars = CHAPTER_MAX_CHARS): Promise<ChapterContextResult> {
    if (!this.pdfDoc || !this.hasTextLayer) {
      return {
        chapterTitle: `第 ${this.currentPage} 页`,
        text: '',
        truncated: false,
        strategy: 'window'
      };
    }

    const range = this.resolveChapterPageRange(this.currentPage);
    const parts: string[] = [];
    let totalLen = 0;
    let truncated = false;

    for (let p = range.startPage; p <= range.endPage; p++) {
      const cleaned = await this.getCleanedPageText(p);
      if (cleaned.fullText) {
        const block = `[第 ${p} 页]\n${cleaned.fullText}`;
        if (totalLen + block.length > maxChars) {
          truncated = true;
          break;
        }
        parts.push(block);
        totalLen += block.length + 2;
      }
    }

    return {
      chapterTitle: range.title,
      text: parts.join('\n\n'),
      truncated,
      strategy: truncated || !range.fromToc ? 'window' : 'full_chapter'
    };
  }

  async getViewportContext(): Promise<{ chapterTitle: string; text: string }> {
    const chapterTitle = this.resolveChapterTitleForPage(this.currentPage);
    if (!this.pdfDoc || !this.hasTextLayer) {
      return { chapterTitle, text: '' };
    }
    const cleaned = await this.getCleanedPageText(this.currentPage);
    return {
      chapterTitle,
      text: cleaned.fullText.slice(0, 2000)
    };
  }

  async getOpeningExcerpt(maxChars: number): Promise<string> {
    if (!this.pdfDoc || !this.hasTextLayer) return '';
    const parts: string[] = [];
    let len = 0;
    const maxPagesToSample = Math.min(this.numPages, 10);
    for (let p = 1; p <= maxPagesToSample && len < maxChars; p++) {
      const cleaned = await this.getCleanedPageText(p);
      if (cleaned.fullText) {
        parts.push(cleaned.fullText);
        len += cleaned.fullText.length;
      }
    }
    return parts.join('\n\n').slice(0, maxChars);
  }

  async *search(query: string, signal: AbortSignal): AsyncGenerator<SearchMatch> {
    if (!this.pdfDoc || !this.hasTextLayer) return;
    const needle = query.trim().toLowerCase();
    if (!needle) return;

    let count = 0;
    for (let p = 1; p <= this.numPages; p++) {
      if (signal.aborted) return;
      const cleaned = await this.getCleanedPageText(p);
      const lower = cleaned.fullText.toLowerCase();
      let from = 0;

      while (from < lower.length) {
        if (signal.aborted) return;
        const pos = lower.indexOf(needle, from);
        if (pos === -1) break;

        const start = Math.max(0, pos - 40);
        const end = Math.min(cleaned.fullText.length, pos + needle.length + 60);
        const excerpt =
          (start > 0 ? '…' : '') +
          cleaned.fullText.slice(start, end).replace(/\s+/g, ' ').trim() +
          (end < cleaned.fullText.length ? '…' : '');

        count += 1;
        yield {
          id: `pdf-match-${p}-${count}`,
          chapterTitle: `第 ${p} 页`,
          excerpt,
          locationHint: {
            format: 'pdf',
            pageNumber: p,
            progress: this.numPages > 1 ? (p - 1) / (this.numPages - 1) : 0
          }
        };

        from = pos + needle.length;
        if (count >= 200) return;
      }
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

  private computeEffectiveScale(): number {
    if (typeof this.zoomMode === 'number') {
      return Math.max(0.4, Math.min(4.0, this.zoomMode));
    }
    const availW = Math.max(320, (this.scrollEl?.clientWidth ?? 800) - 64);
    return Math.max(0.6, Math.min(2.4, availW / this.basePageWidth));
  }

  private resizeAllSlotsAndRerender(forceZoom = false): void {
    const scale = this.computeEffectiveScale();
    const slotW = Math.round(this.basePageWidth * scale);
    const slotH = Math.round(this.basePageHeight * scale);
    const activeSelection = window.getSelection();
    const activeSelNode =
      activeSelection && !activeSelection.isCollapsed && activeSelection.rangeCount > 0
        ? activeSelection.getRangeAt(0).commonAncestorContainer
        : null;

    for (const slot of this.slots) {
      const slotHasSelection = Boolean(activeSelNode && slot.wrapper.contains(activeSelNode));
      if (!forceZoom && slotHasSelection) continue;
      slot.viewportWidth = slotW;
      slot.viewportHeight = slotH;
      slot.wrapper.style.width = `${slotW}px`;
      slot.wrapper.style.height = `${slotH}px`;
      slot.wrapper.style.setProperty('--scale-factor', String(scale));
      slot.wrapper.style.setProperty('--total-scale-factor', String(scale));
      // Instant 60fps CSS zoom preview while crisp high-DPI canvas re-renders asynchronously
      if (slot.canvas) {
        slot.canvas.style.width = `${slotW}px`;
        slot.canvas.style.height = `${slotH}px`;
      }
      if (slot.textLayerDiv) {
        slot.textLayerDiv.style.setProperty('--scale-factor', String(scale));
        slot.textLayerDiv.style.setProperty('--total-scale-factor', String(scale));
      }
      slot.renderedScale = 0; // mark dirty so visible slots re-render sharply
    }
    this.updateVisiblePages(forceZoom);
  }

  /**
   * Virtualization loop: renders pages within [firstVisible - 2, lastVisible + 2]
   * and unmounts canvas/textLayer for distant pages to keep RAM flat.
   */
  private updateVisiblePages(forceZoom = false): void {
    if (!this.scrollEl || this.slots.length === 0) return;

    const scrollTop = this.scrollEl.scrollTop;
    const viewBottom = scrollTop + this.scrollEl.clientHeight;
    const midY = scrollTop + this.scrollEl.clientHeight * 0.35;

    let firstVisible = this.numPages;
    let lastVisible = 1;
    let centerPage = this.currentPage;

    for (const slot of this.slots) {
      const top = slot.wrapper.offsetTop;
      const bottom = top + slot.wrapper.offsetHeight;
      if (bottom >= scrollTop && top <= viewBottom) {
        if (slot.pageNumber < firstVisible) firstVisible = slot.pageNumber;
        if (slot.pageNumber > lastVisible) lastVisible = slot.pageNumber;
      }
      if (top <= midY && bottom >= midY) {
        centerPage = slot.pageNumber;
      }
    }

    if (firstVisible > lastVisible) {
      firstVisible = centerPage;
      lastVisible = centerPage;
    }

    if (centerPage !== this.currentPage) {
      this.currentPage = centerPage;
      this.emitLocation();
    }

    const renderMin = Math.max(1, firstVisible - 2);
    const renderMax = Math.min(this.numPages, lastVisible + 2);
    const targetScale = this.computeEffectiveScale();

    const activeSelection = window.getSelection();
    const hasActiveSel = Boolean(activeSelection && !activeSelection.isCollapsed && activeSelection.rangeCount > 0);
    const activeSelNode = hasActiveSel ? activeSelection!.getRangeAt(0).commonAncestorContainer : null;

    for (const slot of this.slots) {
      const slotHasSelection = Boolean(activeSelNode && slot.wrapper.contains(activeSelNode));
      if (slot.pageNumber >= renderMin && slot.pageNumber <= renderMax) {
        if (!slot.rendering && (forceZoom || !slotHasSelection) && Math.abs(slot.renderedScale - targetScale) > 0.01) {
          void this.renderPageSlot(slot, targetScale);
        }
      } else if ((slot.canvas || slot.textLayerDiv) && !slotHasSelection) {
        // Unload distant pages
        slot.wrapper.innerHTML = '';
        slot.canvas = null;
        slot.textLayerDiv = null;
        slot.textDivs = [];
        slot.rawItems = [];
        slot.renderedScale = 0;
      }
    }
  }

  private async renderPageSlot(slot: PageSlot, scale: number): Promise<void> {
    if (!this.pdfDoc || this.destroyed) return;
    slot.rendering = true;

    try {
      const page = await this.pdfDoc.getPage(slot.pageNumber);
      if (this.destroyed) return;

      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 3);

      slot.viewportWidth = Math.round(viewport.width);
      slot.viewportHeight = Math.round(viewport.height);
      slot.wrapper.style.width = `${slot.viewportWidth}px`;
      slot.wrapper.style.height = `${slot.viewportHeight}px`;
      // PDF.js v5 requires --total-scale-factor and --scale-round-x/y for exact TextLayer geometry
      slot.wrapper.style.setProperty('--scale-factor', String(scale));
      slot.wrapper.style.setProperty('--total-scale-factor', String(scale));
      slot.wrapper.style.setProperty('--scale-round-x', '1px');
      slot.wrapper.style.setProperty('--scale-round-y', '1px');

      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      canvas.className = 'block';

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        transform
      }).promise;

      if (this.destroyed) return;

      // Build selectable text layer using exact PDF.js v5 .textLayer tokens & endOfContent stabilizer
      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'textLayer glossa-pdf-textlayer select-text';
      textLayerDiv.style.setProperty('--scale-factor', String(scale));
      textLayerDiv.style.setProperty('--total-scale-factor', String(scale));
      textLayerDiv.style.setProperty('--scale-round-x', '1px');
      textLayerDiv.style.setProperty('--scale-round-y', '1px');

      const textContent = await page.getTextContent();
      const rawItems = textContent.items as unknown as PdfTextItemLike[];
      const unscaledVp = page.getViewport({ scale: 1 });
      slot.unscaledHeight = unscaledVp.height;
      // Pre-populate coordinate-cleaned cache for this page
      if (!this.pageTextCache.has(slot.pageNumber)) {
        this.pageTextCache.set(
          slot.pageNumber,
          cleanPdfPageItems(rawItems, unscaledVp.height, { excludeHeaderFooter: true })
        );
      }

      let textDivs: HTMLElement[] = [];
      if (this.hasTextLayer) {
        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport
        });
        await textLayer.render();
        textDivs = Array.from(textLayer.textDivs ?? []);

        // Official PDF.js endOfContent guard prevents drag-outside-line full-page selection jumps
        const endOfContent = document.createElement('div');
        endOfContent.className = 'endOfContent';
        textLayerDiv.appendChild(endOfContent);

        textLayerDiv.addEventListener('mousedown', () => {
          textLayerDiv.classList.add('selecting');
        });
      }

      if (this.destroyed) return;

      slot.wrapper.innerHTML = '';
      slot.wrapper.appendChild(canvas);
      slot.wrapper.appendChild(textLayerDiv);
      slot.canvas = canvas;
      slot.textLayerDiv = textLayerDiv;
      slot.textDivs = textDivs;
      slot.rawItems = rawItems.filter((it) => it && typeof it.str === 'string');
      slot.renderedScale = scale;
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && err.name === 'RenderingCancelledException') {
        return;
      }
      console.error('[PdfReaderAdapter] renderPageSlot error:', err);
    } finally {
      slot.rendering = false;
      // Catch up immediately if the user zoomed again while this page render was in flight
      if (!this.destroyed && this.pdfDoc) {
        const latestScale = this.computeEffectiveScale();
        if (slot.renderedScale > 0 && Math.abs(slot.renderedScale - latestScale) > 0.01) {
          void this.renderPageSlot(slot, latestScale);
        }
      }
    }
  }

  private async getCleanedPageText(
    pageNumber: number
  ): Promise<{ paragraphs: string[]; fullText: string }> {
    const cached = this.pageTextCache.get(pageNumber);
    if (cached) return cached;
    if (!this.pdfDoc) return { paragraphs: [], fullText: '' };

    const page = await this.pdfDoc.getPage(pageNumber);
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const cleaned = cleanPdfPageItems(
      content.items as unknown as PdfTextItemLike[],
      vp.height,
      { excludeHeaderFooter: true }
    );
    this.pageTextCache.set(pageNumber, cleaned);
    return cleaned;
  }

  private async detectTextLayer(pdfDoc: PDFDocumentProxy): Promise<boolean> {
    const samplePages = Math.min(pdfDoc.numPages, 5);
    for (let p = 1; p <= samplePages; p++) {
      const page = await pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      const hasChars = tc.items.some(
        (item) => 'str' in item && typeof item.str === 'string' && item.str.trim().length > 0
      );
      if (hasChars) return true;
    }
    return false;
  }

  private async extractOutline(pdfDoc: PDFDocumentProxy): Promise<TocItem[]> {
    const outline = await pdfDoc.getOutline().catch(() => null);
    if (!outline || outline.length === 0) return [];

    let counter = 0;
    const convert = async (
      nodes: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>,
      level: number
    ): Promise<TocItem[]> => {
      if (!nodes) return [];
      const out: TocItem[] = [];
      for (const node of nodes) {
        let pageNumber = 1;
        try {
          let dest = node.dest;
          if (typeof dest === 'string') {
            dest = await pdfDoc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIdx = await pdfDoc.getPageIndex(dest[0]);
            pageNumber = pageIdx + 1;
          }
        } catch {
          pageNumber = 1;
        }
        counter += 1;
        const children = node.items?.length ? await convert(node.items, level + 1) : undefined;
        out.push({
          id: `pdf-toc-${counter}`,
          title: node.title || `第 ${pageNumber} 页`,
          level,
          location: {
            format: 'pdf',
            pageNumber,
            progress: this.numPages > 1 ? (pageNumber - 1) / (this.numPages - 1) : 0
          },
          children
        });
      }
      return out;
    };

    return convert(outline, 0);
  }

  private async renderCoverDataUrl(firstPage: PDFPageProxy): Promise<string | undefined> {
    const vp = firstPage.getViewport({ scale: 0.45 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    await firstPage.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
    return canvas.toDataURL('image/png');
  }

  private resolveChapterTitleForPage(pageNum: number): string {
    const flat = flattenTocPages(this.toc);
    let activeTitle = `第 ${pageNum} 页`;
    for (const item of flat) {
      if (item.pageNumber <= pageNum) {
        activeTitle = `${item.title}（第 ${pageNum} 页）`;
      } else {
        break;
      }
    }
    return activeTitle;
  }

  private resolveChapterPageRange(pageNum: number): {
    startPage: number;
    endPage: number;
    title: string;
    fromToc: boolean;
  } {
    const flat = flattenTocPages(this.toc);
    if (flat.length > 0) {
      let activeIdx = -1;
      for (let i = 0; i < flat.length; i++) {
        if (flat[i].pageNumber <= pageNum) activeIdx = i;
        else break;
      }
      if (activeIdx >= 0) {
        const startPage = flat[activeIdx].pageNumber;
        const nextPage =
          activeIdx + 1 < flat.length ? Math.max(startPage, flat[activeIdx + 1].pageNumber - 1) : this.numPages;
        // Cap excessively long TOC chapter ranges to a balanced window around current page
        if (nextPage - startPage + 1 <= 20) {
          return {
            startPage,
            endPage: nextPage,
            title: flat[activeIdx].title,
            fromToc: true
          };
        }
      }
    }

    // Per spec §5.2: PDF without TOC uses an 8-page window around current page
    const half = Math.floor(PDF_CHAPTER_WINDOW_PAGES / 2);
    const startPage = Math.max(1, pageNum - half);
    const endPage = Math.min(this.numPages, startPage + PDF_CHAPTER_WINDOW_PAGES - 1);
    return {
      startPage,
      endPage,
      title: `第 ${startPage}–${endPage} 页`,
      fromToc: false
    };
  }

  private emitLocation(): void {
    const loc = this.getCurrentLocation();
    for (const cb of this.locationListeners) {
      cb(loc);
    }
  }
}

function flattenTocPages(items: TocItem[]): Array<{ title: string; pageNumber: number }> {
  const out: Array<{ title: string; pageNumber: number }> = [];
  const walk = (nodes: TocItem[]): void => {
    for (const n of nodes) {
      if (typeof n.location.pageNumber === 'number') {
        out.push({ title: n.title, pageNumber: n.location.pageNumber });
      }
      if (n.children) walk(n.children);
    }
  };
  walk(items);
  out.sort((a, b) => a.pageNumber - b.pageNumber);
  return out;
}

function findParentPageElement(node: Node): HTMLElement | null {
  let curr: Node | null = node;
  while (curr) {
    if (curr instanceof HTMLElement && curr.dataset.pageNumber) {
      return curr;
    }
    curr = curr.parentNode;
  }
  return null;
}

function findApproximateMatchIndex(fullText: string, query: string): number {
  const direct = fullText.indexOf(query);
  if (direct >= 0) return direct;
  const compactQuery = query.replace(/\s+/g, ' ').trim();
  const compactIdx = fullText.toLowerCase().indexOf(compactQuery.slice(0, 40).toLowerCase());
  return compactIdx;
}

/**
 * Maps a DOM Selection Range inside a PDF.js TextLayer back to the exact underlying
 * PdfTextItemLike coordinates so line-height merging, hyphenation repair, and
 * surrounding paragraph extraction remain accurate even with repeated text or multi-column layouts.
 */
function extractCoordinateSelectionFromSlot(
  slot: PageSlot,
  range: Range
): { selectedText: string; surroundingBefore: string; surroundingAfter: string } | null {
  const { textDivs, rawItems, unscaledHeight } = slot;
  if (textDivs.length === 0 || textDivs.length !== rawItems.length) {
    return null;
  }

  const selectedItems: PdfTextItemLike[] = [];
  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < textDivs.length; i++) {
    const div = textDivs[i];
    let intersects = false;
    try {
      intersects = range.intersectsNode(div);
    } catch {
      intersects = false;
    }
    if (!intersects) continue;

    // Extract exact selected substring within this span
    const subRange = document.createRange();
    subRange.selectNodeContents(div);
    if (range.compareBoundaryPoints(Range.START_TO_START, subRange) > 0) {
      subRange.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, subRange) < 0) {
      subRange.setEnd(range.endContainer, range.endOffset);
    }
    const piece = subRange.toString();
    if (!piece) continue;

    if (firstIdx === -1) firstIdx = i;
    lastIdx = i;

    const item = rawItems[i];
    selectedItems.push({
      ...item,
      str: piece
    });
  }

  if (selectedItems.length === 0 || firstIdx < 0) return null;

  const cleanedSel = cleanPdfPageItems(selectedItems, unscaledHeight, {
    excludeHeaderFooter: false
  }).fullText.trim();
  if (!cleanedSel) return null;

  const beforeItems = rawItems.slice(Math.max(0, firstIdx - 40), firstIdx);
  const afterItems = rawItems.slice(lastIdx + 1, lastIdx + 41);

  const surroundingBefore = cleanPdfPageItems(beforeItems, unscaledHeight, {
    excludeHeaderFooter: true
  })
    .fullText.slice(-SURROUNDING_MAX_CHARS)
    .trim();

  const surroundingAfter = cleanPdfPageItems(afterItems, unscaledHeight, {
    excludeHeaderFooter: true
  })
    .fullText.slice(0, SURROUNDING_MAX_CHARS)
    .trim();

  return {
    selectedText: cleanedSel,
    surroundingBefore,
    surroundingAfter
  };
}
