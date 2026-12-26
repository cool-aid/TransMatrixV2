# TransMatrix v2

[English](README.md) | 简体中文

基于 Chrome 内置 AI API 以及可选的本地 LLM 推理（LM Studio、Ollama 或其他兼容 OpenAI 接口的本地服务）的 Chrome 设备端多语言翻译扩展（Manifest V3）。

## 功能特性

- **纯本地与隐私保护**：选中的文本仅会发送至 Chrome 内置 AI API 或经过校验的 `localhost` / `127.0.0.1` 端点，并拒绝 HTTP 重定向（翻译过程无任何外部网络请求）。
- **多语言并行翻译**：可选择源语言（`自动检测` 或支持的 12 种语言之一）并同时翻译为 1 至 3 种目标语言（`zh`、`zh-Hant`、`en`、`fr`、`de`、`it`、`ja`、`ko`、`pt`、`ru`、`es`、`th`）。
- **Chrome 138+ 内置 AI（默认，无需开启 Flags）**：
  - 在桌面版 Chrome 138+（Windows、macOS、Linux）上使用 Chrome 非实验性的 `LanguageDetector` 与 `Translator` API（无需修改 Flags），并在支持时使用 `LanguageModel`（Gemini Nano）。同时支持 Edge 内置 AI（`Phi-4-mini`）。
  - 当 Chrome 内置引擎不支持直接的源语言 → 目标语言翻译对时，若两段均可用，会自动**通过英语中转翻译**（`源语言 → en → 目标语言`）。
  - 当需要下载语言包或 Gemini Nano 时显示下载进度；若下载需要新的用户点击操作，则提供内联 **下载并重试** 按钮。
- **本地模式（LM Studio / Ollama / llama.cpp）**：
  - 通过扩展后台 Service Worker 连接至本地兼容 OpenAI 接口的服务（默认 `http://localhost:1234/v1`）。
  - 提供 **测试连接** 诊断功能；当本地服务器不可达或未加载模型时，会**按请求自动回退**至浏览器内置 AI 并给出提示。
- **跨语言悬停高亮**：
  - 在后台将原文及各语言译文切分为对齐的短语（针对中文与日语进行语义分词）。
  - 悬停任意一行中的短语时，会自动高亮其他所有行中对应的短语；每个片段均会与行文本进行逐字校验，未通过校验的行会静默跳过。
- **可选语法解析**：
  - 默认关闭；可在设置中开启并选择解析语言。
  - 开启后每行译文旁会出现 **解析语法** 按钮，用于列出核心语法点及 2–3 个例句。
- **朗读（文本转语音）**：
  - **简体中文（`zh`）、繁体中文（`zh-Hant`）和泰语（`th`）** 使用 Chrome 内置语音引擎（`chrome.tts`），无需额外下载。
  - 其余 9 种语言（`en`、`ja`、`ko`、`fr`、`de`、`es`、`it`、`pt`、`ru`）使用可选的设备端 **Supertonic 3 Multilingual** 语音模型（约 401 MB），支持选择音色（`F1`–`F5`、`M1`–`M5`）和朗读速度（`0.75×`–`1.5×`）。
- **易用性与样式隔离**：
  - 支持增量流式输出、逐行 **复制** 按钮、按 **Esc** / 点击外部 / × 关闭、可拖动且限制在视口内的窗口，以及右键菜单（**“使用 TransMatrix 翻译”**）。
  - 针对本地 `file://` PDF 和受限浏览器页面，提供独立翻译弹窗作为回退方案。
  - 触发图标与翻译窗口挂载于 **Shadow DOM** 中，防止页面样式渗入或泄漏，并可在全屏元素上方保持可见。
  - 选中文本上限为 **2,000 个字符**，超出时自动截断并提示。
  - 翻译结果在当前浏览器会话中跨标签页和页面导航进行内存缓存（基于 `chrome.storage.session` 的 100 条 LRU 缓存），重复选中相同文本时可直接返回缓存结果，无需再次调用模型。

## 安装

### Chrome 应用商店（推荐）

直接从 [Chrome 应用商店](https://chromewebstore.google.com/detail/transmatrix-%E2%80%93-on-device-m/acdgfonpcgbejllbhpbgccgfiachfddb) 安装（支持 Google Chrome 和 Microsoft Edge）。

## 快速上手（分步指南）

### 环境要求

- **浏览器**：桌面版 **Google Chrome 138+**（Windows、macOS 或 Linux）或 **Microsoft Edge**。
  - 可在 `chrome://settings/help` 查看或更新 Chrome 版本。
- **Node.js 18+ 与 npm**（仅在从源码构建时需要）。
- **磁盘空间**：浏览器下载设备端语言包时需要额外空间（若选择安装可选的朗读语音模型，另需约 **401 MB**）。

### 第 1 步：构建扩展（从源码）

如果您已有预构建的 `.output/chrome-mv3` 文件夹（或通过应用商店安装），请直接跳至 **第 2 步**。

在 `TransMatrix` 目录中打开终端并运行：

```bash
npm install
npm run build
```

该命令会在 `.output/chrome-mv3` 中生成可直接加载的扩展。

### 第 2 步：在浏览器中安装 TransMatrix

1. 打开浏览器扩展管理页面：
   - **Chrome**：`chrome://extensions/`
   - **Edge**：`edge://extensions/`
2. 开启 **开发者模式**（Chrome 右上角开关，或 Edge 左侧边栏）。
3. 点击 **加载已解压的扩展程序**。
4. 选择 `TransMatrix` 项目目录下的 `.output/chrome-mv3` 文件夹。
5. **固定图标**：点击浏览器工具栏中的 **扩展程序**（拼图）图标，点击 **TransMatrix** 旁边的 **固定** 图标，以便随时访问。
6. *（可选——用于本地 PDF）* 在 `chrome://extensions/` 中点击 TransMatrix 卡片上的 **详情**，并开启 **允许访问文件网址**，即可流畅翻译本地 `file://` PDF。*（即使不开启，右键选择 **使用 TransMatrix 翻译** 也会打开独立的翻译窗口。）*

### 第 3 步：启用并下载浏览器内置 AI 功能

默认情况下，TransMatrix 使用 **设备端浏览器 AI**，确保您的文本始终留在本地、保护隐私。

#### 1. 翻译与自动检测（无需修改 Flags）

在 **桌面版 Chrome 138+** 上，Chrome 内置的 **Translator** 与 **LanguageDetector** API **无需修改任何 `chrome://flags`** 即可直接使用。

- **首次**翻译某组语言对（例如 英语 → 日语）时，Chrome 会在后台自动下载该语言包，并在 TransMatrix 窗口中显示进度。
- 如果 Chrome 要求先点击才能开始下载，请在翻译窗口中点击 **下载并重试**。

#### 2. 语法解析与短语匹配（Prompt API）

TransMatrix 使用浏览器内置的 **LanguageModel**（Chrome 中为 **Gemini Nano**，Edge 中为 **Phi-4-mini**）来实现：

- **解析语法** 拆解
- **跨语言悬停短语匹配**

如果看到提示 `语法解析和短语对齐需要 Chrome 内置 LanguageModel（Gemini Nano）或本地模式`：

1. 在 `chrome://settings/help` 确认浏览器已更新至最新版本。
2. 打开 `chrome://components/`，检查 **Optimization Guide On Device Model**——若缺失或版本过旧，请点击 **检查更新**。
3. 如果您的设备或浏览器版本暂不支持 Gemini Nano，仍可正常使用 **翻译** 和 **朗读**——或切换到 **本地模式**（第 5 步），通过本地 LLM 解锁语法解析与短语匹配。

### 第 4 步：配置 TransMatrix 设置

点击固定在工具栏上的 **TransMatrix** 图标。所有设置会在修改时自动保存，共分为 **三个分页**：

- **顶部——界面语言**：保持为 **自动（浏览器）**，或点击右上角地球图标下拉菜单选择偏好的界面语言（支持 12 种语言：`en`、`zh_CN`、`zh_TW`、`ja`、`ko`、`es`、`fr`、`de`、`it`、`pt_BR`、`ru`、`th`）。
- **翻译分页**：
  1. **源语言**：保持 **自动检测**（推荐）或选择指定语言。
  2. **目标语言**：选择 **1 至 3 种** 需要同时翻译的语言（支持：简体中文、繁体中文、英语、法语、德语、意大利语、日语、韩语、葡萄牙语、俄语、西班牙语、泰语）。
  3. **语法解析** *（可选，默认关闭）*：开启后将在翻译窗口中显示 **解析语法** 按钮，然后选择您的 **解析语言**。
- **引擎分页**：
  - **Chrome 内置** *（默认）*：设备端、零配置的浏览器 AI。
  - **本地模式** *（可选）*：连接至本地兼容 OpenAI 接口的 LLM 服务器。如需配置，请参考 **第 5 步**。
- **语音分页** *（可选——朗读）*：
  - **简体中文（`zh`）、繁体中文（`zh-Hant`）和泰语（`th`）** 直接使用 Chrome 内置语音引擎（`chrome.tts`），无需下载即可使用。
  - 对于其余 9 种语言（**英语、日语、韩语、法语、德语、西班牙语、意大利语、葡萄牙语、俄语**）：
    1. 在 **Supertonic 3 Multilingual**（约 401 MB）下点击 **安装**，等待进度条完成（状态变为 **模型已就绪**）。
    2. 选择偏好的 **音色**（`女声 1–5` / `男声 1–5`）和 **朗读速度**（`0.75×` 至 `1.5×`，默认 `1.0×（正常）`）。

### 第 5 步：*（可选）* 配置本地模式

如果您希望获得更高质量的翻译、在不支持 Gemini Nano 的浏览器上使用语法解析，或使用自己的本地模型，可以开启本地模式。所有请求均保留在 `localhost` / `127.0.0.1`。

> **推荐本地模型：** `index-translate-9b`

1. 安装并启动以下任一兼容 OpenAI 接口的本地服务：
   - **LM Studio** *（最易上手）*：从 [lmstudio.ai](https://lmstudio.ai/) 下载，加载模型并启动本地服务器。默认地址：`http://localhost:1234/v1`
   - **Ollama**：从 [ollama.com/download](https://ollama.com/download) 下载并拉取/运行模型。设置环境变量以允许浏览器扩展访问：
     ```bash
     OLLAMA_ORIGINS="chrome-extension://*"
     ```
     默认地址：`http://localhost:11434/v1`
   - **llama.cpp / 其他服务**：启动支持 OpenAI 兼容 `/v1` 端点的服务（通常为 `http://localhost:8080/v1`）。
2. 打开 TransMatrix 弹窗 → **引擎** 分页 → 选择 **本地模式**。
3. 输入 **本地服务器 URL**。
4. 点击 **刷新** 并在 **已加载模型** 下选择您的模型。
5. 点击 **测试连接**——等待显示 **已连接 — `<model>` 已加载并准备就绪。**

> 如果之后关闭了本地服务器，TransMatrix 会自动回退至浏览器内置 AI 并显示提示。

### 第 6 步：开始使用 TransMatrix

1. **翻译文本**：在网页上选中任意文本（最多 **2,000 个字符**）。
   - 点击选中文本旁浮动的 **TransMatrix** 图标，**或**
   - 右键单击选中文本并选择 **使用 TransMatrix 翻译**。
2. **使用翻译窗口**：
   - **悬停任意短语**，即可高亮所有语言中的对应短语（当推理模型可用时）。
   - 点击某一行上的 **朗读**（或浮动胶囊上的扬声器按钮）收听朗读。
   - 点击 **解析语法**（若已在设置中开启）查看语法要点与例句。
   - 点击任意行上的 **复制** 复制该语言译文。
   - 点击窗口顶部的 **引擎徽标** 可快速在 **Chrome 内置** 与 **本地** 模式之间切换。
   - **拖动顶部标题栏** 可移动窗口；按 **Esc**、点击 **×** 或点击窗口外部即可关闭。
3. **PDF 与全屏视频**：
   - 在本地 PDF 或受限浏览器页面中，右键点击选中文本 → **使用 TransMatrix 翻译** 即可打开独立翻译窗口。
   - 翻译窗口在全屏元素（例如全屏 `<video>` 播放器）上方同样保持可见。

### 常见问题排查

| 问题 | 解决方法 |
| --- | --- |
| 页面上没有出现浮动图标 | 安装/重新加载扩展后请刷新标签页。部分浏览器内置页面（如 `chrome://` 页面）禁止内容脚本运行——请改用右键 → **使用 TransMatrix 翻译**，或在普通网页上尝试。 |
| 出现“下载并重试”提示 | Chrome 要求由用户直接点击才能开始下载语言包或模型。请在窗口中点击 **下载并重试**。 |
| 提示自动检测不可用 | 打开弹窗 → **翻译** 分页，手动选择具体的 **源语言** 替代 **自动检测**。 |
| 本地模式提示“无法连接到本地服务器” | 请确认 LM Studio / Ollama 正在运行，URL 使用 `localhost` 或 `127.0.0.1` 且以 `/v1` 结尾；若使用 Ollama，请确认已设置 `OLLAMA_ORIGINS="chrome-extension://*"`。然后再次点击 **测试连接**。 |
| 英语 / 日语 / 韩语 / 欧洲语言行没有朗读按钮 | 打开弹窗 → **语音** 分页，点击安装 **Supertonic 3 Multilingual** 语音模型。 |

## 开发命令

```bash
# 安装依赖（通过 postinstall 自动运行 `wxt prepare`）
npm install

# 运行单元与 UI 测试（Vitest + happy-dom）
npm test

# 使用 TypeScript 进行类型检查
npm run typecheck

# 将 Manifest V3 Chrome 扩展构建到 .output/chrome-mv3
npm run build
```

## 项目架构

- `entrypoints/background.ts` — 右键菜单、安装/更新设置迁移、本地服务器流式请求与模型列表代理、TTS 编排、独立翻译窗口启动器，以及浏览器会话级 L2 缓存（基于 `chrome.storage.session`）。
- `entrypoints/content/` — 选区监听、全屏挂载、视口限制拖动/关闭，以及 Shadow DOM Preact UI（`App.tsx`、`TranslationWindow.tsx`、`AlignedText.tsx`、`GrammarPanel.tsx`、`FloatingTrigger.tsx`）。
- `entrypoints/popup/` — 工具栏设置界面（`翻译`、`引擎`、`语音` 分页），实时持久化至 `chrome.storage.local`。
- `entrypoints/translator/` — 适用于本地 `file://` PDF 与受限浏览器页面的独立翻译弹窗。
- `entrypoints/offscreen/` — 用于设备端 Supertonic 3 ONNX 语音合成的 offscreen 文档。
- `lib/engines/` — Chrome `Detector`，以及 `chrome/` 与 `local/` 各自的 `Translator`、`Reasoner` 实现，和 `EngineRegistry` 预检回退解析。
- `lib/pipeline/` — `TranslationOrchestrator`，负责文本截断、L1/L2 缓存、语言检测、并行流式翻译、后台对齐以及语法解析。
- `lib/alignment/` — JSON schema、感知 CJK 的提示词、严格的运行时载荷校验器以及逐字片段校验。
- `lib/tts/` — Supertonic 3 多语言语音包存储、ONNX 引擎封装，以及简体中文、繁体中文和泰语的 `chrome.tts` 回退。
- `lib/settings/` — 类型化设置持久化、v1 迁移以及规范化本地 URL 校验。
- `lib/cache/` — 选区规范化/截断、确定性缓存键以及有界 LRU `SessionCache`。
- `lib/messaging/` — 类型化运行时消息与流式端口协议。

## 许可证

TransMatrix v2 基于 [PolyForm Noncommercial License 1.0.0](LICENSE) 发布（<https://polyformproject.org/licenses/noncommercial/1.0.0>）。
