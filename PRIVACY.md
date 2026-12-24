# Privacy Policy — TransMatrix

**Last updated:** December 23, 2026

TransMatrix is a Chrome Manifest V3 browser extension for on-device multi-language translation, grammar explanations, Japanese furigana, and optional text-to-speech playback.

## 1. Data Collection

TransMatrix collects **no personal data, analytics, telemetry, browsing history, or advertising identifiers**. There are no TransMatrix servers, accounts, or tracking scripts.

## 2. How Webpage Content Is Processed

TransMatrix uses a content script (`<all_urls>`, all frames) solely to display its floating translate button when you select text on a webpage. It does **not** read, store, or transmit page content until you explicitly trigger translation.

Depending on the translation engine you choose:

- **Chrome Built-in AI (default):** Selected text is processed locally on your device using Chrome's built-in `Translator` and `LanguageModel` APIs.
- **Local Mode (optional):** Selected text is sent only to a local OpenAI-compatible server that you configure on `localhost` or `127.0.0.1` (for example, LM Studio, Ollama, or llama.cpp). HTTP redirects are rejected (`redirect: 'error'`).

No selected text or webpage content is sent to TransMatrix or any third-party cloud service.

## 3. Local Storage

TransMatrix stores data only on your device using browser storage APIs (it does **not** use `chrome.storage.sync`):

- **`chrome.storage.local`:** Extension preferences (interface language, source/target languages, grammar toggle and explanation language, engine mode, local server URL and selected model, voice and reading speed, and whether the optional Supertonic 3 TTS model is installed).
- **`chrome.storage.session`:** Ephemeral session translation cache (`transmatrix_session_cache_v2`) and pending text for the standalone translator window. This data is cleared automatically when the browser session ends.
- **`IndexedDB` (`transmatrix-supertonic3-v2`):** Optional downloaded Supertonic 3 TTS model weights and configuration files, stored locally for offline playback.

## 4. Optional Network Requests & Third Parties

When you explicitly click **Install Supertonic 3 model** in the Audio tab, TransMatrix downloads static data files over HTTPS from Hugging Face (`https://huggingface.co/Supertone/supertonic-3/resolve/main`):

- JSON configuration, tokenizer, and voice-preset files (`.json`)
- ONNX model weight files (`.onnx`)

These downloads are **strictly static data files** — never remotely hosted executable JavaScript. No webpage content, selected text, or personal information is transmitted to Hugging Face.

## 5. Security

- **Minimal manifest permissions:** `host_permissions` is empty; the content script runs only to detect text selection locally in the browser.
- **Strict Content Security Policy:** `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` (WebAssembly is used solely for bundled local ONNX Runtime Web inference).
- **No remotely hosted code**, no `eval()`, and no `new Function()`.
- **HTTPS (TLS)** is required for optional model downloads from Hugging Face.

## 6. User Controls & Data Deletion

- You can remove the optional Supertonic 3 model weights at any time from the **Audio** tab inside the extension popup.
- Uninstalling TransMatrix permanently deletes all `chrome.storage.local` settings, `chrome.storage.session` cache entries, and `IndexedDB` model data stored by the extension.

## 7. Contact

If you have questions about this privacy policy or TransMatrix's data handling, open an issue at:

- **GitHub Issues:** https://github.com/cool-aid/TransMatrixV2/issues
