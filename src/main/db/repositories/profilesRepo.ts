import type Database from 'better-sqlite3';
import type { BookProfile } from '../../../shared/types';

interface ProfileRow {
  book_id: string;
  summary: string;
  domain_context: string;
  glossary: string;
  reading_goal: string;
  custom_instructions: string;
  updated_at: number;
}

export class ProfilesRepository {
  constructor(private readonly db: Database.Database) {}

  get(bookId: string): BookProfile {
    const row = this.db
      .prepare(`SELECT * FROM book_profiles WHERE book_id = ?`)
      .get(bookId) as ProfileRow | undefined;

    if (!row) {
      return {
        bookId,
        summary: '',
        domainContext: '',
        glossary: '',
        readingGoal: '',
        customInstructions: '',
        updatedAt: 0
      };
    }

    return {
      bookId: row.book_id,
      summary: row.summary,
      domainContext: row.domain_context,
      glossary: row.glossary,
      readingGoal: row.reading_goal,
      customInstructions: row.custom_instructions,
      updatedAt: row.updated_at
    };
  }

  upsert(profile: Omit<BookProfile, 'updatedAt'>): BookProfile {
    const updatedAt = Date.now();
    this.db
      .prepare(
        `INSERT INTO book_profiles (book_id, summary, domain_context, glossary, reading_goal, custom_instructions, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET
           summary = excluded.summary,
           domain_context = excluded.domain_context,
           glossary = excluded.glossary,
           reading_goal = excluded.reading_goal,
           custom_instructions = excluded.custom_instructions,
           updated_at = excluded.updated_at`
      )
      .run(
        profile.bookId,
        profile.summary,
        profile.domainContext,
        profile.glossary,
        profile.readingGoal,
        profile.customInstructions,
        updatedAt
      );

    return { ...profile, updatedAt };
  }

  appendGlossary(bookId: string, entry: string): BookProfile {
    const cleaned = entry.trim();
    const current = this.get(bookId);
    if (!cleaned) return current;

    const existingLines = current.glossary
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (!existingLines.includes(cleaned)) {
      existingLines.push(cleaned);
    }

    return this.upsert({
      bookId,
      summary: current.summary,
      domainContext: current.domainContext,
      glossary: existingLines.join('\n'),
      readingGoal: current.readingGoal,
      customInstructions: current.customInstructions
    });
  }
}
