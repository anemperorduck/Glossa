import { describe, expect, it } from 'vitest';
import {
  buildContentSecurityPolicy,
  isAllowedRendererUrl
} from '../../src/main/security';

describe('Electron security policy (CSP & external network blocking)', () => {
  it('enforces strict packaged CSP without unsafe-inline scripts and permits foliate/pdfjs local directives', () => {
    const prodCsp = buildContentSecurityPolicy(false);
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(prodCsp).toContain("style-src 'self' 'unsafe-inline'");
    expect(prodCsp).toContain('frame-src blob:');
    expect(prodCsp).toContain("worker-src 'self' blob:");
    expect(prodCsp).toContain("connect-src 'self' app-book: blob: data:");
    expect(prodCsp).toContain("img-src 'self' blob: data: app-book:");
    expect(prodCsp).toContain("object-src 'none'");
  });

  it('blocks all external http/https requests in renderer while allowing app-book/blob/data/file', () => {
    // Packaged mode blocks ALL http/https including localhost
    expect(isAllowedRendererUrl('https://tracker.evil.com/pixel.gif', false)).toBe(false);
    expect(isAllowedRendererUrl('http://evil.com/script.js', false)).toBe(false);
    expect(isAllowedRendererUrl('http://localhost:5173/index.html', false)).toBe(false);

    // Local whitelisted schemes allowed
    expect(isAllowedRendererUrl('app-book://book/abc123', false)).toBe(true);
    expect(isAllowedRendererUrl('app-book://cover/abc123', false)).toBe(true);
    expect(isAllowedRendererUrl('blob:null/1234-5678', false)).toBe(true);
    expect(isAllowedRendererUrl('data:image/png;base64,AAAA', false)).toBe(true);
    expect(isAllowedRendererUrl('file:///C:/app/index.html', false)).toBe(true);

    // Dev mode allows local Vite dev server only, still blocks external internet
    expect(isAllowedRendererUrl('http://localhost:5173/src/main.tsx', true, 'http://localhost:5173')).toBe(true);
    expect(isAllowedRendererUrl('https://tracker.evil.com/pixel.gif', true, 'http://localhost:5173')).toBe(false);
  });
});
