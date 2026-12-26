import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  cover_path TEXT,
  is_fixed_layout INTEGER NOT NULL DEFAULT 0,
  has_text_layer INTEGER NOT NULL DEFAULT 1,
  toc_json TEXT NOT NULL DEFAULT '[]',
  last_location_json TEXT,
  last_opened_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS book_profiles (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  summary TEXT NOT NULL DEFAULT '',
  domain_context TEXT NOT NULL DEFAULT '',
  glossary TEXT NOT NULL DEFAULT '',
  reading_goal TEXT NOT NULL DEFAULT '',
  custom_instructions TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  location_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_threads (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  scope TEXT,
  quotes_json TEXT NOT NULL DEFAULT '[]',
  context_meta_json TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('streaming', 'completed', 'stopped', 'error')),
  error_code TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS translation_cache (
  cache_key TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('word', 'sentence', 'analyze')),
  translated_text TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_book_updated ON chat_threads(book_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_time ON chat_messages(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_book_time ON bookmarks(book_id, created_at);
`;

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  // Mandatory pragmas per spec §7.5
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(MIGRATION_001_SQL);

  // Recover any leftover streaming rows from a previous crash
  db.prepare(`UPDATE chat_messages SET status = 'stopped' WHERE status = 'streaming'`).run();

  return db;
}
