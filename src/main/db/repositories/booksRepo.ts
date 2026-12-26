import type Database from 'better-sqlite3';
import type { BookFormat, BookRecord, LocationHint, TocItem } from '../../../shared/types';

interface BookRow {
  id: string;
  title: string;
  author: string;
  format: string;
  file_name: string;
  file_path: string;
  cover_path: string | null;
  is_fixed_layout: number;
  has_text_layer: number;
  toc_json: string;
  last_location_json: string | null;
  last_opened_at: number;
  created_at: number;
}

function rowToBook(row: BookRow): BookRecord {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    format: row.format as BookFormat,
    fileName: row.file_name,
    filePath: row.file_path,
    coverPath: row.cover_path ?? undefined,
    isFixedLayout: Boolean(row.is_fixed_layout),
    hasTextLayer: Boolean(row.has_text_layer),
    tocJson: row.toc_json,
    lastLocationJson: row.last_location_json ?? undefined,
    lastOpenedAt: row.last_opened_at,
    createdAt: row.created_at
  };
}

export class BooksRepository {
  constructor(private readonly db: Database.Database) {}

  listAll(): BookRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM books ORDER BY last_opened_at DESC, created_at DESC`)
      .all() as BookRow[];
    return rows.map(rowToBook);
  }

  getById(id: string): BookRecord | null {
    const row = this.db.prepare(`SELECT * FROM books WHERE id = ?`).get(id) as BookRow | undefined;
    return row ? rowToBook(row) : null;
  }

  insert(book: BookRecord): BookRecord {
    this.db
      .prepare(
        `INSERT INTO books (
          id, title, author, format, file_name, file_path, cover_path,
          is_fixed_layout, has_text_layer, toc_json, last_location_json, last_opened_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        book.id,
        book.title,
        book.author,
        book.format,
        book.fileName,
        book.filePath,
        book.coverPath ?? null,
        book.isFixedLayout ? 1 : 0,
        book.hasTextLayer ? 1 : 0,
        book.tocJson,
        book.lastLocationJson ?? null,
        book.lastOpenedAt,
        book.createdAt
      );
    return book;
  }

  touchOpened(id: string, ts = Date.now()): void {
    this.db.prepare(`UPDATE books SET last_opened_at = ? WHERE id = ?`).run(ts, id);
  }

  updateMetadata(
    id: string,
    patch: {
      title?: string;
      author?: string;
      coverPath?: string;
      toc?: TocItem[];
      isFixedLayout?: boolean;
      hasTextLayer?: boolean;
    }
  ): BookRecord | null {
    const current = this.getById(id);
    if (!current) return null;

    const nextTitle = patch.title?.trim() ? patch.title.trim() : current.title;
    const nextAuthor = patch.author !== undefined ? patch.author.trim() : current.author;
    const nextCoverPath = patch.coverPath !== undefined ? patch.coverPath : current.coverPath;
    const nextTocJson = patch.toc !== undefined ? JSON.stringify(patch.toc) : current.tocJson;
    const nextFixed = patch.isFixedLayout !== undefined ? patch.isFixedLayout : current.isFixedLayout;
    const nextHasText = patch.hasTextLayer !== undefined ? patch.hasTextLayer : current.hasTextLayer;

    this.db
      .prepare(
        `UPDATE books
         SET title = ?, author = ?, cover_path = ?, toc_json = ?, is_fixed_layout = ?, has_text_layer = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextAuthor,
        nextCoverPath ?? null,
        nextTocJson,
        nextFixed ? 1 : 0,
        nextHasText ? 1 : 0,
        id
      );

    return this.getById(id);
  }

  saveLocation(id: string, location: LocationHint): void {
    const now = Date.now();
    this.db
      .prepare(`UPDATE books SET last_location_json = ?, last_opened_at = ? WHERE id = ?`)
      .run(JSON.stringify(location), now, id);
  }

  deleteById(id: string): void {
    this.db.prepare(`DELETE FROM books WHERE id = ?`).run(id);
  }
}
