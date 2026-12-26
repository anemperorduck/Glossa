const FORBIDDEN_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'applet',
  'base',
  'meta'
]);

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster']);

const CHAPTER_CSP =
  "default-src 'self' blob: data:; script-src 'none'; object-src 'none'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob: data:; font-src 'self' blob: data:; connect-src 'none';";

/**
 * DOM-level sanitizer for untrusted EPUB2/3 XHTML & HTML documents (spec §7.2).
 * Operates directly on the parsed Document tree (safe for strict XML/XHTML, SVG, MathML)
 * rather than running HTML-mode regex/DOMPurify on raw XHTML strings.
 */
export function sanitizeChapterDocument(doc: Document): void {
  if (!doc || !doc.documentElement) return;

  // 1. Remove forbidden elements (collect first to avoid live NodeList mutation issues)
  const toRemove: Element[] = [];
  const allElements = doc.getElementsByTagName('*');
  for (let i = 0; i < allElements.length; i++) {
    const el = allElements[i];
    const localName = (el.localName || el.tagName || '').toLowerCase();
    if (FORBIDDEN_TAGS.has(localName)) {
      // Preserve charset meta tags while stripping http-equiv refresh/CSP overrides
      if (localName === 'meta' && el.hasAttribute('charset') && !el.hasAttribute('http-equiv')) {
        continue;
      }
      toRemove.push(el);
      continue;
    }

    // 2. Strip inline event handlers (on*) and dangerous URI schemes (javascript:, vbscript:, remote http/https on media)
    const attrsToRemove: string[] = [];
    for (let a = 0; a < el.attributes.length; a++) {
      const attr = el.attributes[a];
      const attrName = attr.name.toLowerCase();
      const attrVal = attr.value.trim();

      if (attrName.startsWith('on')) {
        attrsToRemove.push(attr.name);
        continue;
      }

      if (URL_ATTRS.has(attrName)) {
        const lowerVal = attrVal.replace(/[\s\u0000-\u001F]+/g, '').toLowerCase();
        if (lowerVal.startsWith('javascript:') || lowerVal.startsWith('vbscript:')) {
          attrsToRemove.push(attr.name);
          continue;
        }
        // Strip remote tracking pixels/resources from img/source/link/audio/video
        if (
          (localName === 'img' ||
            localName === 'image' ||
            localName === 'source' ||
            localName === 'audio' ||
            localName === 'video' ||
            localName === 'link') &&
          /^https?:\/\//i.test(attrVal)
        ) {
          attrsToRemove.push(attr.name);
        }
      }

      // Remove CSS expressions or remote url() inside inline style attributes
      if (attrName === 'style' && /url\s*\(\s*['"]?https?:/i.test(attrVal)) {
        el.setAttribute(attr.name, attrVal.replace(/url\s*\(\s*['"]?https?:[^)]+\)/gi, 'none'));
      }
    }

    for (const name of attrsToRemove) {
      el.removeAttribute(name);
    }
  }

  for (const el of toRemove) {
    el.parentNode?.removeChild(el);
  }

  // 3. Inject script-blocking CSP meta tag into <head>
  const head =
    doc.head ||
    doc.getElementsByTagName('head')[0] ||
    doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'head')[0];
  if (head) {
    const ns = doc.documentElement.namespaceURI;
    const meta = ns ? doc.createElementNS(ns, 'meta') : doc.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', CHAPTER_CSP);
    head.insertBefore(meta, head.firstChild);
  }
}
