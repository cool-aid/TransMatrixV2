# Google Translate Engine Support

## Problem Statement

TransMatrix currently requires either Chrome's Built-in AI APIs (which depend on specific Chrome versions, flags, hardware, and large on-device model downloads) or a locally running OpenAI-compatible LLM server such as LM Studio. Users who are on unsupported Chromium browsers, lack local hardware for running LLMs, do not want to download gigabytes of on-device models, or simply want fast, reliable, low-latency multi-language translations have no cloud translation option in TransMatrix.

## Solution

Add **Google Translate** as a third first-class translation engine alongside Chrome Built-in and Local Mode. Google Translate works out of the box with zero configuration using Google's free web translation endpoint, and optionally accepts a user-supplied Google Cloud Translation API v2 key (stored device-locally) for higher quotas and official API reliability.

Automatic source-language detection continues to work seamlessly even on browsers without Chrome Built-in AI by using Chrome's `LanguageDetector` when it is already ready and falling back to Google's language detection otherwise. Google Translate mode focuses strictly on fast translation—phrase matching and grammar explanations are disabled—and surfaces explicit per-row errors on failure rather than silently falling back to another engine. Users can switch directly between all three engines from either the extension popup or a compact dropdown menu on the floating translation window's engine badge.

## User Stories

1. As a TransMatrix user, I want to select Google Translate as my translation engine in the extension popup, so that I can translate text without relying on Chrome Built-in AI or a local LLM server.
2. As a TransMatrix user, I want Google Translate mode to work immediately with zero configuration via the free endpoint, so that I can start translating right away without setting up a cloud account.
3. As a TransMatrix user with a Google Cloud account, I want to optionally enter a Google Cloud Translation API v2 key in the popup, so that I can use the official API for higher rate limits and reliability.
4. As a privacy-conscious user, I want my Google Cloud API key to be stored locally on my device rather than synced through Chrome Sync, so that my API credential is not uploaded to my synced browser profile.
5. As a TransMatrix user, I want the API key input field to be masked by default with a toggle to show or hide the key, so that I can verify what I typed without exposing my key on screen.
6. As a TransMatrix user, I want to save my API key explicitly from the Google Translate settings panel, so that I control when the credential is persisted.
7. As a TransMatrix user, I want to clear my saved API key with a single action, so that I can revert to the free Google Translate endpoint at any time.
8. As a TransMatrix user, I want a "Test connection" button in the Google Translate settings panel, so that I can verify that my API key (or the free endpoint when no key is set) is working before translating on a web page.
9. As a TransMatrix user, I want the connection test to clearly report whether the free endpoint or Cloud API v2 was tested and whether it succeeded or failed with a specific reason, so that I can diagnose invalid keys, disabled APIs, or network issues immediately.
10. As a TransMatrix user, I want all Google Translate network requests to be sent from the extension's background service worker rather than the web page's content script, so that strict website CSP or CORS rules never break translation and web pages never touch my API key.
11. As a TransMatrix user, I want to translate selected text into up to three target languages in parallel using Google Translate, so that I get the same multi-language matrix experience as with Chrome Built-in AI.
12. As a TransMatrix user with source language set to Auto, I want TransMatrix to use Chrome's on-device language detector when it is already downloaded and ready, so that auto-detection is instant and avoids extra network or billed detection calls.
13. As a TransMatrix user on a browser without Chrome Built-in AI (or where the language detector is not yet downloaded), I want Auto source-language detection in Google Translate mode to fall back to Google's language detection without prompting me to download Chrome AI models, so that auto-detection works out of the box.
14. As a TransMatrix user, I want any target language that matches the detected or explicit source language to be omitted automatically in Google Translate mode, so that I never see redundant translations into the source language.
15. As a TransMatrix user, I want translated text from Cloud API v2 to be returned as plain text without HTML-escaped entities (such as `&#39;` or `&quot;`), so that translations read naturally.
16. As a TransMatrix user, I want Google Translate mode to disable LLM reasoning features (phrase matching and grammar explanations) without triggering Chrome Prompt API downloads or local server probes, so that Google Translate stays fast and predictable.
17. As a TransMatrix user, I want per-row errors to be displayed clearly if a Google Translate request fails due to an invalid API key, quota exceeded, rate limiting, or network failure, so that I know exactly why translation failed instead of getting a silent fallback to another engine.
18. As a TransMatrix user, I want partial failures across multiple target languages to be isolated per row, so that if one target language request fails, the other target rows still display their translations.
19. As a TransMatrix user, I want Google Translate results to be cached in the session cache separately from Chrome Built-in and Local Mode results, and separately between free-endpoint and Cloud API v2 modes, so that switching engines or adding an API key never serves stale translations from a different backend.
20. As a TransMatrix user, I want to see which engine is active in the floating translation window's header badge, so that I always know whether Chrome Built-in, Local Mode, or Google Translate produced the current results.
21. As a TransMatrix user, I want clicking the engine badge in the floating translation window to open a compact inline dropdown listing Chrome Built-in, Local Mode, and Google Translate, so that I can jump directly to any engine in one click without triggering unwanted intermediate translations.
22. As a TransMatrix user, I want selecting a different engine from the floating window dropdown to persist the new engine choice and immediately re-translate my current selection, so that comparing engines is effortless.
23. As a TransMatrix user, I want pressing Escape or clicking outside the engine dropdown to dismiss it cleanly without closing the entire translation window, so that accidental clicks are easy to recover from.
24. As a TransMatrix user, I want the extension manifest to include the necessary Google Translate host permissions out of the box, so that switching to Google Translate requires no extra permission prompts.
25. As a TransMatrix user, I want canceling an in-flight translation (by selecting new text or closing the window) to abort pending Google Translate requests cleanly, so that stale results never overwrite newer sessions.

## Implementation Decisions

### Engine Mode & Settings
- **Engine Mode Expansion:** Extend the `EngineMode` union to include `'google'` alongside `'chrome'` and `'local'`. Update settings validation and sanitization to accept `'google'` while keeping `'chrome'` as the default for new installs and existing v1/v2 migrations.
- **Device-Local Credential Storage:** Keep synced settings in `chrome.storage.sync` unchanged for non-secret preferences, and introduce a separate `chrome.storage.local` storage helper for the optional Google Cloud Translation API v2 key. The API key is never written to `chrome.storage.sync` and is never sent from the background worker back to untrusted page content scripts during translation.

### Google Translate Engine Module
- **Dual-Mode HTTP Client (Background-Only):** Create a dedicated Google engine module that runs HTTP requests exclusively in the MV3 background service worker:
  - **Free mode (when no API key is stored):** Calls `https://translate.googleapis.com/translate_a/single` with `client=gtx`, `dt=t`, `sl` (source language or `auto`), `tl` (target language), and `q` (source text). Concatenates returned translated segments and extracts the detected source language when requested.
  - **Cloud API v2 mode (when an API key is stored):** Calls `https://translation.googleapis.com/language/translate/v2` with `format: 'text'`, `q`, `source`, `target`, and the stored API key. Uses the `/detect` endpoint when Google-based auto-detection is needed.
  - **Language Code Mapping:** Map all supported TransMatrix language codes cleanly to Google Translate language codes (including mapping `zh` to Simplified Chinese `zh-CN` where appropriate, and normalizing detected codes like `zh-CN` / `zh-Hans` back to TransMatrix's `zh`).
  - **Error Normalization:** Parse Google Cloud JSON error payloads and HTTP status codes (such as 400/403 invalid key or API not enabled, 429 quota or rate limit, and network/timeout errors) into concise, user-actionable error messages.
- **Background Messaging Contract:** Extend the runtime messaging protocol with request/response message types for:
  - Translating text via Google Translate (accepts text, source language, target language; background reads the optional API key from `chrome.storage.local` and reports which backend variant `'free'` or `'cloud-v2'` was used).
  - Detecting source language via Google Translate (accepts text; background reads the optional API key and returns the detected `LanguageCode` or `null`).
  - Testing Google Translate connectivity (accepts an optional override key or reads the stored key; performs a lightweight translation/validation check and returns reachability, active variant `'free' | 'cloud-v2'`, and any error message).
- **Proxy Client:** Provide a thin content-side Google translator and Google detector that communicate with the background service worker over `chrome.runtime.sendMessage`, respecting `AbortSignal` so cancelled sessions ignore late responses.

### Language Detection Strategy
- **Ready-Only Chrome Detector + Google Fallback:** Broaden the `Detector` interface's `engine` discriminant to include `'google'`. In Google mode, compose a detector that checks whether Chrome's built-in `LanguageDetector` is already immediately available (status `'available'`, never `'downloadable'` or `'downloading'`, so it never triggers downloads or user-activation errors). If ready, use Chrome's detector locally; otherwise delegate to Google's language detection via the background proxy.

### Engine Registry, Orchestrator & Caching
- **Registry Resolution:** When `settings.engineMode === 'google'`:
  - Resolve `activeEngine: 'google'`, `modelName: hasApiKey ? 'cloud-v2' : 'free'` (or resolved backend variant), the composed ready-Chrome-or-Google `Detector`, the `GoogleTranslator`, and `reasoner: null`.
  - Do not probe local servers or Chrome Prompt API.
  - Do not fall back to Chrome Built-in AI on failure.
- **Orchestrator & Concurrency:** Execute Google Translate target rows in parallel (up to the configured target count) with existing per-row error isolation. Session cache keys automatically incorporate `activeEngine` and `modelName` (`google:free` vs. `google:cloud-v2`), keeping caches cleanly partitioned across backends and credentials.

### Popup & Floating Window UI
- **Popup Engine Section:** Update the segmented control to three options: **Chrome Built-in**, **Local Mode**, and **Google Translate**. When Google Translate is selected, render a minimal `GoogleModePanel` containing:
  - Status badge indicating active mode (`Free endpoint` vs. `Cloud API v2`).
  - Optional API key password input with show/hide visibility toggle, **Save** button, and **Clear** button.
  - **Test connection** button displaying inline success/error feedback.
- **Floating Window Engine Dropdown:** Replace the binary toggle click on the `TranslationWindow` engine badge with a compact inline dropdown menu listing **Chrome Built-in**, **Local Mode**, and **Google Translate** (with the active engine marked). Selecting a different engine updates settings, persists `engineMode`, closes the dropdown, and re-runs translation for the current selection. Clicking outside or pressing `Escape` closes the dropdown without dismissing the translation window.

### Manifest Permissions
- Add `https://translate.googleapis.com/*` and `https://translation.googleapis.com/*` to static `host_permissions` in the extension manifest configuration.

## Testing Decisions

### Testing Principles
- Test **external observable behavior** through high-level seams rather than internal helper functions or private state.
- Stub only the outermost boundaries (`globalThis.fetch`, `chrome.storage`, `chrome.runtime`, and Chrome Built-in AI globals) so the real orchestrator, engine registry, background message handler, and UI components are exercised together.
- Reuse existing test seams across the codebase rather than introducing new test-only hooks.

### Test Seams & Coverage
1. **Pipeline + Background HTTP Seam** (following the prior art of the existing pipeline and background integration test suites):
   - Bridge `chrome.runtime.sendMessage` directly to the real background runtime message handler with mocked `fetch`, `chrome.storage.local`, and Chrome AI globals.
   - Verify free endpoint translation and Cloud API v2 translation (including `format: 'text'` and API key usage from `chrome.storage.local`).
   - Verify Auto detection uses Chrome `LanguageDetector` when `'available'` and falls back to Google detection when unavailable or `'downloadable'` (without requesting user activation).
   - Verify `reasonerAvailable` is `false` and `alignmentStatus` is `'unavailable'` in Google mode.
   - Verify explicit per-row error messages on 403 invalid key, 429 rate/quota limit, and network errors with no silent fallback.
   - Verify session cache isolation between `google:free`, `google:cloud-v2`, `chrome`, and `local`.
   - Verify background connection testing for both free and Cloud API v2 modes.
2. **Popup UI Seam** (following the prior art of the existing popup component test suite):
   - Render the popup application with mocked storage and runtime messaging.
   - Verify selecting Google Translate, masking/revealing, saving, and clearing the optional API key in `chrome.storage.local`, and displaying connection test results.
3. **Floating Window UI Seam** (following the prior art of the existing content UI test suite):
   - Render the floating translation window / content application.
   - Verify opening the engine badge dropdown, selecting any of the three engines directly, persisting `engineMode`, re-translating the active selection, and dismissing the dropdown on outside click or `Escape`.

## Out of Scope

- Google Cloud Translation API v3 (OAuth / service account authentication).
- Custom endpoint or self-hosted proxy URL configuration for Google Translate.
- Pairing Google Translate with Chrome Prompt API or a local LLM for grammar explanations or phrase matching.
- Automatic fallback from Cloud API v2 to the free endpoint or to Chrome Built-in AI on error.
- Adding new target languages or splitting `zh` into separate Simplified/Traditional Chinese language options.
- Runtime `optional_host_permissions` prompts (static `host_permissions` are used instead).

## Further Notes

- The free `translate_a/single` endpoint is undocumented and may occasionally rate-limit heavy usage; explicit per-row errors and the optional Cloud API v2 key provide a clean upgrade path for heavy users.
- Because the API key is stored in `chrome.storage.local` and read directly by the background service worker, switching between free and Cloud API v2 modes takes effect immediately on the next translation without leaking the key into content-script memory.
