import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { BookmarkRecord, LocationHint } from '../../../shared/types';

interface BookmarkRow {
  id: string;
  book_id: string;
  title: string;
  excerpt: string;
  location_json: string;
  created_at: number;
}

function rowToBookmark(row: BookmarkRow): BookmarkRecord {
  return {
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    excerpt: row.excerpt,
    location: JSON.parse(row.location_json) as LocationHint,
    createdAt: row.created_at
  };
}

export class BookmarksRepository {
  constructor(private readonly db: Database.Database) {}

  listByBook(bookId: string): BookmarkRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC`)
      .all(bookId) as BookmarkRow[];
    return rows.map(rowToBookmark);
  }

  create(input: {
    bookId: string;
    title: string;
    excerpt: string;
    location: LocationHint;
  }): BookmarkRecord {
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO bookmarks (id, book_id, title, excerpt, location_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.bookId, input.title, input.excerpt, JSON.stringify(input.location), createdAt);
    return {
      id,
      bookId: input.bookId,
      title: input.title,
      excerpt: input.excerpt,
      location: input.location,
      createdAt
    };
  }

  delete(id: string): void {
    this.db.prepare(`DELETE FROM bookmarks WHERE id = ?`).run(id);
  }
}
