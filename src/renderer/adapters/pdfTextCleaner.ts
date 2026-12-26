import {
  PDF_HEADER_FOOTER_CUTOFF_RATIO,
  PDF_LINE_MERGE_THRESHOLD
} from '../../shared/constants';

export interface PdfTextItemLike {
  str: string;
  transform: number[]; // [scaleX, skewY, skewX, scaleY, tx, ty]
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface PdfLine {
  y: number; // PDF coordinate Y (bottom-up)
  xMin: number;
  xMax: number;
  height: number;
  text: string;
}

const CJK_CHAR_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F]/;
const LATIN_WORD_END_RE = /[A-Za-z0-9\u00C0-\u024F]$/;
const LATIN_WORD_START_RE = /^[A-Za-z0-9\u00C0-\u024F]/;

/**
 * Groups raw PDF.js textContent.items into visual lines ordered top-to-bottom.
 * Automatically filters out header/footer noise in the top/bottom 6% of page height
 * when pageHeight > 0 and excludeHeaderFooter is enabled.
 */
export function groupPdfItemsIntoLines(
  items: PdfTextItemLike[],
  pageHeight: number,
  options?: { excludeHeaderFooter?: boolean; cutoffRatio?: number }
): PdfLine[] {
  const excludeHF = options?.excludeHeaderFooter ?? true;
  const cutoff = options?.cutoffRatio ?? PDF_HEADER_FOOTER_CUTOFF_RATIO;

  const filtered = items.filter((item) => {
    if (!item || typeof item.str !== 'string') return false;
    if (item.str.trim().length === 0) return false;
    return Array.isArray(item.transform) && item.transform.length >= 6;
  });

  if (filtered.length === 0) return [];

  // Build provisional lines by clustering items with close Y coordinates
  const rawClusters: Array<{
    ySum: number;
    count: number;
    maxH: number;
    items: Array<{ x: number; w: number; h: number; str: string }>;
  }> = [];

  for (const item of filtered) {
    const x = item.transform[4];
    const y = item.transform[5];
    const h = Math.abs(item.height || item.transform[3] || item.transform[0] || 12) || 12;

    let matched = false;
    for (const cluster of rawClusters) {
      const avgY = cluster.ySum / cluster.count;
      const tolerance = Math.max(2, Math.min(cluster.maxH, h) * 0.45);
      if (Math.abs(y - avgY) <= tolerance) {
        cluster.ySum += y;
        cluster.count += 1;
        cluster.maxH = Math.max(cluster.maxH, h);
        cluster.items.push({ x, w: item.width || 0, h, str: item.str });
        matched = true;
        break;
      }
    }

    if (!matched) {
      rawClusters.push({
        ySum: y,
        count: 1,
        maxH: h,
        items: [{ x, w: item.width || 0, h, str: item.str }]
      });
    }
  }

  // Sort top-to-bottom (in PDF coordinates, larger Y is higher on the page)
  rawClusters.sort((a, b) => b.ySum / b.count - a.ySum / a.count);

  const lines: PdfLine[] = [];
  for (const cluster of rawClusters) {
    cluster.items.sort((a, b) => a.x - b.x);
    let lineText = '';
    let prevRight = -Infinity;
    let xMin = Infinity;
    let xMax = -Infinity;

    for (const seg of cluster.items) {
      const piece = seg.str;
      if (seg.x < xMin) xMin = seg.x;
      if (seg.x + seg.w > xMax) xMax = seg.x + seg.w;

      if (lineText.length === 0) {
        lineText = piece;
      } else {
        const gap = seg.x - prevRight;
        const spaceThreshold = Math.max(1.5, cluster.maxH * 0.18);
        const alreadySpaced = /\s$/.test(lineText) || /^\s/.test(piece);
        if (!alreadySpaced && gap > spaceThreshold && needsSpaceBetween(lineText, piece)) {
          lineText += ' ' + piece;
        } else {
          lineText += piece;
        }
      }
      prevRight = Math.max(prevRight, seg.x + seg.w);
    }

    const trimmed = lineText.replace(/[ \t]+/g, ' ').trim();
    if (!trimmed) continue;

    const avgY = cluster.ySum / cluster.count;

    // Header/footer filtering: top 6% (y > pageHeight * (1 - cutoff)) or bottom 6% (y < pageHeight * cutoff)
    // Only drop short lines (book title headers, page numbers) per spec §3.2
    if (excludeHF && pageHeight > 0) {
      const inTopMargin = avgY >= pageHeight * (1 - cutoff);
      const inBottomMargin = avgY <= pageHeight * cutoff;
      if ((inTopMargin || inBottomMargin) && trimmed.length <= 80) {
        continue;
      }
    }

    lines.push({
      y: avgY,
      xMin: Number.isFinite(xMin) ? xMin : 0,
      xMax: Number.isFinite(xMax) ? xMax : 0,
      height: cluster.maxH,
      text: trimmed
    });
  }

  return lines;
}

/**
 * Joins two adjacent lines inside the same paragraph:
 * - Repairs English end-of-line hyphenation (e.g. "architec-" + "ture" -> "architecture")
 * - Joins CJK text seamlessly without extra spaces
 * - Adds a single space between Latin words
 */
export function joinWrappedLine(prevText: string, nextText: string): string {
  const left = prevText.trimEnd();
  const right = nextText.trimStart();
  if (!left) return right;
  if (!right) return left;

  // Hyphenated English word split across lines: "architec-" + "ture" -> "architecture"
  // Avoid collapsing double-dash em-dashes ("--") or standalone " - "
  if (/[A-Za-z\u00C0-\u024F]-$/.test(left) && /^[a-z\u00E0-\u024F]/.test(right)) {
    return `${left.slice(0, -1)}${right}`;
  }

  if (needsSpaceBetween(left, right)) {
    return `${left} ${right}`;
  }
  return `${left}${right}`;
}

function needsSpaceBetween(left: string, right: string): boolean {
  const lastChar = left[left.length - 1];
  const firstChar = right[0];
  if (!lastChar || !firstChar) return false;
  if (/\s/.test(lastChar) || /\s/.test(firstChar)) return false;

  // Seamless join if both sides are CJK or CJK punctuation
  if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar)) {
    return false;
  }
  if (/[，。；：！？、“”‘’（）【】《》]/.test(lastChar) || /[，。；：！？、“”‘’（）【】《》]/.test(firstChar)) {
    return false;
  }

  // Space between Latin words or sentence punctuation followed by Latin
  if (LATIN_WORD_END_RE.test(left) && LATIN_WORD_START_RE.test(right)) {
    return true;
  }
  if (/[.,;:!?)}\]"'’]$/.test(lastChar) && /^[A-Za-z0-9\u00C0-\u024F("'“‘]/.test(firstChar)) {
    return true;
  }
  if (LATIN_WORD_END_RE.test(left) && /^["'(“‘]/.test(firstChar)) {
    return true;
  }
  return false;
}

/**
 * Merges visual PDF lines into natural paragraphs using coordinate line-height heuristics (spec §3.2):
 * - Vertical gap <= 1.4 * lineHeight AND no significant first-line indent -> merge into same paragraph
 * - Vertical gap > 1.4 * lineHeight OR obvious first-line indent -> start new paragraph (\n\n)
 */
export function mergePdfLinesToParagraphs(
  lines: PdfLine[],
  mergeThreshold = PDF_LINE_MERGE_THRESHOLD
): string[] {
  if (lines.length === 0) return [];

  // Estimate left margin baseline from the lower quartile of xMin
  const sortedX = [...lines.map((l) => l.xMin)].sort((a, b) => a - b);
  const leftBaseline = sortedX[Math.floor(sortedX.length * 0.2)] ?? 0;

  const paragraphs: string[] = [];
  let currentPara = lines[0].text;
  let prev = lines[0];

  for (let i = 1; i < lines.length; i++) {
    const curr = lines[i];
    const lineHeight = Math.max(8, (prev.height + curr.height) / 2);
    // Vertical distance between baselines minus 1 lineHeight gives inter-line leading,
    // or baseline-to-baseline ratio directly against 1.4 * lineHeight.
    // Standard single-spaced body text has baseline delta ~1.15-1.35 * fontSize;
    // paragraph breaks typically have baseline delta > 1.4 * lineHeight.
    const yDelta = Math.abs(prev.y - curr.y);
    const hasFirstLineIndent = curr.xMin - leftBaseline >= lineHeight * 1.1 && prev.xMin <= leftBaseline + lineHeight * 0.5;
    const prevEndsHard = /[。！？.!?]["”’)]*$/.test(prev.text) && hasFirstLineIndent;
    const isLargeGap = yDelta > lineHeight * mergeThreshold;

    if (isLargeGap || hasFirstLineIndent || prevEndsHard) {
      paragraphs.push(currentPara.trim());
      currentPara = curr.text;
    } else {
      currentPara = joinWrappedLine(currentPara, curr.text);
    }
    prev = curr;
  }

  if (currentPara.trim()) {
    paragraphs.push(currentPara.trim());
  }

  return paragraphs;
}

export function cleanPdfPageItems(
  items: PdfTextItemLike[],
  pageHeight: number,
  options?: { excludeHeaderFooter?: boolean }
): { paragraphs: string[]; fullText: string } {
  const lines = groupPdfItemsIntoLines(items, pageHeight, options);
  const paragraphs = mergePdfLinesToParagraphs(lines);
  return {
    paragraphs,
    fullText: paragraphs.join('\n\n')
  };
}

/**
 * Fallback text cleaner when cleaning a raw DOM selection string from PDF.js text layer
 * (used together with coordinate-cleaned page paragraphs to recover exact clean text).
 */
export function cleanRawPdfSelectionText(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const rawLines = normalized.split('\n');
  let out = '';
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line) {
      if (out && !out.endsWith('\n\n')) out += '\n\n';
      continue;
    }
    if (!out || out.endsWith('\n\n')) {
      out += line;
    } else {
      out = joinWrappedLine(out, line);
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}
