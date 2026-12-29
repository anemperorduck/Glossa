# ADR-0001：PDF 扫描件/公式/图表采用「按需 Canvas 框选 + VLM」而非本地 OCR

- 日期：2026-12-27
- 状态：已采纳（Accepted）

## 背景
真实阅读场景中存在扫描版 PDF、复杂数学公式和学术论文图表，纯文本层（`PDF.js` `TextLayer`）无法覆盖。用户需要判断是引入本地 OCR 模型（如 ONNX / PaddleOCR / Tesseract），还是采用其他不损失阅读流畅性的方案。

## 决策
**不引入本地 OCR 引擎或整书 OCR 预处理**，改为实现 **「按需 PDF 区域框选截图（快捷键 `S`）+ 标准 OpenAI Vision 多模态接口」**：
1. 平时翻页和普通文本划选保持零额外计算；
2. 仅当用户主动框选区域时，直接从高 DPI PDF `<canvas>` 裁剪局部图片（限宽 ≤ 1280px，WebP/PNG）；
3. 通过标准 OpenAI `image_url` 内容块发往已勾选 `supportsVision` 的模型（既支持本地 Ollama 视觉小模型如 `qwen3.5:2b` / `qwen3-vl:2b`，也支持云端 Gemini / GPT-4o / Claude）；
4. 多轮历史对话中不重复携带旧截图的 base64 数据，仅保留简短占位标记，避免上下文与费用膨胀。

## 权衡与后果
- **收益**：安装包体积零膨胀、平时阅读零 CPU/GPU 额外开销，且一步同时解决扫描文字、复杂公式和图表理解三大问题（准确率高于“OCR 识别成残缺文本再送大模型”）。
- **限制**：无法对纯扫描版 PDF 做全书 `Ctrl + F` 关键词搜索；若未来确有强需求，优先考虑按需调用 Windows 原生 `Windows.Media.Ocr` API 或外部 `OCRmyPDF` 预处理。
