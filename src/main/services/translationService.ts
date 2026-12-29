import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MESSAGE_TOKEN_OVERHEAD,
  PROMPT_VERSIONS,
  TOKEN_SAFETY_MARGIN,
  estimateTokens
} from '../../shared/constants';
import type {
  AnalyzeSentenceRequest,
  LlmErrorCode,
  StreamEvent,
  TranslateRequest
} from '../../shared/ipc';
import {
  buildTranslationCacheKey,
  type TranslationsRepository
} from '../db/repositories/translationsRepo';
import type { LlmError, LlmGateway } from './llmGateway';
import {
  renderAnalyzeSentenceSystemPrompt,
  renderTranslateImageSystemPrompt,
  renderTranslateSentenceSystemPrompt,
  renderTranslateUserPayload,
  renderTranslateWordSystemPrompt
} from './promptTemplates';
import type { SettingsService } from './settingsService';

/**
 * Splits long text into natural paragraph chunks fitting within a per-chunk token budget.
 * Never silently truncates: returns null if any single paragraph exceeds the budget.
 */
export function splitParagraphsForBudget(
  text: string,
  maxChunkTokens: number
): string[] | null {
  const trimmed = text.trim();
  if (!trimmed) return [''];
  if (estimateTokens(trimmed) <= maxChunkTokens) {
    return [trimmed];
  }

  const paragraphs = trimmed.split(/\r?\n\s*\r?\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let currentParts: string[] = [];
  let currentTokens = 0;

  for (const para of paragraphs) {
    const paraTokens = estimateTokens(para);
    if (paraTokens > maxChunkTokens) {
      // Single paragraph exceeds budget -> cannot silently truncate
      return null;
    }

    if (currentParts.length > 0 && currentTokens + paraTokens + 4 > maxChunkTokens) {
      chunks.push(currentParts.join('\n\n'));
      currentParts = [para];
      currentTokens = paraTokens;
    } else {
      currentParts.push(para);
      currentTokens += paraTokens + (currentParts.length > 1 ? 4 : 0);
    }
  }

  if (currentParts.length > 0) {
    chunks.push(currentParts.join('\n\n'));
  }
  return chunks;
}

export class TranslationService {
  constructor(
    private readonly translationsRepo: TranslationsRepository,
    private readonly settingsService: SettingsService,
    private readonly llmGateway: LlmGateway
  ) {}

  async translate(
    req: TranslateRequest,
    emit: (event: StreamEvent) => void
  ): Promise<{ cached: boolean; translatedText?: string }> {
    const resolved = this.settingsService.resolveModelForRole('translate');
    if (!resolved) {
      throw new Error('MODEL_UNBOUND:translate');
    }

    const { config, apiKey } = resolved;

    // --- Multimodal Vision branch for PDF on-demand region snips ---
    if (req.imageDataUrl) {
      if (!config.supportsVision) {
        throw new Error('MODEL_NO_VISION:translate');
      }

      const promptVersion = PROMPT_VERSIONS.TRANSLATE_IMAGE;
      const cacheKey = buildTranslationCacheKey({
        mode: 'sentence',
        selectedText: req.imageDataUrl,
        surroundingBefore: '',
        surroundingAfter: '',
        targetLang: req.targetLang,
        providerId: config.id,
        modelId: config.modelId,
        promptVersion
      });

      if (!req.bypassCache) {
        const cached = this.translationsRepo.get(cacheKey);
        if (cached !== null) {
          return { cached: true, translatedText: cached };
        }
      }

      const systemPrompt = renderTranslateImageSystemPrompt(req.targetLang);
      const maxOutputTokens = config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
      const imageUrl = req.imageDataUrl;

      void (async () => {
        try {
          const finalText = await this.llmGateway.streamChatCompletion({
            requestId: req.requestId,
            baseUrl: config.baseUrl,
            apiKey,
            allowInsecureHttp: config.allowInsecureHttp,
            modelId: config.modelId,
            thinkingMode: config.thinkingMode,
            reasoningEffort: config.reasoningEffort,
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  { type: 'text', text: `请识别并翻译/解释这张 PDF 截图中的内容（目标语言：${req.targetLang}）。` },
                  { type: 'image_url', image_url: { url: imageUrl } }
                ]
              }
            ],
            temperature: 0.2,
            maxTokens: maxOutputTokens,
            onDelta: (delta) => {
              emit({ requestId: req.requestId, type: 'delta', text: delta });
            }
          });

          const cleaned = finalText.trim();
          if (cleaned) {
            this.translationsRepo.set({
              cacheKey,
              mode: 'sentence',
              translatedText: cleaned,
              targetLang: req.targetLang,
              modelId: config.modelId,
              promptVersion
            });
          }
          emit({ requestId: req.requestId, type: 'done', finalText: cleaned });
        } catch (err) {
          const llmErr = err as LlmError;
          emit({
            requestId: req.requestId,
            type: 'error',
            code: (llmErr.code as LlmErrorCode) || 'NETWORK_ERROR',
            message: llmErr.message || '识图翻译失败'
          });
        }
      })();

      return { cached: false };
    }

    const promptVersion =
      req.mode === 'word'
        ? PROMPT_VERSIONS.TRANSLATE_WORD
        : PROMPT_VERSIONS.TRANSLATE_SENTENCE;

    const cacheKey = buildTranslationCacheKey({
      mode: req.mode,
      selectedText: req.selectedText,
      surroundingBefore: req.surroundingBefore,
      surroundingAfter: req.surroundingAfter,
      targetLang: req.targetLang,
      providerId: config.id,
      modelId: config.modelId,
      promptVersion
    });

    if (!req.bypassCache) {
      const cached = this.translationsRepo.get(cacheKey);
      if (cached !== null) {
        return { cached: true, translatedText: cached };
      }
    }

    const systemPrompt =
      req.mode === 'word'
        ? renderTranslateWordSystemPrompt(req.targetLang)
        : renderTranslateSentenceSystemPrompt(req.targetLang);

    const contextWindow = config.contextWindow || DEFAULT_CONTEXT_WINDOW;
    const maxOutputTokens = config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
    const availableInputTokens = Math.floor(
      Math.max(512, contextWindow - maxOutputTokens) * (1 - TOKEN_SAFETY_MARGIN)
    );

    const fixedTokens =
      estimateTokens(systemPrompt, MESSAGE_TOKEN_OVERHEAD) +
      estimateTokens(req.surroundingBefore, 8) +
      estimateTokens(req.surroundingAfter, 8) +
      64;

    const perChunkBudget = Math.max(128, Math.min(availableInputTokens - fixedTokens, Math.floor(maxOutputTokens * 0.6)));
    const chunks = splitParagraphsForBudget(req.selectedText, perChunkBudget);

    if (!chunks) {
      emit({
        requestId: req.requestId,
        type: 'error',
        code: 'CONTEXT_TOO_LONG',
        message: '单段选区超过翻译模型单次输入上限，请缩小选区后重试（绝不静默截断）。'
      });
      return { cached: false };
    }

    // Start async streaming in background and return immediately so IPC call doesn't block
    void (async () => {
      try {
        const translatedParts: string[] = [];

        for (let i = 0; i < chunks.length; i++) {
          if (i > 0) {
            emit({ requestId: req.requestId, type: 'delta', text: '\n\n' });
          }

          const beforeCtx = i === 0 ? req.surroundingBefore : chunks[i - 1].slice(-400);
          const afterCtx = i === chunks.length - 1 ? req.surroundingAfter : chunks[i + 1].slice(0, 400);
          const userPayload = renderTranslateUserPayload(chunks[i], beforeCtx, afterCtx);

          const partText = await this.llmGateway.streamChatCompletion({
            requestId: req.requestId,
            baseUrl: config.baseUrl,
            apiKey,
            allowInsecureHttp: config.allowInsecureHttp,
            modelId: config.modelId,
            thinkingMode: config.thinkingMode,
            reasoningEffort: config.reasoningEffort,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPayload }
            ],
            temperature: 0.2,
            maxTokens: maxOutputTokens,
            onDelta: (delta) => {
              emit({ requestId: req.requestId, type: 'delta', text: delta });
            }
          });
          translatedParts.push(partText.trim());
        }

        const finalText = translatedParts.join('\n\n').trim();
        if (finalText) {
          this.translationsRepo.set({
            cacheKey,
            mode: req.mode,
            translatedText: finalText,
            targetLang: req.targetLang,
            modelId: config.modelId,
            promptVersion
          });
        }
        emit({ requestId: req.requestId, type: 'done', finalText });
      } catch (err) {
        const llmErr = err as LlmError;
        emit({
          requestId: req.requestId,
          type: 'error',
          code: (llmErr.code as LlmErrorCode) || 'NETWORK_ERROR',
          message: llmErr.message || '翻译失败'
        });
      }
    })();

    return { cached: false };
  }

  /**
   * "精析此句 / 语法拆解" — explicitly routed to the Chat model role (spec §4.4)
   * and cached in translation_cache with mode = 'analyze'.
   */
  async analyzeSentence(
    req: AnalyzeSentenceRequest,
    emit: (event: StreamEvent) => void
  ): Promise<{ cached: boolean; analysisText?: string }> {
    const resolved = this.settingsService.resolveModelForRole('chat');
    if (!resolved) {
      throw new Error('MODEL_UNBOUND:chat');
    }

    const { config, apiKey } = resolved;
    const promptVersion = PROMPT_VERSIONS.ANALYZE_SENTENCE;

    const cacheKey = buildTranslationCacheKey({
      mode: 'analyze',
      selectedText: req.selectedText,
      surroundingBefore: req.surroundingBefore,
      surroundingAfter: req.surroundingAfter,
      targetLang: req.targetLang,
      providerId: config.id,
      modelId: config.modelId,
      promptVersion
    });

    if (!req.bypassCache) {
      const cached = this.translationsRepo.get(cacheKey);
      if (cached !== null) {
        return { cached: true, analysisText: cached };
      }
    }

    const systemPrompt = renderAnalyzeSentenceSystemPrompt();
    const userPayload = renderTranslateUserPayload(
      req.selectedText,
      req.surroundingBefore,
      req.surroundingAfter
    );

    const contextWindow = config.contextWindow || DEFAULT_CONTEXT_WINDOW;
    const maxOutputTokens = config.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
    const availableInputTokens = Math.floor(
      Math.max(512, contextWindow - maxOutputTokens) * (1 - TOKEN_SAFETY_MARGIN)
    );
    const needed =
      estimateTokens(systemPrompt, MESSAGE_TOKEN_OVERHEAD) +
      estimateTokens(userPayload, MESSAGE_TOKEN_OVERHEAD);

    if (needed > availableInputTokens) {
      emit({
        requestId: req.requestId,
        type: 'error',
        code: 'CONTEXT_TOO_LONG',
        message: '选区过长，超出对话模型输入预算，请选取单句或较短段落进行语法精析。'
      });
      return { cached: false };
    }

    void (async () => {
      try {
        const finalText = await this.llmGateway.streamChatCompletion({
          requestId: req.requestId,
          baseUrl: config.baseUrl,
          apiKey,
          allowInsecureHttp: config.allowInsecureHttp,
          modelId: config.modelId,
          thinkingMode: config.thinkingMode,
          reasoningEffort: config.reasoningEffort,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPayload }
          ],
          temperature: 0.3,
          maxTokens: maxOutputTokens,
          onDelta: (delta) => {
            emit({ requestId: req.requestId, type: 'delta', text: delta });
          }
        });

        const cleaned = finalText.trim();
        if (cleaned) {
          this.translationsRepo.set({
            cacheKey,
            mode: 'analyze',
            translatedText: cleaned,
            targetLang: req.targetLang,
            modelId: config.modelId,
            promptVersion
          });
        }
        emit({ requestId: req.requestId, type: 'done', finalText: cleaned });
      } catch (err) {
        const llmErr = err as LlmError;
        emit({
          requestId: req.requestId,
          type: 'error',
          code: (llmErr.code as LlmErrorCode) || 'NETWORK_ERROR',
          message: llmErr.message || '句子精析失败'
        });
      }
    })();

    return { cached: false };
  }
}
