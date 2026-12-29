import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LlmGateway,
  SseParser,
  mapHttpErrorToCode,
  sanitizeErrorMessage,
  validateEndpointUrl,
  type LlmError
} from '../../src/main/services/llmGateway';

describe('LlmGateway unit & mock HTTP SSE tests', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = body ? JSON.parse(body) : {};
        const model = parsed.model as string;

        if (model === 'error-401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid API key sk-secret-123456' } }));
          return;
        }
        if (model === 'error-429') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'rate_limit exceeded' } }));
          return;
        }
        if (model === 'error-ctx') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'maximum context length exceeded' } }));
          return;
        }
        if (model === 'slow-abort') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '第一段' } }] })}\n\n`);
          const timer = setTimeout(() => {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '第二段' } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }, 5000);
          req.on('close', () => clearTimeout(timer));
          return;
        }

        // Default: normal multi-chunk SSE stream
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': keepalive\n\n');
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Glossa!' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}/v1`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('parses chunked SSE frames incrementally including split lines', () => {
    const parser = new SseParser();
    const r1 = parser.push('data: {"choices":[{"delta":{"con');
    expect(r1.deltas).toEqual([]);
    const r2 = parser.push('tent":"你好"}}]}\n\ndata: [DONE]\n\n');
    expect(r2.deltas).toEqual(['你好']);
    expect(r2.done).toBe(true);
  });

  it('maps HTTP statuses and payloads to spec LlmErrorCode values', () => {
    expect(mapHttpErrorToCode(401, '')).toBe('AUTH_ERROR');
    expect(mapHttpErrorToCode(404, 'model_not_found')).toBe('MODEL_NOT_FOUND');
    expect(mapHttpErrorToCode(402, 'insufficient_quota')).toBe('INSUFFICIENT_QUOTA');
    expect(mapHttpErrorToCode(429, 'rate_limit')).toBe('RATE_LIMIT');
    expect(mapHttpErrorToCode(400, 'maximum context_length exceeded')).toBe('CONTEXT_TOO_LONG');
    expect(mapHttpErrorToCode(504, '')).toBe('TIMEOUT');
  });

  it('enforces HTTPS unless loopback or explicitly acknowledged', () => {
    expect(validateEndpointUrl('https://api.openai.com/v1', false, true)).toBe(
      'https://api.openai.com/v1/chat/completions'
    );
    expect(validateEndpointUrl('http://127.0.0.1:11434/v1', false, true)).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    );
    expect(() => validateEndpointUrl('http://remote.example.com/v1', false, true)).toThrow();
    expect(validateEndpointUrl('http://remote.example.com/v1', true, true)).toBe(
      'http://remote.example.com/v1/chat/completions'
    );
  });

  it('redacts secrets and Bearer tokens from error messages', () => {
    const raw = 'Authorization failed: Bearer my-super-secret-token and sk-abcdef12345678';
    const clean = sanitizeErrorMessage(raw, 'my-super-secret-token');
    expect(clean).not.toContain('my-super-secret-token');
    expect(clean).not.toContain('sk-abcdef12345678');
    expect(clean).toContain('[REDACTED]');
  });

  it('streams deltas from mock OpenAI server and supports cancellation', async () => {
    const gw = new LlmGateway();
    const received: string[] = [];
    const full = await gw.streamChatCompletion({
      requestId: 'req-ok',
      baseUrl,
      modelId: 'mock-chat',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (d) => received.push(d)
    });
    expect(full).toBe('Hello Glossa!');
    expect(received).toEqual(['Hello ', 'Glossa!']);

    // Cancel mid-stream
    const partial: string[] = [];
    let caughtCode = '';
    try {
      await gw.streamChatCompletion({
        requestId: 'req-abort',
        baseUrl,
        modelId: 'slow-abort',
        messages: [{ role: 'user', content: 'hi' }],
        onDelta: (d) => {
          partial.push(d);
          gw.cancel('req-abort');
        }
      });
    } catch (err) {
      caughtCode = (err as LlmError).code;
    }
    expect(partial).toEqual(['第一段']);
    expect(caughtCode).toBe('ABORTED');
  });

  it('redacts API keys on 401 errors and maps 429 & context errors cleanly', async () => {
    const gw = new LlmGateway();
    const test401 = await gw.testConnection({
      baseUrl,
      apiKey: 'sk-secret-123456',
      modelId: 'error-401'
    });
    expect(test401.ok).toBe(false);
    expect(test401.code).toBe('AUTH_ERROR');
    expect(test401.message).not.toContain('sk-secret-123456');

    const test429 = await gw.testConnection({ baseUrl, modelId: 'error-429' });
    expect(test429.code).toBe('RATE_LIMIT');

    const testCtx = await gw.testConnection({ baseUrl, modelId: 'error-ctx' });
    expect(testCtx.code).toBe('CONTEXT_TOO_LONG');
  });

  it('sends reasoning_effort for thinkingMode enabled/disabled and parses SSE usage stats', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body || '{}')));
      const stream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          controller.enqueue(
            enc.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n` +
                `data: ${JSON.stringify({
                  choices: [],
                  usage: {
                    prompt_tokens: 1200,
                    prompt_cache_hit_tokens: 900,
                    completion_tokens: 350,
                    completion_tokens_details: { reasoning_tokens: 100 },
                    total_tokens: 1550
                  }
                })}\n\n` +
                `data: [DONE]\n\n`
            )
          );
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    };

    const gw = new LlmGateway(mockFetch);
    let capturedUsage: unknown = null;

    // 1. Disabled thinking on Ollama loopback -> reasoning_effort: "none" (no deepseek-specific field)
    await gw.streamChatCompletion({
      requestId: 'r-ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      modelId: 'qwen3.5:2b',
      thinkingMode: 'disabled',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {},
      onUsage: (u) => {
        capturedUsage = u;
      }
    });
    expect(capturedBodies[0].reasoning_effort).toBe('none');
    expect(capturedBodies[0].thinking).toBeUndefined();
    expect(capturedUsage).toEqual({
      promptTokens: 1200,
      cachedTokens: 900,
      completionTokens: 350,
      reasoningTokens: 100,
      totalTokens: 1550
    });

    // 2. Enabled thinking with effort=low on DeepSeek -> sends both reasoning_effort and thinking
    await gw.streamChatCompletion({
      requestId: 'r-ds',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test',
      modelId: 'deepseek-flash',
      thinkingMode: 'enabled',
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: () => {}
    });
    expect(capturedBodies[1].reasoning_effort).toBe('low');
    expect(capturedBodies[1].thinking).toEqual({ type: 'enabled' });
  });
});
