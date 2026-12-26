import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ChatThread } from '../../../shared/types';

interface ThreadRow {
  id: string;
  book_id: string;
  title: string;
  chapter_title: string;
  created_at: number;
  updated_at: number;
}

function rowToThread(row: ThreadRow): ChatThread {
  return {
    id: row.id,
    bookId: row.book_id,
    title: row.title,
    chapterTitle: row.chapter_title,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class ThreadsRepository {
  constructor(private readonly db: Database.Database) {}

  listByBook(bookId: string): ChatThread[] {
    const rows = this.db
      .prepare(`SELECT * FROM chat_threads WHERE book_id = ? ORDER BY updated_at DESC, created_at DESC`)
      .all(bookId) as ThreadRow[];
    return rows.map(rowToThread);
  }

  getById(id: string): ChatThread | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_threads WHERE id = ?`)
      .get(id) as ThreadRow | undefined;
    return row ? rowToThread(row) : null;
  }

  create(bookId: string, title: string, chapterTitle = ''): ChatThread {
    const id = crypto.randomUUID();
    const now = Date.now();
    const finalTitle = title.trim() || chapterTitle.trim() || '新话题';
    this.db
      .prepare(
        `INSERT INTO chat_threads (id, book_id, title, chapter_title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, bookId, finalTitle, chapterTitle, now, now);
    return {
      id,
      bookId,
      title: finalTitle,
      chapterTitle,
      createdAt: now,
      updatedAt: now
    };
  }

  rename(id: string, title: string): ChatThread | null {
    const now = Date.now();
    this.db
      .prepare(`UPDATE chat_threads SET title = ?, updated_at = ? WHERE id = ?`)
      .run(title.trim() || '未命名话题', now, id);
    return this.getById(id);
  }

  touch(id: string, chapterTitle?: string): void {
    const now = Date.now();
    if (chapterTitle !== undefined) {
      this.db
        .prepare(`UPDATE chat_threads SET updated_at = ?, chapter_title = ? WHERE id = ?`)
        .run(now, chapterTitle, id);
    } else {
      this.db.prepare(`UPDATE chat_threads SET updated_at = ? WHERE id = ?`).run(now, id);
    }
  }

  delete(id: string): void {
    this.db.prepare(`DELETE FROM chat_threads WHERE id = ?`).run(id);
  }
}
