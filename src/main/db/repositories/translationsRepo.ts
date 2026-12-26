import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { normalizeContextForCache } from '../../../shared/constants';
import type { TranslationCacheMode } from '../../../shared/types';

interface CacheRow {
  cache_key: string;
  mode: string;
  translated_text: string;
  target_lang: string;
  model_id: string;
  prompt_version: string;
  created_at: number;
}

export interface TranslationCacheKeyParams {
  mode: TranslationCacheMode;
  selectedText: string;
  surroundingBefore: string;
  surroundingAfter: string;
  targetLang: string;
  providerId: string;
  modelId: string;
  promptVersion: string;
}

/**
 * Deterministic SHA-256 cache key per spec §4.4:
 * SHA-256(mode, selectedText, normalizedContext, targetLang, providerId, modelId, promptVersion)
 */
export function buildTranslationCacheKey(params: TranslationCacheKeyParams): string {
  const normalizedContext = normalizeContextForCache(
    `${params.surroundingBefore}\n${params.surroundingAfter}`
  );
  const payload = JSON.stringify([
    params.mode,
    params.selectedText.trim(),
    normalizedContext,
    params.targetLang.trim(),
    params.providerId,
    params.modelId,
    params.promptVersion
  ]);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export class TranslationsRepository {
  constructor(private readonly db: Database.Database) {}

  get(cacheKey: string): string | null {
    const row = this.db
      .prepare(`SELECT * FROM translation_cache WHERE cache_key = ?`)
      .get(cacheKey) as CacheRow | undefined;
    return row ? row.translated_text : null;
  }

  set(params: {
    cacheKey: string;
    mode: TranslationCacheMode;
    translatedText: string;
    targetLang: string;
    modelId: string;
    promptVersion: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO translation_cache (cache_key, mode, translated_text, target_lang, model_id, prompt_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           translated_text = excluded.translated_text,
           target_lang = excluded.target_lang,
           model_id = excluded.model_id,
           prompt_version = excluded.prompt_version,
           created_at = excluded.created_at`
      )
      .run(
        params.cacheKey,
        params.mode,
        params.translatedText,
        params.targetLang,
        params.modelId,
        params.promptVersion,
        Date.now()
      );
  }
}
