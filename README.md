# TransMatrix v2

English | [简体中文](README.zh-CN.md)

On-device multi-language translation extension for Chrome (Manifest V3) powered by Chrome's built-in AI APIs and optional local LLM inference via LM Studio, Ollama, or other local OpenAI-compatible servers.

## Features

- **Local-Only & Private:** Selected text is sent only to Chrome's built-in AI APIs or a validated `localhost` / `127.0.0.1` endpoint with HTTP redirects rejected (no external network requests for translation).
- **Parallel Multi-Language Translation:** Choose a source language (`Auto Detect` or any of the 12 supported languages) and 1 to 3 target languages simultaneously (`zh`, `zh-Hant`, `en`, `fr`, `de`, `it`, `ja`, `ko`, `pt`, `ru`, `es`, `th`).
- **Chrome 138+ Built-in AI (Default, No Flags Required):**
  - Uses Chrome's non-experimental `LanguageDetector` and `Translator` APIs (no flags required) and `LanguageModel` (Gemini Nano) where available on desktop Chrome 138+ (Windows, macOS, Linux). Also supports Edge built-in AI (`Phi-4-mini`).
  - Automatically **pivots through English** (`source → en → target`) when a direct Chrome built-in language pair is unavailable and both English legs are supported.
  - Displays download progress when language packs or Gemini Nano need to be downloaded, with an inline **Download & retry** button if a download requires a fresh user click.
- **Local Mode (LM Studio / Ollama / llama.cpp):**
  - Connects through the extension background service worker to a local OpenAI-compatible server (default `http://localhost:1234/v1`).
  - Includes **Test connection** diagnostics and **automatic per-request fallback** to built-in browser AI (with a notice) if the local server is unreachable or no model is loaded.
- **Cross-Language Hover Highlighting:**
  - Splits the original text and each translation into aligned phrases in the background (with semantic segmentation for Chinese and Japanese).
  - Hovering a phrase in any row highlights matching phrases across all other rows; every span is verified verbatim against the row text and unverified rows are quietly skipped.
- **Opt-In Grammar Explanations:**
  - Disabled by default; enable in settings and choose your explanation language.
  - Adds an **Explain grammar** button on each translation row to list key grammar points with 2–3 example sentences.
- **Read Aloud (Text-to-Speech):**
  - **Simplified Chinese (`zh`), Traditional Chinese (`zh-Hant`), and Thai (`th`)** use Chrome's built-in speech engine (`chrome.tts`) with no extra download.
  - The other 9 languages (`en`, `ja`, `ko`, `fr`, `de`, `es`, `it`, `pt`, `ru`) use the optional on-device **Supertonic 3 Multilingual** voice model (~401 MB) with selectable voices (`F1`–`F5`, `M1`–`M5`) and reading speed (`0.75×`–`1.5×`).
- **Japanese Furigana & Chinese Pinyin Annotations:**
  - Powered locally by bundled `kuromoji` and `pinyin-pro` dictionaries for reading aids directly inside the translation window.
- **Usability & Isolation:**
  - Incremental streaming output, per-row **Copy** button, **Esc** / outside-click / × dismissal, draggable viewport-clamped window, and right-click context menu (**"Translate with TransMatrix"**).
  - Standalone translator popup window fallback for local `file://` PDFs and restricted browser pages.
  - Trigger icon and translation window are mounted inside a **Shadow DOM** so page styles cannot leak in or out, and stay visible above fullscreen elements.
  - Selections are capped at **2,000 characters** with a truncation notice.
  - Results are cached in memory for the current browser session across tabs and page navigations (`chrome.storage.session`-backed 100-entry LRU) so repeat selections return cached results without re-invoking the model.

## Install

### Chrome Web Store (Recommended)

Install directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/transmatrix-%E2%80%93-on-device-m/acdgfonpcgbejllbhpbgccgfiachfddb) (works on Google Chrome and Microsoft Edge).

## Getting Started (Step-by-Step)

### Prerequisites

- **Browser:** Desktop **Google Chrome 138+** (Windows, macOS, or Linux) or **Microsoft Edge**.
  - Check or update Chrome at `chrome://settings/help`.
- **Node.js 18+ and npm** (only needed if you are building from source).
- **Disk space:** Extra space is needed when your browser downloads on-device language packs (and **~401 MB** if you choose to install the optional Read Aloud voice model).

### Step 1: Build the Extension (from Source)

If you already have a prebuilt `.output/chrome-mv3` folder (or a Web Store install), skip to **Step 2**.

Open a terminal in the `TransMatrix` folder and run:

```bash
npm install
npm run build
```

This creates the ready-to-load extension in `.output/chrome-mv3`.

### Step 2: Install TransMatrix in Your Browser

1. Open your browser's extensions page:
   - **Chrome:** `chrome://extensions/`
   - **Edge:** `edge://extensions/`
2. Turn on **Developer mode** (toggle in the top-right corner in Chrome, or left sidebar in Edge).
3. Click **Load unpacked**.
4. Select the `.output/chrome-mv3` folder inside the `TransMatrix` project directory.
5. **Pin the icon:** Click the **Extensions** (puzzle piece) icon in your browser toolbar and click the **pin** icon next to **TransMatrix** so it stays visible.
6. *(Optional — for local PDFs)* On `chrome://extensions/`, click **Details** on the TransMatrix card and enable **Allow access to file URLs** if you want to translate local `file://` PDFs seamlessly. *(Even without this, right-clicking and choosing **Translate with TransMatrix** opens a standalone translator window.)*

### Step 3: Enable & Download Built-in Browser AI Features

By default, TransMatrix uses **on-device browser AI** so your text stays private and local.

#### 1. Translation & Auto-Detection (Zero Flags Required)

On **Desktop Chrome 138+**, Chrome's built-in **Translator** and **LanguageDetector** APIs work **without changing any `chrome://flags`**.

- The **first time** you translate a language pair (e.g., English → Japanese), Chrome will automatically download that language pack in the background and show progress inside the TransMatrix window.
- If Chrome asks for a user click before starting the download, click **Download & retry** in the translation window.

#### 2. Grammar Explanations & Phrase Matching (Prompt API)

TransMatrix uses your browser's built-in **LanguageModel** (**Gemini Nano** in Chrome, **Phi-4-mini** in Edge) for:

- **Explain grammar** breakdowns
- **Cross-language hover phrase matching**

If you see a notice saying `Grammar explanations and phrase matching require Chrome Built-in LanguageModel (Gemini Nano) or Local Mode`:

1. Confirm your browser is up to date at `chrome://settings/help`.
2. Open `chrome://components/` and check for **Optimization Guide On Device Model** — click **Check for update** if it's missing or outdated.
3. If your device or browser build does not support Gemini Nano yet, you can still use **Translation** and **Read aloud** normally — or switch to **Local Mode** (Step 5) to unlock grammar explanations and phrase matching via a local LLM.

### Step 4: Configure TransMatrix Settings

Click the pinned **TransMatrix** toolbar icon. Settings save automatically as you change them across **three tabs**:

- **Header — Interface language:** Leave on **Auto (Browser)** or pick your preferred UI language (12 locales: `en`, `zh_CN`, `zh_TW`, `ja`, `ko`, `es`, `fr`, `de`, `it`, `pt_BR`, `ru`, `th`) using the globe dropdown in the top-right corner.
- **Translation tab:**
  1. **Source language:** Leave on **Auto Detect** (recommended) or pick a specific language.
  2. **Target languages:** Select **1 to 3** languages to translate into at the same time (supported: Simplified Chinese, Traditional Chinese, English, French, German, Italian, Japanese, Korean, Portuguese, Russian, Spanish, Thai).
  3. **Grammar explanations** *(optional, off by default)*: Toggle on to show an **Explain grammar** button in the translation window, then choose your **Explanation language**.
- **Engine tab:**
  - **Chrome Built-in** *(default)*: On-device, zero-config browser AI.
  - **Local Mode** *(optional)*: Connect to a local OpenAI-compatible LLM server. See **Step 5** if you want to set this up.
- **Audio tab** *(optional — Read Aloud)*:
  - **Simplified Chinese (`zh`), Traditional Chinese (`zh-Hant`), and Thai (`th`)** work immediately using Chrome's built-in speech engine (`chrome.tts`) with no download.
  - For the other 9 languages (**English, Japanese, Korean, French, German, Spanish, Italian, Portuguese, Russian**):
    1. Click **Install** under **Supertonic 3 Multilingual** (~401 MB). Wait for the progress bar to finish (status changes to **Model ready**).
    2. Choose your preferred **Voice** (`Female 1–5` / `Male 1–5`) and **Reading speed** (`0.75×` to `1.5×`, default `1.0× (Normal)`).

### Step 5: *(Optional)* Set Up Local Mode

Use this if you want higher-quality translations, grammar explanations on browsers without Gemini Nano, or your own local model. All requests stay on `localhost` / `127.0.0.1`.

> **Recommended local model:** `index-translate-9b`

1. Install and start one of these local OpenAI-compatible servers:
   - **LM Studio** *(easiest)*: Download from [lmstudio.ai](https://lmstudio.ai/), load a model, and start the local server. Default URL: `http://localhost:1234/v1`
   - **Ollama**: Download from [ollama.com/download](https://ollama.com/download) and pull/run a model. Set the environment variable so browser extensions are allowed:
     ```bash
     OLLAMA_ORIGINS="chrome-extension://*"
     ```
     Default URL: `http://localhost:11434/v1`
   - **llama.cpp / other servers**: Start your server with its OpenAI-compatible `/v1` endpoint (typically `http://localhost:8080/v1`).
2. Open the TransMatrix popup → **Engine** tab → select **Local Mode**.
3. Enter the **Local Server URL**.
4. Click **Refresh** and pick your model under **Loaded Model**.
5. Click **Test connection** — wait for **Connected — `<model>` is loaded and ready.**

> If your local server is turned off later, TransMatrix automatically falls back to built-in browser AI and shows a notice.

### Step 6: Start Using TransMatrix

1. **Translate text:** Highlight any text on a webpage (up to **2,000 characters**).
   - Click the floating **TransMatrix** icon next to your selection, **or**
   - Right-click the selection and choose **Translate with TransMatrix**.
2. **Explore the translation window:**
   - **Hover any phrase** to highlight matching phrases across all languages (when a reasoning model is available).
   - Click **Listen** on a row (or the speaker button on the floating pill) to hear it read aloud.
   - Click **Explain grammar** (if enabled in settings) for grammar points and example sentences.
   - Click **Copy** on any row to copy that translation.
   - Click the **engine badge** in the window header to quickly toggle between **Chrome Built-in** and **Local** mode.
   - **Drag the header** to move the window; press **Esc**, click **×**, or click outside to close it.
3. **PDFs & fullscreen video:**
   - On local PDFs or restricted browser pages, right-click selected text → **Translate with TransMatrix** to open the standalone translator window.
   - Translation windows also stay visible over fullscreen elements (like fullscreen `<video>` players).

### Quick Troubleshooting

| Issue | What to Do |
| --- | --- |
| Floating icon doesn't appear on a page | Refresh the tab after installing/reloading the extension. Some built-in browser pages (e.g., `chrome://` pages) block content scripts — use right-click → **Translate with TransMatrix** or try a normal webpage. |
| "Download & retry" prompt appears | Chrome requires a direct click to begin downloading a language pack or model. Click **Download & retry** in the window. |
| Auto-detect says unavailable | Open the popup → **Translation** tab and select a specific **Source language** instead of **Auto Detect**. |
| Local Mode says "Could not reach local server" | Confirm LM Studio / Ollama is running, the URL uses `localhost` or `127.0.0.1` ending in `/v1`, and for Ollama that `OLLAMA_ORIGINS="chrome-extension://*"` is set. Click **Test connection** again. |
| No speaker button on English / Japanese / Korean / European language rows | Open the popup → **Audio** tab and click **Install** for the **Supertonic 3 Multilingual** voice model. |

## Development Commands

```bash
# Install dependencies (runs `wxt prepare` via postinstall)
npm install

# Run unit and UI tests (Vitest + happy-dom)
npm test

# Type-check with TypeScript
npm run typecheck

# Build the Manifest V3 Chrome extension into .output/chrome-mv3
npm run build
```

## Architecture

- `entrypoints/background.ts` — Context menu, install/update settings migration, local-server streaming & model-listing proxy, TTS orchestration, standalone translator launcher, and browser-session L2 cache (`chrome.storage.session`-backed).
- `entrypoints/content/` — Selection watcher, fullscreen mounting, viewport-clamped dragging/dismissal, and Shadow DOM Preact UI (`App.tsx`, `TranslationWindow.tsx`, `AlignedText.tsx`, `GrammarPanel.tsx`, `FloatingTrigger.tsx`).
- `entrypoints/popup/` — Toolbar settings UI (`Translation`, `Engine`, `Audio` tabs) with live `chrome.storage.local` persistence.
- `entrypoints/translator/` — Standalone translator popup window for local `file://` PDFs and restricted browser pages.
- `entrypoints/offscreen/` — Offscreen document for on-device Supertonic 3 ONNX audio synthesis.
- `lib/engines/` — Chrome `Detector`, plus `Translator` and `Reasoner` implementations for `chrome/` and `local/`, and `EngineRegistry` pre-flight fallback resolution.
- `lib/pipeline/` — `TranslationOrchestrator` coordinating truncation, L1/L2 caching, language detection, parallel streaming translation, background alignment, and grammar explanations.
- `lib/alignment/` — JSON schemas, CJK-aware prompts, strict runtime payload validators, and verbatim span verification.
- `lib/tts/` — Supertonic 3 multilingual voice package store, ONNX engine wrapper, and `chrome.tts` fallback for Simplified Chinese, Traditional Chinese, and Thai.
- `lib/settings/` — Typed settings persistence, v1 migration, and canonical local-URL validation.
- `lib/cache/` — Selection normalization/truncation, deterministic cache keys, and bounded LRU `SessionCache`.
- `lib/messaging/` — Typed runtime messages and streaming port protocol.

## Works Seamlessly With GrainRead

Need to translate text inside webpage images, manga panels, slides, or paused videos? Pair TransMatrix with [**GrainRead**](https://chromewebstore.google.com/detail/grainread/eainlaeccbdcdpnblbopmchflbmpmejh) ([Landing Page](https://cool-aid.github.io/GrainRead/) · [GitHub](https://github.com/cool-aid/GrainRead))—a 100% offline, on-device OCR extension that adds a selectable light-DOM text layer so you can drag-select text directly from images and video frames and translate it immediately with TransMatrix.

## Documentation & Privacy

- [Landing Page](https://cool-aid.github.io/TransMatrixV2/)
- [Privacy Policy](https://cool-aid.github.io/TransMatrixV2/privacy.html)
- [LLM Summary (`llms.txt`)](https://cool-aid.github.io/TransMatrixV2/llms.txt)
- [Full LLM Context (`llms-full.txt`)](https://cool-aid.github.io/TransMatrixV2/llms-full.txt)

## License

TransMatrix v2 is released under the [PolyForm Noncommercial License 1.0.0](LICENSE) (<https://polyformproject.org/licenses/noncommercial/1.0.0>).
