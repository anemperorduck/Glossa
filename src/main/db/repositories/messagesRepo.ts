import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  ChatContextMeta,
  ChatMessage,
  ChatMessageStatus,
  ContextScope,
  Quote
} from '../../../shared/types';

interface MessageRow {
  id: string;
  book_id: string;
  thread_id: string;
  role: string;
  content: string;
  scope: string | null;
  quotes_json: string;
  context_meta_json: string | null;
  status: string;
  error_code: string | null;
  created_at: number;
}

function rowToMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    bookId: row.book_id,
    threadId: row.thread_id,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    scope: (row.scope as ContextScope | null) ?? undefined,
    quotes: JSON.parse(row.quotes_json || '[]') as Quote[],
    contextMeta: row.context_meta_json
      ? (JSON.parse(row.context_meta_json) as ChatContextMeta)
      : undefined,
    status: row.status as ChatMessageStatus,
    errorCode: row.error_code ?? undefined,
    createdAt: row.created_at
  };
}

export class MessagesRepository {
  constructor(private readonly db: Database.Database) {}

  listByThread(threadId: string): ChatMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM chat_messages WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC`)
      .all(threadId) as MessageRow[];
    return rows.map(rowToMessage);
  }

  getById(id: string): ChatMessage | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_messages WHERE id = ?`)
      .get(id) as MessageRow | undefined;
    return row ? rowToMessage(row) : null;
  }

  insert(input: {
    id?: string;
    bookId: string;
    threadId: string;
    role: 'user' | 'assistant';
    content: string;
    scope?: ContextScope;
    quotes?: Quote[];
    contextMeta?: ChatContextMeta;
    status?: ChatMessageStatus;
    errorCode?: string;
    createdAt?: number;
  }): ChatMessage {
    const id = input.id || crypto.randomUUID();
    const createdAt = input.createdAt ?? Date.now();
    const status = input.status ?? 'completed';
    const quotes = input.quotes ?? [];

    this.db
      .prepare(
        `INSERT INTO chat_messages (
          id, book_id, thread_id, role, content, scope, quotes_json, context_meta_json, status, error_code, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.bookId,
        input.threadId,
        input.role,
        input.content,
        input.scope ?? null,
        JSON.stringify(quotes),
        input.contextMeta ? JSON.stringify(input.contextMeta) : null,
        status,
        input.errorCode ?? null,
        createdAt
      );

    return {
      id,
      bookId: input.bookId,
      threadId: input.threadId,
      role: input.role,
      content: input.content,
      scope: input.scope,
      quotes,
      contextMeta: input.contextMeta,
      status,
      errorCode: input.errorCode,
      createdAt
    };
  }

  updateContentAndStatus(
    id: string,
    patch: {
      content?: string;
      status?: ChatMessageStatus;
      errorCode?: string | null;
      contextMeta?: ChatContextMeta;
    }
  ): void {
    const current = this.getById(id);
    if (!current) return;

    const nextContent = patch.content !== undefined ? patch.content : current.content;
    const nextStatus = patch.status !== undefined ? patch.status : current.status;
    const nextErrorCode =
      patch.errorCode === null
        ? null
        : patch.errorCode !== undefined
          ? patch.errorCode
          : current.errorCode ?? null;
    const nextMetaJson =
      patch.contextMeta !== undefined
        ? JSON.stringify(patch.contextMeta)
        : current.contextMeta
          ? JSON.stringify(current.contextMeta)
          : null;

    this.db
      .prepare(
        `UPDATE chat_messages SET content = ?, status = ?, error_code = ?, context_meta_json = ? WHERE id = ?`
      )
      .run(nextContent, nextStatus, nextErrorCode, nextMetaJson, id);
  }
}
