# AGENTS.md — Glossa 项目 Agent 协作指南

> 本文件是后续 Agent 接手 Glossa 项目的**唯一总入口**。v0.3 冻结基线之后的全部功能演进与边界变更见 [docs/SPEC_CHANGELOG.md](./docs/SPEC_CHANGELOG.md)，重大技术取舍见 [docs/adr/](./docs/adr/)（本地原始基线如存在则位于 `spec/AI增强阅读器产品与技术规范_v0.3.md`）。

## 1. 项目定位与当前架构

Glossa 是一款 Windows 优先、本地优先、零打扰的 AI 增强电子书阅读器（Electron + `electron-vite` + React + TypeScript + Tailwind CSS v4 + `better-sqlite3`）。

- **主进程（`src/main/`）**：
  - `index.ts`：应用启动、无原生菜单栏、视觉缩放锁定（`setVisualZoomLevelLimits(1, 1)`）。
  - `protocol.ts`：特权协议 `app-book://`（`book/<sha256>` Range 206 流式读取、`cover/<sha256>` 封面读取、`asset/pdfjs/...` 离线 Worker/CMap/标准字体）。
  - `security.ts`：打包态严格 CSP（禁止 `script-src 'unsafe-inline'`）、Session 拦截全部渲染进程外网 HTTP/HTTPS 请求、`will-navigate` / `setWindowOpenHandler` 拦截。
  - `db/`：`better-sqlite3`（每次打开强制 `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`，启动自动将崩溃残留 `streaming` 消息修复为 `stopped`）。
  - `services/`：`libraryService`（只读复制、SHA-256 去重、`chardet`+`iconv-lite` TXT 解码、原子书库迁移与回滚）、`secretService`（`safeStorage` 加密，不可用时仅驻内存不落明文）、`contextAssembler`（单一 `system` 两级 Prefix Cache、15,000 字单章熔断、严格 `user/assistant` 交替、多模态 `image_url` 拼装）、`llmGateway`（OpenAI 兼容 SSE 流式、`reasoning_effort` 思考开关/强度控制、真实 `usage` 统计解析、密钥脱敏）、`chatService`、`translationService`。
- **预加载脚本（`src/preload/index.ts`）**：通过 `contextBridge` 暴露最小白名单 `window.glossa`（绝不向渲染进程暴露明文 API Key）。
- **渲染进程（`src/renderer/`）**：
  - `adapters/`：`ReaderAdapter` 统一契约实现——`foliateAdapter`（EPUB/MOBI/AZW3，默认竖向滚动 `flow="scrolled"` + 翻页切换、DOM 级 XHTML 净化、DRM 拒绝）、`pdfAdapter`（`pdfjs-dist/legacy` 离线渲染、v5 `.textLayer` 精确对齐 + `.endOfContent` 防跳选 + 坐标行高清洗 + `Ctrl+滚轮` 缩放）、`pdfSnipCropper`（高 DPI Canvas 局部裁剪）、`txtAdapter`。
  - `components/`：三栏可拖拽伸缩界面（左栏书架/目录/书签/搜索/BookProfile、中栏阅读区 + `PdfSnipOverlay` + `TranslateOverlay`、右栏多话题 `AiPanel`）及 `SettingsModal`。

## 2. 不可违背的工程与产品红线

1. **普通左键划选绝不自动弹出任何悬浮工具条或小胶囊**；仅在主动按物理键 `Q`/`T`（兼容中文 IME）、右键菜单，或 PDF 主动进入「框选识图 (`S`)」模式时响应。
2. **绝不静默截断 `Quote.selectedText`**，预算超限时阻断发送并提示；**严禁多条 `system` 消息或连续 `user` 消息**；`currentChapterTitle` 与 `readingProgress` 严禁写入 `system` 静态前缀段。
3. **主进程绝不引入 `foliate-js` 或 `pdfjs-dist`**；渲染进程绝不直接使用 `file://` 加载封面或发起外网请求；API Key 绝不进入渲染进程或明文日志。
4. **维持 v1 轻架构边界**：不引入全书向量嵌入、ONNX、本地 OCR 权重包、DOCX/Markdown 书籍引擎、批注高亮系统、遥测或自动更新（详见 `v0.3` §1.3 与 `docs/SPEC_CHANGELOG.md`）。
5. **交互优先级**：阅读区内 `Ctrl + 鼠标滚轮` 缩放优先级最高（捕获阶段拦截，禁止触发浏览器整页缩放或翻页）。

## 3. 常用开发与验证命令

```bash
npm run dev          # 本地开发模式
npm run typecheck    # 主进程 + 渲染进程双 tsconfig 类型检查
npm test             # Vitest 单元测试与主进程集成测试
npm run build        # 生产构建（自动复制离线 pdfjs 资源）
npm run test:e2e     # 实机 Electron 端到端门禁测试（Mock OpenAI + 样例书）
npm run licenses     # 第三方运行时依赖许可证审计（0 GPL/AGPL）并生成 THIRD-PARTY-NOTICES.md
npm run package:win  # 打包 Windows NSIS 安装包与便携 ZIP（输出至 release/）
```

## 4. 变更维护规范

- 每次架构、协议、交互或边界变更，**必须**同步追加一行记录至 [docs/SPEC_CHANGELOG.md](./docs/SPEC_CHANGELOG.md)。
- 遇到重大技术取舍（如拒绝某类依赖、变更核心协议），在 [docs/adr/](./docs/adr/) 新增一篇简短 ADR。
- 保持本文件精简，不堆砌历史日志。
