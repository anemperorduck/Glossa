# Glossa

本地优先、零打扰的 AI 增强电子书阅读器（Electron + React + TypeScript + Tailwind CSS + SQLite）。

## 核心特性

- **主流格式聚焦**：支持 EPUB 2/3、无 DRM 的 MOBI / KF8 / AZW3（`foliate-js`）、纯文本 PDF（`PDF.js`，含坐标行高选区清洗、页眉页脚过滤、离线 CMap/标准字体与高 DPI 虚拟滚动）以及自动编码检测的 TXT（`chardet` + `iconv-lite`）。
- **零打扰选文交互**：普通左键划选绝不弹出悬浮小胶囊；划选后按物理键 `Q` 引用到 AI（不抢焦点）、按 `T` 打开应用内翻译学习浮层，并支持右键菜单后备（兼容 Windows 中文输入法）。
- **英语学习翻译浮层**：自动分流「词/短语（音标 + 词性 + 语境义 + 搭配）」与「整句翻译」，句/段译文支持按需点击「精析此句 / 语法拆解」（路由至更强的对话模型并纳入统一 SQLite 缓存）。
- **动态书籍伴读档案与缓存友好上下文**：支持每本书独立的 `BookProfile`（可手填或事前确认后 AI 一键生成）、多话题会话（`chat_threads`）、单一 `system` 两级 Prefix Caching 槽位与 15,000 字单章上限自动熔断。
- **安全与本地优先**：原文件只读复制、SHA-256 去重；API Key 仅在主进程通过 Electron `safeStorage` 加密存储；渲染进程全断外网、严格 CSP、XHTML 节点级净化与 Markdown 输出净化；零遥测。

## 开发与验证命令

```bash
# 安装依赖
npm install

# 本地开发
npm run dev

# 类型检查
npm run typecheck

# 单元测试与主进程集成测试
npm test

# 生产构建
npm run build

# Electron 端到端验证（含 Mock OpenAI、恶意 EPUB、DRM MOBI、PDF 与扫描版 PDF）
npm run test:e2e

# 第三方许可证审计与生成 THIRD-PARTY-NOTICES.md
npm run licenses

# 打包 Windows 安装包与便携压缩包
npm run package:win
```

## 许可证

[MIT](./LICENSE)
