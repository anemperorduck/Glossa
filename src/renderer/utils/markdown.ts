import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({
  gfm: true,
  breaks: true
});

/**
 * Renders AI reply Markdown safely per spec §7.2:
 * - Parses Markdown via `marked`
 * - Sanitizes strictly via `DOMPurify`
 * - Strips all `<script>`, raw HTML event handlers, `<img>` (prevents remote tracking pixels),
 *   `<iframe>`, `<form>`, `<object>`, `<embed>`
 * - Forces external links to open safely via explicit click handler (no auto-navigation)
 */
export function renderSafeMarkdownHtml(markdown: string): string {
  if (!markdown) return '';
  const rawHtml = marked.parse(markdown, { async: false }) as string;

  const purifier =
    typeof DOMPurify.sanitize === 'function'
      ? DOMPurify
      : (DOMPurify as unknown as (win: Window) => typeof DOMPurify)(globalThis.window);

  return purifier.sanitize(rawHtml, {
    ALLOWED_TAGS: [
      'p',
      'br',
      'strong',
      'b',
      'em',
      'i',
      'code',
      'pre',
      'blockquote',
      'ul',
      'ol',
      'li',
      'h1',
      'h2',
      'h3',
      'h4',
      'hr',
      'a',
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'del',
      'span'
    ],
    ALLOWED_ATTR: ['href', 'title', 'class'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'img', 'svg', 'math'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'style'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i
  });
}
