import type { GeneratedBookProfileDraft } from '../../shared/ipc';

/**
 * Fault-tolerant JSON object extractor for OpenAI-compatible responses
 * that may wrap JSON in markdown fences or include brief surrounding commentary.
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Direct parse
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // continue
  }

  // 2. Markdown ```json ... ``` or ``` ... ``` block
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // continue
    }
  }

  // 3. Balanced brace extraction from first '{'
  const start = trimmed.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const slice = trimmed.slice(start, i + 1);
        try {
          const parsed = JSON.parse(slice);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // try fixing trailing commas before } or ]
          try {
            const fixed = slice.replace(/,\s*([}\]])/g, '$1');
            const parsed = JSON.parse(fixed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            return null;
          }
        }
      }
    }
  }

  return null;
}

export function parseGeneratedBookProfile(raw: string): GeneratedBookProfileDraft {
  const obj = extractJsonObject(raw);
  if (!obj) {
    throw new Error('模型返回内容未能解析为有效 JSON 书籍档案');
  }

  const toText = (val: unknown): string => {
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val)) {
      return val
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            return Object.entries(item as Record<string, unknown>)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(' — ');
          }
          return String(item);
        })
        .filter(Boolean)
        .join('\n');
    }
    if (val && typeof val === 'object') {
      return Object.entries(val as Record<string, unknown>)
        .map(([k, v]) => `${k}：${String(v)}`)
        .join('\n');
    }
    return '';
  };

  return {
    summary: toText(obj.summary),
    domainContext: toText(obj.domainContext),
    glossary: toText(obj.glossary)
  };
}
