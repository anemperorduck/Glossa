import { describe, expect, it } from 'vitest';
import {
  cleanPdfPageItems,
  cleanRawPdfSelectionText,
  groupPdfItemsIntoLines,
  joinWrappedLine,
  type PdfTextItemLike
} from '../../src/renderer/adapters/pdfTextCleaner';

function makeItem(str: string, x: number, y: number, width = 100, height = 12): PdfTextItemLike {
  return {
    str,
    transform: [height, 0, 0, height, x, y],
    width,
    height
  };
}

describe('PDF coordinate line-height text cleaner', () => {
  it('merges English wrapped lines and repairs end-of-line hyphenation', () => {
    expect(joinWrappedLine('modern architec-', 'ture enables scale')).toBe(
      'modern architecture enables scale'
    );
    expect(joinWrappedLine('distributed systems', 'require consensus.')).toBe(
      'distributed systems require consensus.'
    );
    // Chinese joins seamlessly without spaces
    expect(joinWrappedLine('分布式系统的核心在于', '一致性与容错能力。')).toBe(
      '分布式系统的核心在于一致性与容错能力。'
    );
  });

  it('filters top 6% header and bottom 6% footer lines while preserving body paragraphs', () => {
    const pageHeight = 800;
    const items: PdfTextItemLike[] = [
      // Header in top 6% (y >= 752)
      makeItem('Designing Data-Intensive Applications', 72, 770, 220, 10),
      // Paragraph 1 (3 closely spaced lines, yDelta = 15 <= 1.4 * 12 = 16.8)
      makeItem('Distributed architec-', 72, 680, 150, 12),
      makeItem('ture relies on', 72, 665, 110, 12),
      makeItem('replicated logs.', 72, 650, 120, 12),
      // Paragraph 2 (yDelta = 28 > 1.4 * 12 -> real paragraph break!)
      makeItem('However, network', 72, 622, 130, 12),
      makeItem('partitions happen.', 72, 607, 130, 12),
      // Footer page number in bottom 6% (y <= 48)
      makeItem('42', 300, 30, 18, 10)
    ];

    const lines = groupPdfItemsIntoLines(items, pageHeight, { excludeHeaderFooter: true });
    expect(lines.map((l) => l.text)).not.toContain('Designing Data-Intensive Applications');
    expect(lines.map((l) => l.text)).not.toContain('42');

    const cleaned = cleanPdfPageItems(items, pageHeight, { excludeHeaderFooter: true });
    expect(cleaned.paragraphs).toHaveLength(2);
    expect(cleaned.paragraphs[0]).toBe('Distributed architecture relies on replicated logs.');
    expect(cleaned.paragraphs[1]).toBe('However, network partitions happen.');
  });

  it('preserves Chinese paragraphs separated by first-line indentation', () => {
    const pageHeight = 800;
    const items: PdfTextItemLike[] = [
      makeItem('第一段正文第一行内容，讲述基本原理', 72, 680, 260, 12),
      makeItem('以及其在工程中的实际表现。', 72, 665, 200, 12),
      // Indented first line of paragraph 2 (x = 96 vs baseline 72, delta = 24 >= 12 * 1.1)
      makeItem('第二段首行缩进开启新的论点。', 96, 650, 210, 12),
      makeItem('紧随其后继续展开说明。', 72, 635, 190, 12)
    ];

    const cleaned = cleanPdfPageItems(items, pageHeight);
    expect(cleaned.paragraphs).toHaveLength(2);
    expect(cleaned.paragraphs[0]).toBe('第一段正文第一行内容，讲述基本原理以及其在工程中的实际表现。');
    expect(cleaned.paragraphs[1]).toBe('第二段首行缩进开启新的论点。紧随其后继续展开说明。');
  });

  it('cleans raw PDF selection text fallback without broken hyphens', () => {
    const raw = 'This is an exam-\nple of a broken\nline.\n\nSecond para-\ngraph here.';
    expect(cleanRawPdfSelectionText(raw)).toBe(
      'This is an example of a broken line.\n\nSecond paragraph here.'
    );
  });
});
