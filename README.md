# TransMatrix v2

On-device multi-language translation extension for Chrome (Manifest V3) powered by Chrome's built-in AI APIs and optional local LLM inference via LM Studio.

## Features

- **Local-Only & Private:** Selected text is sent only to Chrome's built-in AI APIs or a validated `localhost` / `127.0.0.1` endpoint with HTTP redirects rejected (no external network requests).
- **Parallel Multi-Language Translation:** Choose a source language (`Auto Detect` or any of the 10 supported languages) and 1 to 3 target languages simultaneously (`zh`, `en`, `fr`, `de`, `it`, `ja`, `ko`, `pt`, `ru`, `es`).
- **Chrome 138+ Built-in AI (Default, No Flags Required):**
  - Uses Chrome's non-experimental `LanguageDetector` and `Translator` APIs (no flags required) and `LanguageModel` (Gemini Nano) where available on desktop Chrome 138+ (Windows, macOS, Linux).
  - Displays download progress when language packs or Gemini Nano need to be downloaded, with an inline **Download & retry** button if a download requires a fresh user click.
- **Local Mode (LM Studio / Qwen3.5-4B):**
  - Connects through the extension background service worker to a local OpenAI-compatible server (default `http://localhost:1234/v1`, auto-selecting `qwen3.5-4b` or any loaded model from the dropdown).
  - Configurable **Thinking Mode** (`Off`, `Grammar only` default, `Always`), stripping `<think>…</think>` blocks while displaying a live **Thinking…** indicator.
  - Includes **Test connection** diagnostics and **automatic per-request fallback** to Chrome Built-in AI (with a notice) if the local server is unreachable or no model is loaded.
- **Cross-Language Hover Highlighting:**
  - Splits the original text and each translation into aligned phrases in the background (with semantic segmentation for Chinese and Japanese).
  - Hovering a phrase in any row highlights matching phrases across all other rows; every span is verified verbatim against the row text and unverified rows are quietly skipped.
- **Opt-In Grammar Explanations:**
  - Disabled by default; enable in settings and choose your explanation language (defaults to your browser UI language).
  - Adds an **Explain grammar** button on each translation row to list key grammar points with 2–3 example sentences.
- **Usability & Isolation:**
  - Incremental streaming output, per-row **Copy** button, **Esc** / outside-click / × dismissal, draggable viewport-clamped window, and right-click context menu (**"Translate with TransMatrix"**).
  - Trigger icon and translation window are mounted inside a **Shadow DOM** so page styles cannot leak in or out.
  - Selections are capped at **2,000 characters** with a truncation notice.
  - Results are cached in memory for the current browser session across tabs and page navigations (`chrome.storage.session`-backed 100-entry LRU) so repeat selections return cached results without re-invoking the model.

## Requirements

- **Browser:** Desktop Chrome **138+** (Windows, macOS, or Linux) — no `chrome://flags` required.
- **Optional Local Mode:** [LM Studio](https://lmstudio.ai/) (or another local OpenAI-compatible server on `localhost` / `127.0.0.1`) serving e.g. `lmstudio-community/Qwen3.5-4B-MLX-4bit`.
- **Development:** Node.js 18+ and npm.

## Setup, Build & Test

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

### Load in Chrome

1. Run `npm run build`.
2. Open `chrome://extensions/` in Chrome 138+.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select `.output/chrome-mv3`.

## Usage

1. Click the TransMatrix toolbar icon to choose your source language, 1–3 target languages, engine mode (`Chrome Built-in` or `Local Mode`), Qwen thinking mode, and optional grammar explanations.
2. Select text on any webpage and click the floating TransMatrix trigger icon (or right-click and choose **Translate with TransMatrix**).
3. Drag the window header to reposition it, hover phrases to inspect cross-language matches, copy translations, or click **Explain grammar** when enabled. Press **Esc**, click **×**, or click outside the window to close it.

## Architecture

- `entrypoints/background.ts` — Context menu, install/update settings migration, local-server streaming & model-listing proxy, and browser-session L2 cache (`chrome.storage.session`-backed).
- `entrypoints/content/` — Selection watcher, viewport-clamped dragging/dismissal, and Shadow DOM Preact UI (`App.tsx`, `TranslationWindow.tsx`, `AlignedText.tsx`, `GrammarPanel.tsx`, `FloatingTrigger.tsx`).
- `entrypoints/popup/` — Toolbar settings UI with live `chrome.storage.sync` persistence.
- `lib/engines/` — Chrome `Detector`, plus `Translator` and `Reasoner` implementations for `chrome/` and `local/`, and `EngineRegistry` pre-flight fallback resolution.
- `lib/pipeline/` — `TranslationOrchestrator` coordinating truncation, L1/L2 caching, language detection, parallel streaming translation, background alignment, and grammar explanations.
- `lib/alignment/` — JSON schemas, CJK-aware prompts, strict runtime payload validators, and verbatim span verification.
- `lib/settings/` — Typed `chrome.storage.sync` settings persistence, v1 migration, and canonical local-URL validation.
- `lib/cache/` — Selection normalization/truncation, deterministic cache keys, and bounded LRU `SessionCache`.
- `lib/messaging/` — Typed runtime messages and streaming port protocol.

## License

Released under the [Apache License 2.0](LICENSE).
