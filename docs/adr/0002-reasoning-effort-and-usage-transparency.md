# ADR-0002：模型端点增加思考开关/强度控制与真实 Token 用量透出

- 日期：2026-12-29
- 状态：已采纳（Accepted）

## 背景
新一代推理/混合模型（如 DeepSeek V4.1 Flash、Ollama 上的 Qwen 3.5 系列）通过 OpenAI 兼容接口调用时**默认开启深度思考模式（如 `reasoning_effort = "high"`）**。若客户端未显式关闭或限制思考强度，即便是简单划词翻译也会在后台产生数千至数万个不可见的 `reasoning_content` 输出 Token，导致延迟大幅增加且按最贵的输出 Token 单价计费（5 次简短调用即可产生约 ¥1 的非预期开销）。

## 决策
1. 在 `ModelEndpointConfig` 中新增两项显式控制：
   - `thinkingMode`: `'default' | 'enabled' | 'disabled'`（思考开关）
   - `reasoningEffort`: `'low' | 'medium' | 'high'`（开启思考时的强度）
2. 在 `llmGateway` 请求组装层：
   - 使用行业通用的 OpenAI 标准字段 `reasoning_effort`（`'none' | 'low' | 'medium' | 'high'`，实测同时兼容 Ollama `/v1/chat/completions` 的 Qwen 3.5、DeepSeek V4.1 Flash 及 OpenAI/Gemini 兼容端点）；
   - 当端点为 DeepSeek 域名时，同步附带 `thinking: { type: 'enabled' | 'disabled' }`；
   - 设为 `'default'` 时不发送额外字段，保持对所有老旧兼容接口 100% 兼容。
3. 在 `SseParser` 与 `ChatMessage` 链路中请求并解析 `usage`（`prompt_tokens`、`cached_tokens`、`completion_tokens`、`reasoning_tokens`），在每条 AI 回复底部透明展示真实消耗。

## 权衡与后果
- **收益**：用户可将本地 `qwen3.5:2b` 或云端翻译模型设为「关闭思考」实现毫秒级低成本翻译，将深度哲学伴读模型设为「开启思考 · 低/中/高」按需投入认知算力，且每一轮费用开销完全透明。
- **注意**：部分极简第三方中转站若不返回流式 `usage`，前端优雅隐藏用量标签，不影响正常对话。
