import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import type { BooksRepository } from './db/repositories/booksRepo';
import type { LibraryService } from './services/libraryService';

const MIME_BY_EXT: Record<string, string> = {
  '.epub': 'application/epub+zip',
  '.mobi': 'application/x-mobipocket-ebook',
  '.azw3': 'application/vnd.amazon.ebook',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2'
};

export function registerAppBookScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'app-book',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true
      }
    }
  ]);
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

/**
 * Serves a local file with full HTTP Range (206 Partial Content) support
 * so PDF.js can stream large PDFs without loading them wholly into memory.
 */
export function createRangeFileResponse(filePath: string, request: Request): Response {
  if (!fs.existsSync(filePath)) {
    return new Response('Not Found', { status: 404 });
  }

  const stat = fs.statSync(filePath);
  const totalSize = stat.size;
  const contentType = getMimeType(filePath);

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length'
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      }
    });
  }

  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return new Response('Invalid Range', {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }

    let start = match[1] ? Number.parseInt(match[1], 10) : 0;
    let end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;

    if (!match[1] && match[2]) {
      // Suffix range: bytes=-N
      const suffix = Number.parseInt(match[2], 10);
      start = Math.max(0, totalSize - suffix);
      end = totalSize - 1;
    }

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` }
      });
    }

    end = Math.min(end, totalSize - 1);
    const chunkSize = end - start + 1;
    const nodeStream = fs.createReadStream(filePath, { start, end });
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    return new Response(webStream, {
      status: 206,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Length': String(chunkSize),
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      }
    });
  }

  const nodeStream = fs.createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

  return new Response(webStream, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': contentType,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }
  });
}

export function installAppBookProtocol(
  booksRepo: BooksRepository,
  libraryService: LibraryService
): void {
  const pdfjsAssetRoot = (() => {
    const builtDir = path.resolve(__dirname, '../renderer/pdfjs');
    if (fs.existsSync(builtDir)) return builtDir;
    return path.resolve(process.cwd(), 'src/renderer/public/pdfjs');
  })();

  protocol.handle('app-book', (request) => {
    try {
      const url = new URL(request.url);
      const resourceType = url.hostname; // 'book' | 'cover' | 'asset'
      const rawPath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));

      if (resourceType === 'asset') {
        if (!rawPath.startsWith('pdfjs/')) {
          return new Response('Forbidden', { status: 403 });
        }
        const subPath = rawPath.slice('pdfjs/'.length);
        const targetAbs = path.resolve(pdfjsAssetRoot, subPath);
        const rel = path.relative(pdfjsAssetRoot, targetAbs);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          return new Response('Forbidden', { status: 403 });
        }
        return createRangeFileResponse(targetAbs, request);
      }

      // Strict SHA-256 hex allowlist prevents any path traversal
      if (!/^[a-f0-9]{64}$/i.test(rawPath)) {
        return new Response('Forbidden', { status: 403 });
      }

      const book = booksRepo.getById(rawPath);
      if (!book) {
        return new Response('Not Found', { status: 404 });
      }

      if (resourceType === 'book') {
        const absPath = libraryService.getBookAbsolutePath(book);
        return createRangeFileResponse(absPath, request);
      }

      if (resourceType === 'cover') {
        const coverAbs = libraryService.getCoverAbsolutePath(book);
        if (!coverAbs) {
          return new Response('Not Found', { status: 404 });
        }
        return createRangeFileResponse(coverAbs, request);
      }

      return new Response('Not Found', { status: 404 });
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });
}
