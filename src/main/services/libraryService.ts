import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import chardet from 'chardet';
import iconv from 'iconv-lite';
import { SUPPORTED_BOOK_EXTENSIONS } from '../../shared/constants';
import type { ImportBookResult } from '../../shared/ipc';
import type { BookFormat, BookMetadataUpdate, BookRecord } from '../../shared/types';
import type { BooksRepository } from '../db/repositories/booksRepo';
import type { SettingsService } from './settingsService';

const COVER_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg'
};

export function detectFormatFromFilePath(filePath: string): BookFormat | null {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  if ((SUPPORTED_BOOK_EXTENSIONS as readonly string[]).includes(ext)) {
    return ext as BookFormat;
  }
  return null;
}

export function isPathNestedOrEqual(dirA: string, dirB: string): boolean {
  const normA = path.resolve(dirA).toLowerCase();
  const normB = path.resolve(dirB).toLowerCase();
  if (normA === normB) return true;
  const relAB = path.relative(normA, normB);
  const relBA = path.relative(normB, normA);
  return (
    (relAB !== '' && !relAB.startsWith('..') && !path.isAbsolute(relAB)) ||
    (relBA !== '' && !relBA.startsWith('..') && !path.isAbsolute(relBA))
  );
}

export class LibraryService {
  private readonly coversDir: string;

  constructor(
    private readonly booksRepo: BooksRepository,
    private readonly settingsService: SettingsService,
    userDataDir: string
  ) {
    this.coversDir = path.join(userDataDir, 'covers');
    fs.mkdirSync(this.coversDir, { recursive: true });
    fs.mkdirSync(this.settingsService.getLibraryDir(), { recursive: true });
  }

  getBookAbsolutePath(book: BookRecord): string {
    return path.join(this.settingsService.getLibraryDir(), book.filePath);
  }

  getCoverAbsolutePath(book: BookRecord): string | null {
    if (!book.coverPath) return null;
    const candidate = path.join(this.coversDir, book.coverPath);
    return fs.existsSync(candidate) ? candidate : null;
  }

  importBook(sourceFilePath: string): ImportBookResult {
    const resolvedSource = path.resolve(sourceFilePath);
    if (!fs.existsSync(resolvedSource)) {
      throw new Error(`文件不存在：${resolvedSource}`);
    }

    const stat = fs.statSync(resolvedSource);
    if (!stat.isFile()) {
      throw new Error('仅支持导入单个书籍文件');
    }

    const format = detectFormatFromFilePath(resolvedSource);
    if (!format) {
      throw new Error(
        `不支持的文件格式（仅支持 ${SUPPORTED_BOOK_EXTENSIONS.map((e) => `.${e}`).join(' / ')}）`
      );
    }

    // Read-only hash computation
    const fileBytes = fs.readFileSync(resolvedSource);
    const sha256 = crypto.createHash('sha256').update(fileBytes).digest('hex');

    const existing = this.booksRepo.getById(sha256);
    if (existing) {
      // Ensure local copy exists if library directory was cleaned manually
      const existingAbs = this.getBookAbsolutePath(existing);
      if (!fs.existsSync(existingAbs)) {
        fs.mkdirSync(path.dirname(existingAbs), { recursive: true });
        fs.copyFileSync(resolvedSource, existingAbs);
      }
      this.booksRepo.touchOpened(existing.id);
      return {
        book: this.booksRepo.getById(existing.id) ?? existing,
        duplicate: true
      };
    }

    const libraryDir = this.settingsService.getLibraryDir();
    fs.mkdirSync(libraryDir, { recursive: true });

    const relativeFilePath = `${sha256}.${format}`;
    const destPath = path.join(libraryDir, relativeFilePath);
    fs.copyFileSync(resolvedSource, destPath);

    const fileName = path.basename(resolvedSource);
    const baseTitle = path.basename(resolvedSource, path.extname(resolvedSource));
    const now = Date.now();

    const record: BookRecord = {
      id: sha256,
      title: baseTitle,
      author: '',
      format,
      fileName,
      filePath: relativeFilePath,
      isFixedLayout: false,
      hasTextLayer: true,
      tocJson: '[]',
      lastOpenedAt: now,
      createdAt: now
    };

    this.booksRepo.insert(record);
    return { book: record, duplicate: false };
  }

  updateBookMetadata(update: BookMetadataUpdate): BookRecord {
    const existing = this.booksRepo.getById(update.bookId);
    if (!existing) {
      throw new Error(`未找到书籍：${update.bookId}`);
    }

    let coverPath: string | undefined = undefined;
    if (update.coverDataUrl && update.coverDataUrl.startsWith('data:image/')) {
      const saved = this.saveCoverDataUrl(update.bookId, update.coverDataUrl);
      if (saved) {
        coverPath = saved;
      }
    }

    const updated = this.booksRepo.updateMetadata(update.bookId, {
      title: update.title,
      author: update.author,
      coverPath,
      toc: update.toc,
      isFixedLayout: update.isFixedLayout,
      hasTextLayer: update.hasTextLayer
    });

    if (!updated) {
      throw new Error(`更新书籍元数据失败：${update.bookId}`);
    }
    return updated;
  }

  private saveCoverDataUrl(bookId: string, dataUrl: string): string | null {
    const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) return null;
    const mime = match[1].toLowerCase();
    const ext = COVER_MIME_EXT[mime] || 'png';
    const fileName = `${bookId}.${ext}`;
    const dest = path.join(this.coversDir, fileName);

    fs.mkdirSync(this.coversDir, { recursive: true });
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    // Guard against absurdly huge embedded cover data (>10MB)
    if (buf.byteLength === 0 || buf.byteLength > 10 * 1024 * 1024) {
      return null;
    }
    fs.writeFileSync(dest, buf);
    return fileName;
  }

  deleteBook(bookId: string): void {
    const book = this.booksRepo.getById(bookId);
    if (!book) return;

    const absBookPath = this.getBookAbsolutePath(book);
    const absCoverPath = this.getCoverAbsolutePath(book);

    // Cascade delete in SQLite (profiles, bookmarks, threads, messages)
    this.booksRepo.deleteById(bookId);

    // Clean up local copies
    try {
      if (fs.existsSync(absBookPath)) fs.unlinkSync(absBookPath);
    } catch {
      // ignore fs cleanup error
    }
    try {
      if (absCoverPath && fs.existsSync(absCoverPath)) fs.unlinkSync(absCoverPath);
    } catch {
      // ignore fs cleanup error
    }
  }

  /**
   * Atomically migrates library files to a new directory with full rollback on error.
   * Per spec §3.1: validates target writability and non-nesting before copying.
   */
  changeLibraryDir(newDirRaw: string): { libraryDir: string; migratedCount: number } {
    const oldDir = path.resolve(this.settingsService.getLibraryDir());
    const newDir = path.resolve(newDirRaw);

    if (isPathNestedOrEqual(oldDir, newDir)) {
      throw new Error('新书库目录不能与当前目录相同或存在父子嵌套关系');
    }

    // Validate writability
    try {
      fs.mkdirSync(newDir, { recursive: true });
      const probeFile = path.join(newDir, `.glossa_write_test_${Date.now()}`);
      fs.writeFileSync(probeFile, 'ok');
      fs.unlinkSync(probeFile);
    } catch (err) {
      throw new Error(
        `目标目录不可写：${err instanceof Error ? err.message : String(err)}`
      );
    }

    const books = this.booksRepo.listAll();
    const copiedNewPaths: string[] = [];
    const oldPathsToDelete: string[] = [];

    try {
      for (const book of books) {
        const src = path.join(oldDir, book.filePath);
        const dst = path.join(newDir, book.filePath);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
          copiedNewPaths.push(dst);
          oldPathsToDelete.push(src);
        }
      }

      // Persist new directory setting
      this.settingsService.setLibraryDir(newDir);
    } catch (err) {
      // Rollback any copied files and keep old libraryDir intact
      for (const p of copiedNewPaths) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
      this.settingsService.setLibraryDir(oldDir);
      throw new Error(
        `书库目录迁移失败并已回滚：${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Migration succeeded: remove old copies
    for (const oldPath of oldPathsToDelete) {
      try {
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // non-fatal cleanup failure
      }
    }

    return { libraryDir: newDir, migratedCount: copiedNewPaths.length };
  }

  /**
   * Decodes a TXT book file in Main process using chardet + iconv-lite.
   */
  readTxtBookDecoded(bookId: string): { text: string; encoding: string } {
    const book = this.booksRepo.getById(bookId);
    if (!book) {
      throw new Error(`未找到书籍：${bookId}`);
    }
    const absPath = this.getBookAbsolutePath(book);
    if (!fs.existsSync(absPath)) {
      throw new Error(`本地书籍文件缺失：${book.fileName}`);
    }
    const buf = fs.readFileSync(absPath);
    const detected = chardet.detect(buf.subarray(0, Math.min(buf.length, 65536))) || 'UTF-8';
    const normalizedEnc = normalizeChardetEncoding(detected);
    const text = iconv.encodingExists(normalizedEnc)
      ? iconv.decode(buf, normalizedEnc)
      : buf.toString('utf-8');
    // Strip UTF-8 BOM if present
    return {
      text: text.replace(/^\uFEFF/, ''),
      encoding: normalizedEnc
    };
  }
}

function normalizeChardetEncoding(enc: string): string {
  const upper = enc.toUpperCase();
  if (upper === 'GB2312' || upper === 'GBK' || upper === 'GB18030' || upper === 'ISO-2022-CN') {
    return 'gb18030';
  }
  if (upper.startsWith('UTF-16LE') || upper === 'UTF-16') return 'utf16le';
  if (upper.startsWith('UTF-16BE')) return 'utf16be';
  if (upper.startsWith('UTF-8') || upper === 'ASCII') return 'utf8';
  if (upper.includes('BIG5')) return 'big5';
  if (upper.includes('SHIFT_JIS') || upper === 'SJIS') return 'shift_jis';
  return enc.toLowerCase();
}
