# Glossa

本地优先、零打扰的 AI 增强电子书阅读器（Electron + React + TypeScript + Tailwind CSS + SQLite）。

## 安装与下载（Windows）

- **直接下载安装包（推荐）**：前往 [GitHub Releases](https://github.com/anemperorduck/Glossa/releases/latest) 下载：
  - **安装版**：`Glossa-x.x.x-win-x64-setup.exe`（安装后自动在桌面与开始菜单创建快捷方式）
  - **免安装便携版**：`Glossa-x.x.x-win-x64-portable.zip`（解压后双击 `Glossa.exe` 即可运行）
- **发布新版本到 Releases**：推送形如 `v1.0.0` 的标签即可触发 GitHub Actions 自动构建并发布安装包、便携压缩包与 `SHA256SUMS.txt`：
  ```bash
  git tag v1.0.0
  git push origin v1.0.0
  ```

---

## 核心特性

- **主流格式聚焦**：
  - **EPUB 2/3、无 DRM 的 MOBI / KF8 / AZW3**（`foliate-js`）：支持默认**竖向滚轮连续滚动**与**横向分页**一键切换、字号/行距调节、`浅色 / 纸张 / 夜间` 主题、原生全书搜索。
  - **PDF**（`PDF.js`）：高 DPI 虚拟滚动、精确像素级对齐的透明文本层、基于坐标行高的假换行与英文断词连字符清洗、页眉页脚过滤、离线本地 CMap/标准字体与逐页搜索。
  - **PDF 按需框选识图（Vision）**：工具栏点击 **「框选识图」** 或按 `S`，在扫描版 PDF、数学公式或论文图表上直接拖框裁剪高清区域，调用多模态视觉模型（本地 Ollama VLM 或云端 Vision API）直接识图翻译或带图提问，平时翻页零开销。
  - **TXT**（`chardet` + `iconv-lite`）：自动识别 UTF-8 / GBK / GB18030 / UTF-16 等编码，启发式分章与全书搜索。
- **零打扰选文交互**：
  - 普通左键划选**绝不自动弹出悬浮小胶囊**；
  - 划选后按物理键 `Q` 引用到 AI（不抢阅读区焦点，支持连续多段引用与一键复制 Markdown 出处）；
  - 划选后按物理键 `T` 在选区旁弹出应用内翻译学习浮层（兼容 Windows 中文输入法，且支持右键菜单后备）。
- **英语精读翻译浮层**：自动分流 **查词 / 短语**（音标 + 词性 + 语境义 + 地道用法）与 **整句翻译**；句/段译文支持按需点击 **「精析此句」**（路由至对话模型拆解主干、从句与核心表达），全部纳入本地 SQLite 统一缓存。
- **动态书籍伴读档案与缓存友好上下文**：每本书独立的 `BookProfile`（可手填或事前确认后 AI 一键生成）、多话题会话（`chat_threads`）、单一 `system` 两级 Prefix Caching 槽位与 15,000 字单章上限自动熔断。
- **本地优先与纵深安全**：原文件只读复制、SHA-256 去重；API Key 仅在主进程通过 Electron `safeStorage` 加密存储；渲染进程全断外网、严格 CSP、XHTML 节点级净化与 Markdown 输出净化；零遥测。

---

## 模型配置指南

Glossa 支持任意 **OpenAI 兼容接口（`/v1/chat/completions`）**，并将模型分为 **「对话角色（Chat）」** 和 **「翻译角色（Translate）」** 两个独立槽位（可以绑定不同模型，也可以显式绑定同一个模型）。

### 1. 连接本地 Ollama 模型（完全免费、离线可用）

1. 安装并启动 [Ollama](https://ollama.com/)，拉取适合你显存大小的模型，例如：
   ```bash
   # 4GB 显存推荐：多模态全能（支持文本 + PDF 框选识图）
   ollama pull qwen3.5:2b
   # 或专精文本翻译（约 3GB）
   ollama pull translategemma:4b
   ```
2. 打开 Glossa 右上角设置图标 → **「模型与角色绑定」** → **「添加模型」**：
   - **显示名称**：自定义，如 `Ollama Qwen3.5 2B`
   - **Base URL**：`http://127.0.0.1:11434/v1`（本机回环地址自动允许 HTTP）
   - **Model ID**：完全填写 `ollama ls` 显示的模型名（如 `qwen3.5:2b`）
   - **API Key**：**留空**
   - **支持视觉输入（Vision）**：若该模型支持图片输入（如 `qwen3.5:2b`、`qwen3-vl:2b`、`gemma3:4b`、`minicpm-v4.6`），请勾选此项以启用 PDF 框选识图
   - **思考开关 / 思考强度**：作为**翻译角色**时强烈建议选 **「关闭思考」**（自动发送 `reasoning_effort: "none"`），避免 Qwen 3.5 / DeepSeek V4.1 Flash 后台跑长思考拖慢速度或产生隐形 Token 消耗；作为**对话角色**时可按需开启并选「低 / 中 / 高」
   - **上下文窗口**：4GB 显存本地模型建议填 `8192`（避免 KV Cache 溢出显存变慢）
3. 点击 **「测试连接」** 验证通过后保存，并在上方将模型绑定给 **对话角色** / **翻译角色**。

### 2. 连接云端 OpenAI 兼容 API（推荐用于深度伴读与语法精析）

在 **「添加模型」** 中填入服务商的 `Base URL`、`Model ID` 与 `API Key`（仅加密存放在本机主进程）：

| 常见服务商 | Base URL 示例 | 常见 Model ID 示例 | 视觉识图 |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | 否 |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` / `gpt-4o` | 是 |
| Google Gemini (OpenAI 兼容) | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` | 是 |
| 阿里百炼 (DashScope) | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` / `qwen-vl-plus` | 视具体模型 |
| OpenRouter | `https://openrouter.ai/api/v1` | 任意路由模型 ID | 视具体模型 |

> **实用推荐组合**：翻译角色绑定低延迟轻量模型（本地 Ollama 或云端 Flash/Mini），对话角色绑定强推理/强语境模型（用于深度问答、精析此句与生成书籍档案）。

---

## 常用快捷键

| 快捷键 / 操作 | 作用 |
| --- | --- |
| 划选文字 + `Q` | 引用到右侧 AI 面板（不抢焦点，支持连续引用多段） |
| 划选文字 + `T` | 在选区旁打开翻译 / 英语查词浮层 |
| 划选文字 + 右键 | 打开菜单：引用到 AI / 翻译 / 复制 |
| `S`（PDF 阅读时） | 开启 / 退出「PDF 框选识图」模式，框选后按 `T` 识图翻译或 `Q` 引用到 AI |
| `Ctrl + 鼠标滚轮` | 最高优先级阅读缩放（PDF 自由缩放、EPUB/MOBI/TXT 调节字号） |
| `Ctrl + F` | 打开轻量全书搜索 |
| `Esc` | 关闭未固定的翻译浮层 / 退出框选模式 |
| `←` / `→`（EPUB/MOBI） | 上一节 / 下一页 |

---

## 从源码构建与开发

环境要求：Node.js `>= 22`。

```bash
# 安装依赖
npm install

# 本地开发模式
npm run dev

# TypeScript 类型检查
npm run typecheck

# 单元测试与主进程集成测试
npm test

# 生产构建
npm run build

# Electron 端到端测试（覆盖 TXT / EPUB / 恶意 EPUB / DRM MOBI / PDF / 扫描 PDF 框选识图）
npm run test:e2e

# 第三方许可证审计与生成 THIRD-PARTY-NOTICES.md
npm run licenses

# 打包 Windows 安装包与便携压缩包（产物输出至 release/）
npm run package:win
```

## 许可证

[MIT](./LICENSE)（第三方依赖声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)）
