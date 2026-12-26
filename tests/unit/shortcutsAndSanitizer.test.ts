import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { hasMobiDrm } from '../../src/renderer/adapters/mobiDrm';
import { splitTxtIntoSections } from '../../src/renderer/adapters/txtAdapter';
import { sanitizeChapterDocument } from '../../src/renderer/adapters/xhtmlSanitizer';
import { resolveReaderShortcut } from '../../src/renderer/hooks/shortcutMachine';
import { renderSafeMarkdownHtml } from '../../src/renderer/utils/markdown';

describe('Shortcut state machine, XHTML/Markdown sanitizers, MOBI DRM & TXT splitter', () => {
  it('triggers Q/T via physical e.code even under Chinese IME (e.key === Process)', () => {
    expect(
      resolveReaderShortcut(
        { code: 'KeyQ', key: 'Process', isComposing: true, ctrlKey: false, altKey: false, metaKey: false },
        { hasReaderSelection: true }
      )
    ).toBe('quote');

    expect(
      resolveReaderShortcut(
        { code: 'KeyT', key: 'Process', isComposing: true, ctrlKey: false, altKey: false, metaKey: false },
        { hasReaderSelection: true }
      )
    ).toBe('translate');

    // Empty selection -> ignored
    expect(
      resolveReaderShortcut(
        { code: 'KeyQ', key: 'q', ctrlKey: false, altKey: false, metaKey: false },
        { hasReaderSelection: false }
      )
    ).toBeNull();

    // Modifier keys -> ignored for Q/T
    expect(
      resolveReaderShortcut(
        { code: 'KeyQ', key: 'q', ctrlKey: true, altKey: false, metaKey: false },
        { hasReaderSelection: true }
      )
    ).toBeNull();
    expect(
      resolveReaderShortcut(
        { code: 'KeyT', key: 't', ctrlKey: false, altKey: true, metaKey: false },
        { hasReaderSelection: true }
      )
    ).toBeNull();

    // Editable input protection
    expect(
      resolveReaderShortcut(
        { code: 'KeyQ', key: 'q', ctrlKey: false, altKey: false, metaKey: false },
        { hasReaderSelection: true, activeElement: { tagName: 'TEXTAREA' } }
      )
    ).toBeNull();
    expect(
      resolveReaderShortcut(
        { code: 'KeyT', key: 't', ctrlKey: false, altKey: false, metaKey: false },
        { hasReaderSelection: true, activeElement: { tagName: 'DIV', isContentEditable: true } }
      )
    ).toBeNull();

    // Ctrl+F opens in-book search
    expect(
      resolveReaderShortcut(
        { code: 'KeyF', key: 'f', ctrlKey: true, altKey: false, metaKey: false },
        { hasReaderSelection: false }
      )
    ).toBe('search');
  });

  it('sanitizes malicious XHTML chapters without breaking valid XML/SVG structure', () => {
    const maliciousXhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Malicious</title><script>window.pwned = true;</script></head>
  <body onload="alert(1)">
    <p onclick="evil()">Safe paragraph text</p>
    <img src="https://tracker.evil.com/pixel.png" onerror="alert(2)" />
    <img src="blob:internal-image" alt="local" />
    <a href="javascript:alert(3)">Bad link</a>
    <iframe src="https://evil.com"></iframe>
    <form action="https://evil.com"><input /></form>
    <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4" /></svg>
  </body>
</html>`;

    const dom = new JSDOM(maliciousXhtml, { contentType: 'application/xhtml+xml' });
    const doc = dom.window.document;

    sanitizeChapterDocument(doc);

    expect(doc.getElementsByTagName('script').length).toBe(0);
    expect(doc.getElementsByTagName('iframe').length).toBe(0);
    expect(doc.getElementsByTagName('form').length).toBe(0);
    expect(doc.body.hasAttribute('onload')).toBe(false);
    expect(doc.querySelector('p')?.hasAttribute('onclick')).toBe(false);
    expect(doc.querySelector('p')?.textContent).toBe('Safe paragraph text');

    // Remote tracking pixel src removed, local blob src preserved
    const imgs = doc.getElementsByTagName('img');
    expect(imgs[0].hasAttribute('src')).toBe(false);
    expect(imgs[0].hasAttribute('onerror')).toBe(false);
    expect(imgs[1].getAttribute('src')).toBe('blob:internal-image');

    // javascript: URI removed
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false);

    // Valid SVG preserved
    expect(doc.getElementsByTagName('circle').length).toBe(1);

    // Script-blocking CSP injected
    const cspMeta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(cspMeta?.getAttribute('content')).toContain("script-src 'none'");
  });

  it('sanitizes AI reply Markdown removing scripts and remote images', () => {
    const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
    // Bind global window for DOMPurify in Node test environment
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true });
    try {
      const md = `**核心结论**\n\n<script>alert('xss')</script>\n\n![tracker](https://evil.com/t.png)\n\n[参考链接](https://example.com)`;
      const html = renderSafeMarkdownHtml(md);
      expect(html).toContain('<strong>核心结论</strong>');
      expect(html).not.toContain('<script');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('evil.com');
      expect(html).toContain('href="https://example.com"');
    } finally {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
    }
  });

  it('detects DRM flag in MOBI PalmDOC header accurately', () => {
    const makeMobiHeader = (encryptionFlag: number): Uint8Array => {
      const buf = new Uint8Array(128);
      const view = new DataView(buf.buffer);
      // Magic 'BOOKMOBI' at offset 60
      const magic = 'BOOKMOBI';
      for (let i = 0; i < magic.length; i++) buf[60 + i] = magic.charCodeAt(i);
      view.setUint16(76, 1, false); // numRecords = 1
      view.setUint32(78, 96, false); // record 0 starts at offset 96
      view.setUint16(96 + 12, encryptionFlag, false);
      return buf;
    };

    expect(hasMobiDrm(makeMobiHeader(0))).toBe(false);
    expect(hasMobiDrm(makeMobiHeader(2))).toBe(true);
  });

  it('splits TXT files by Chinese/English chapter headings or falls back to virtual sections', () => {
    const sample = `第一章 初遇\n第一段文字。\n第二段文字。\n第二章 重逢\n第三段文字。`;
    const parsed = splitTxtIntoSections(sample);
    expect(parsed.hasExplicitChapters).toBe(true);
    expect(parsed.sections).toHaveLength(2);
    expect(parsed.sections[0].title).toBe('第一章 初遇');
    expect(parsed.sections[1].title).toBe('第二章 重逢');

    const plainNoChapters = Array.from({ length: 10 }, (_, i) => `段落 ${i}: ` + '文字'.repeat(600)).join('\n');
    const fallback = splitTxtIntoSections(plainNoChapters);
    expect(fallback.hasExplicitChapters).toBe(false);
    expect(fallback.sections.length).toBeGreaterThan(1);
  });
});
