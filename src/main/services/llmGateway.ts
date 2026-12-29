import { LLM_ERROR_MESSAGES } from '../../shared/constants';
import type { LlmErrorCode, ReasoningEffort, ThinkingMode } from '../../shared/ipc';
import type { TokenUsage } from '../../shared/types';
import type { LlmChatMessage } from './contextAssembler';

export interface LlmStreamRequest {
  requestId: string;
  baseUrl: string;
  apiKey?: string;
  allowInsecureHttp?: boolean;
  modelId: string;
  messages: LlmChatMessage[];
  temperature?: number;
  maxTokens?: number;
  thinkingMode?: ThinkingMode;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  onDelta: (text: string) => void;
  onUsage?: (usage: TokenUsage) => void;
}

export interface LlmError extends Error {
  code: LlmErrorCode;
  status?: number;
}

export function createLlmError(code: LlmErrorCode, detail?: string, status?: number): LlmError {
  const baseMsg = LLM_ERROR_MESSAGES[code] || '模型请求失败';
  const err = new Error(detail ? `${baseMsg} (${detail})` : baseMsg) as LlmError;
  err.name = 'LlmError';
  err.code = code;
  err.status = status;
  return err;
}

export function isLoopbackUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function validateEndpointUrl(baseUrl: string, allowInsecureHttp = false, hasApiKey = false): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    throw createLlmError('NETWORK_ERROR', '无效的 Base URL 格式');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createLlmError('NETWORK_ERROR', '仅支持 http:// 或 https:// 协议');
  }

  if (parsed.protocol === 'http:' && !isLoopbackUrl(parsed.toString()) && hasApiKey && !allowInsecureHttp) {
    throw createLlmError(
      'NETWORK_ERROR',
      '非本机地址使用明文 HTTP 发送 API Key 需要先在模型设置中明确确认风险'
    );
  }

  const normalized = parsed.toString().replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
}

export function mapHttpErrorToCode(status: number, bodyText: string): LlmErrorCode {
  const lower = bodyText.toLowerCase();

  if (status === 401 || status === 403) {
    return 'AUTH_ERROR';
  }
  if (status === 404 || lower.includes('model_not_found') || lower.includes('does not exist')) {
    return 'MODEL_NOT_FOUND';
  }
  if (status === 402 || lower.includes('insufficient_quota') || lower.includes('quota')) {
    return 'INSUFFICIENT_QUOTA';
  }
  if (status === 429 || lower.includes('rate_limit') || lower.includes('too many requests')) {
    return 'RATE_LIMIT';
  }
  if (
    status === 400 ||
    status === 413 ||
    lower.includes('context_length') ||
    lower.includes('maximum context') ||
    lower.includes('too many tokens') ||
    lower.includes('token limit')
  ) {
    if (
      lower.includes('context') ||
      lower.includes('token') ||
      lower.includes('too long') ||
      status === 413
    ) {
      return 'CONTEXT_TOO_LONG';
    }
  }
  if (status === 408 || status === 504) {
    return 'TIMEOUT';
  }
  return 'NETWORK_ERROR';
}

export function sanitizeErrorMessage(msg: string, apiKey?: string): string {
  let sanitized = msg.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]');
  sanitized = sanitized.replace(/sk-[A-Za-z0-9_\-]{8,}/g, 'sk-[REDACTED]');
  if (apiKey && apiKey.trim().length >= 6) {
    sanitized = sanitized.split(apiKey.trim()).join('[REDACTED]');
  }
  return sanitized;
}

function isDeepSeekEndpoint(endpointUrl: string): boolean {
  try {
    return new URL(endpointUrl).hostname.toLowerCase().includes('deepseek');
  } catch {
    return false;
  }
}

export function extractUsageObject(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  const promptTokens = Number(u.prompt_tokens ?? u.input_tokens);
  const completionTokens = Number(u.completion_tokens ?? u.output_tokens);
  if (!Number.isFinite(promptTokens) && !Number.isFinite(completionTokens)) {
    return null;
  }
  const pDetails = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const cDetails = (u.completion_tokens_details ?? {}) as Record<string, unknown>;
  const cachedRaw = u.prompt_cache_hit_tokens ?? pDetails.cached_tokens;
  const reasoningRaw = cDetails.reasoning_tokens ?? u.reasoning_tokens;
  const pNum = Number.isFinite(promptTokens) ? promptTokens : 0;
  const cNum = Number.isFinite(completionTokens) ? completionTokens : 0;
  const totalRaw = Number(u.total_tokens);

  return {
    promptTokens: pNum,
    cachedTokens: Number.isFinite(Number(cachedRaw)) && Number(cachedRaw) > 0 ? Number(cachedRaw) : undefined,
    completionTokens: cNum,
    reasoningTokens:
      Number.isFinite(Number(reasoningRaw)) && Number(reasoningRaw) > 0 ? Number(reasoningRaw) : undefined,
    totalTokens: Number.isFinite(totalRaw) ? totalRaw : pNum + cNum
  };
}

/**
 * Parses an OpenAI-compatible SSE byte/text buffer incrementally.
 */
export class SseParser {
  private buffer = '';

  push(chunk: string): { deltas: string[]; done: boolean; usage?: TokenUsage } {
    this.buffer += chunk;
    const deltas: string[] = [];
    let done = false;
    let usage: TokenUsage | undefined;

    const lines = this.buffer.split(/\r?\n/);
    // Keep the last potentially incomplete line in buffer
    this.buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;

      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        done = true;
        continue;
      }

      try {
        const parsed = JSON.parse(data);
        const choice = parsed?.choices?.[0];
        const deltaText = choice?.delta?.content;
        if (typeof deltaText === 'string' && deltaText.length > 0) {
          deltas.push(deltaText);
        }
        if (parsed?.usage) {
          const u = extractUsageObject(parsed.usage);
          if (u) usage = u;
        }
      } catch {
        // Ignore malformed non-JSON SSE keepalive frames
      }
    }

    return { deltas, done, usage };
  }

  flush(): { deltas: string[]; done: boolean; usage?: TokenUsage } {
    if (!this.buffer.trim()) return { deltas: [], done: false };
    const tail = this.buffer;
    this.buffer = '';
    return this.push(`${tail}\n`);
  }
}

export class LlmGateway {
  private activeControllers = new Map<string, AbortController>();
  private fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  cancel(requestId: string): boolean {
    const controller = this.activeControllers.get(requestId);
    if (controller) {
      controller.abort('USER_ABORT');
      this.activeControllers.delete(requestId);
      return true;
    }
    return false;
  }

  cancelAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort('APP_SHUTDOWN');
    }
    this.activeControllers.clear();
  }

  async streamChatCompletion(req: LlmStreamRequest): Promise<string> {
    const endpoint = validateEndpointUrl(req.baseUrl, req.allowInsecureHttp, Boolean(req.apiKey?.trim()));
    const controller = new AbortController();
    this.activeControllers.set(req.requestId, controller);

    const timeoutMs = req.timeoutMs ?? 60_000;
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const resetTimeout = (): void => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        controller.abort('TIMEOUT');
      }, timeoutMs);
    };

    resetTimeout();

    let accumulated = '';
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      };
      if (req.apiKey && req.apiKey.trim()) {
        headers.Authorization = `Bearer ${req.apiKey.trim()}`;
      }

      const body: Record<string, unknown> = {
        model: req.modelId,
        messages: req.messages,
        stream: true,
        stream_options: { include_usage: true }
      };
      if (typeof req.temperature === 'number') {
        body.temperature = req.temperature;
      }
      if (typeof req.maxTokens === 'number' && req.maxTokens > 0) {
        body.max_tokens = req.maxTokens;
      }
      // Explicit thinking switch & reasoning effort (compatible with Ollama Qwen3.5, DeepSeek V4.1, OpenAI, Gemini)
      if (req.thinkingMode === 'disabled') {
        body.reasoning_effort = 'none';
        if (isDeepSeekEndpoint(endpoint)) {
          body.thinking = { type: 'disabled' };
        }
      } else if (req.thinkingMode === 'enabled') {
        body.reasoning_effort = req.reasoningEffort || 'medium';
        if (isDeepSeekEndpoint(endpoint)) {
          body.thinking = { type: 'enabled' };
        }
      }

      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!response.ok) {
        const rawErrBody = await response.text().catch(() => '');
        const cleanBody = sanitizeErrorMessage(rawErrBody.slice(0, 300), req.apiKey);
        const code = mapHttpErrorToCode(response.status, rawErrBody);
        throw createLlmError(code, cleanBody || `HTTP ${response.status}`, response.status);
      }

      if (!response.body) {
        // Fallback for non-streaming response body if endpoint ignored stream: true
        const text = await response.text();
        try {
          const json = JSON.parse(text);
          const content = json?.choices?.[0]?.message?.content;
          if (typeof content === 'string') {
            req.onDelta(content);
            return content;
          }
        } catch {
          // fall through
        }
        throw createLlmError('STREAM_INTERRUPTED', '响应体为空');
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        // Some OpenAI-compatible relays return plain JSON even when stream=true
        const json = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: unknown;
          error?: { message?: string };
        };
        if (json.error?.message) {
          throw createLlmError('NETWORK_ERROR', sanitizeErrorMessage(json.error.message, req.apiKey));
        }
        const usageObj = extractUsageObject(json.usage);
        if (usageObj) req.onUsage?.(usageObj);
        const content = json?.choices?.[0]?.message?.content ?? '';
        if (content) {
          req.onDelta(content);
        }
        return content;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const parser = new SseParser();

      while (true) {
        const { value, done } = await reader.read();
        resetTimeout();
        if (done) break;
        const textChunk = decoder.decode(value, { stream: true });
        const { deltas, usage } = parser.push(textChunk);
        if (usage) req.onUsage?.(usage);
        for (const d of deltas) {
          accumulated += d;
          req.onDelta(d);
        }
      }

      const flushed = parser.flush();
      if (flushed.usage) req.onUsage?.(flushed.usage);
      for (const d of flushed.deltas) {
        accumulated += d;
        req.onDelta(d);
      }

      return accumulated;
    } catch (err) {
      if ((err as LlmError)?.name === 'LlmError') {
        throw err;
      }
      if (timedOut) {
        throw createLlmError('TIMEOUT');
      }
      if (controller.signal.aborted) {
        throw createLlmError('ABORTED');
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = sanitizeErrorMessage(rawMsg, req.apiKey);
      if (accumulated.length > 0) {
        throw createLlmError('STREAM_INTERRUPTED', safeMsg);
      }
      throw createLlmError('NETWORK_ERROR', safeMsg);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      this.activeControllers.delete(req.requestId);
    }
  }

  async testConnection(params: {
    baseUrl: string;
    apiKey?: string;
    allowInsecureHttp?: boolean;
    modelId: string;
    thinkingMode?: ThinkingMode;
    reasoningEffort?: ReasoningEffort;
  }): Promise<{ ok: boolean; latencyMs: number; message: string; code?: LlmErrorCode }> {
    const start = Date.now();
    const requestId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await this.streamChatCompletion({
        requestId,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        allowInsecureHttp: params.allowInsecureHttp,
        modelId: params.modelId,
        thinkingMode: params.thinkingMode,
        reasoningEffort: params.reasoningEffort,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 8,
        temperature: 0,
        timeoutMs: 15_000,
        onDelta: () => {}
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: '连接成功，流式响应正常'
      };
    } catch (err) {
      const llmErr = err as LlmError;
      return {
        ok: false,
        latencyMs: Date.now() - start,
        code: llmErr.code || 'NETWORK_ERROR',
        message: sanitizeErrorMessage(llmErr.message || '连接失败', params.apiKey)
      };
    }
  }
}
