# Google Translate

Google Translate lets a user translate selected text into multiple languages in parallel without Chrome Built-in AI or a local LLM server—working zero-config via Google's free endpoint by default, or with an optional Google Cloud Translation API v2 key stored device-locally in `chrome.storage.local`.

## Sub-features

- `google-mode-select` switches the translation engine radio to `Google Translate` and opens the Google Translate configuration panel showing the active backend badge (`Free endpoint` or `Cloud API v2`).
- `google-key-storage` masks the optional Cloud API v2 key input with a show/hide toggle, saves the key to `chrome.storage.local` (never `chrome.storage.sync`), and clears it to revert to the free endpoint.
- `google-test-conn` runs `Test connection` through the background service worker and reports reachability and backend mode (`Free endpoint` or `Cloud API v2`), or an explicit error on invalid key / quota / network failure.
- `google-translate-free` translates selected webpage text into up to three target languages in parallel via the background proxy with reasoner features disabled (`reasonerAvailable: false`) and caches results under `google:free`.
- `google-auto-detect` resolves `Source language: Auto` using Chrome's `LanguageDetector` when already `available`, or falls back to Google's language detection without prompting for Chrome AI model downloads.
- `google-explicit-error` displays per-row error messages on invalid Cloud API v2 keys, quota/rate limits, or network errors without silently falling back to the free endpoint or Chrome Built-in AI.
- `google-inline-dropdown` opens a compact 3-engine dropdown (`Chrome Built-in`, `Local Mode`, `Google Translate`) from the floating window's engine badge and jumps directly to any engine without intermediate re-translations.

## How to get to it (user POV)

- Open the TransMatrix toolbar popup, choose the `Engine` tab, and select `Google Translate`.
- Optionally enter a Google Cloud Translation API v2 key, click `Save`, and click `Test connection`.
- On any webpage, select text and click the floating `Translate with TransMatrix` trigger (or switch directly to `Google Translate` via the floating window's engine badge dropdown).

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- For live free-endpoint and Cloud API v2 checks, the Chromium instance must have outbound HTTPS access to `https://translate.googleapis.com` and `https://translation.googleapis.com` (network-restricted sandboxes will surface explicit network errors, which still proves `google-explicit-error`).
- Optional: export `GOOGLE_TRANSLATE_API_KEY` if verifying a real Cloud API v2 key; otherwise use a bogus key to verify explicit 400/403 error reporting.

- **Open Engine tab and select Google Translate.** Run `$CTRL open popup --run-id "$RUN_ID"`, `$CTRL click --target popup --role tab --name "Engine" --run-id "$RUN_ID"`, and `$CTRL click --target popup --role radio --name "Google Translate" --run-id "$RUN_ID"`. The Google Translate panel renders with a `Free endpoint` badge, a masked API key field, `Save`, `Clear`, and `Test connection`.
- **Verify default storage state.** Run `$CTRL storage --run-id "$RUN_ID"`. `chrome.storage.sync.engineMode` is `"google"`, and `chrome.storage.local` has no Google API key stored.
- **Test free-endpoint connection.** Click `Test connection`. Run `$CTRL click --target popup --role button --name "Test connection" --run-id "$RUN_ID"` and `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/free-test.snapshot.txt"`. On a networked host, status confirms the free endpoint is reachable; in an offline environment, an explicit network error is shown with no silent fallback.
- **Save and verify device-local API key storage.** Fill a test key (or `$GOOGLE_TRANSLATE_API_KEY`), toggle visibility, and save. Run `$CTRL fill --target popup --label "Google Cloud API Key" --value "invalid-test-key" --run-id "$RUN_ID"`, `$CTRL click --target popup --role button --name "Save" --run-id "$RUN_ID"`, and `$CTRL storage --run-id "$RUN_ID"`. The badge updates to `Cloud API v2`, the key is present in `chrome.storage.local`, and the key is **absent** from `chrome.storage.sync`.
- **Verify explicit Cloud API v2 error on invalid key.** With `invalid-test-key` saved, run `$CTRL click --target popup --role button --name "Test connection" --run-id "$RUN_ID"` and capture `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/invalid-key.snapshot.txt"` and `$CTRL screenshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/invalid-key.png"`. An explicit error message appears (invalid key / 400 or 403) without falling back to the free endpoint.
- **Clear API key to return to free mode.** Run `$CTRL click --target popup --role button --name "Clear" --run-id "$RUN_ID"` and `$CTRL storage --run-id "$RUN_ID"`. The badge reverts to `Free endpoint` and the key is removed from `chrome.storage.local`.
- **Translate webpage selection with Auto detection.** Set `Source language` to `Auto` on the `Translation` tab, open the fixture page, select `#sample-en`, and click the trigger:
  - `$CTRL click --target popup --role tab --name "Translation" --run-id "$RUN_ID"`
  - `$CTRL select --target popup --label "Source language" --value "auto" --run-id "$RUN_ID"`
  - `$CTRL open fixture --run-id "$RUN_ID"`
  - `$CTRL select-text --selector "#sample-en" --run-id "$RUN_ID"`
  - `$CTRL click --target fixture --role button --name "Translate with TransMatrix" --run-id "$RUN_ID"`
  On a networked host, source language resolves to English without a Chrome AI download prompt, target rows populate in parallel, grammar/phrase-matching controls are unavailable (`reasonerAvailable: false`), and `$CTRL storage --run-id "$RUN_ID"` shows a `google:free` entry in `chrome.storage.session`.
- **Switch engines via the floating window dropdown.** Click the header engine badge, verify the 3-option menu opens (`Chrome Built-in`, `Local Mode`, `Google Translate`), press `Escape` to confirm the menu closes without dismissing the translation window, then re-open and select `Local Mode`. Run:
  - `$CTRL click --target fixture --role button --name "Engine:" --run-id "$RUN_ID"`
  - `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/engine-dropdown.snapshot.txt"`
  - `$CTRL press --target fixture --key Escape --run-id "$RUN_ID"`
  - `$CTRL click --target fixture --role button --name "Engine:" --run-id "$RUN_ID"`
  - `$CTRL click --target fixture --role menuitemradio --name "Local Mode" --run-id "$RUN_ID"`
  - `$CTRL storage --run-id "$RUN_ID"`
  `chrome.storage.sync.engineMode` updates directly to `"local"` and re-translates the active selection.
- **Proof.** Capture final snapshot and screenshot of the Google Translate window: `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/window.snapshot.txt"` and `$CTRL screenshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/google-translate/window.png"`.

## Gotchas

- **Never commit or print real API keys in evidence artifacts.** Redact `chrome.storage.local` output if testing with a real `GOOGLE_TRANSLATE_API_KEY`, or use `invalid-test-key` when verifying storage isolation and explicit error handling.
- **Free endpoint rate limits:** `translate.googleapis.com/translate_a/single` is undocumented and can return HTTP 429 under rapid repeated requests; if a 429 occurs, report it as an unmet external rate-limit precondition rather than weakening assertions.
- **No silent fallback:** In Google Translate mode, network errors, HTTP 403/400 invalid keys, and HTTP 429 rate limits must surface as explicit per-row or connection-test errors—never silently falling back to Chrome Built-in AI or from Cloud API v2 to the free endpoint.
- **Reasoner intentionally disabled:** Grammar explanations and cross-language phrase matching are disabled in Google Translate mode by design; do not treat `reasonerAvailable: false` as a defect.
- **Offline/sandboxed environments:** If the verification host blocks outbound HTTPS to `*.googleapis.com`, live free-endpoint translation cannot succeed; record the attempted command and blocked network precondition clearly, while still verifying popup UI, `chrome.storage.local` key isolation, inline engine dropdown, and explicit error surfacing.
