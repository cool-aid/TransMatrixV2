---
name: verify-transmatrix
description: "Verify the TransMatrix Chrome MV3 extension end to end in an isolated Chromium instance — driving the toolbar popup settings, Shadow DOM floating trigger, multi-language translation window, phrase matching, grammar explanations, and local-mode HTTP proxy. Use whenever you need to prove UI or extension behavior against the real built extension."
---

# Verify TransMatrix

TransMatrix is a Chrome Manifest V3 extension built with WXT and Preact (`.output/chrome-mv3/`). Its primary user surfaces are:

1. **Extension Popup** (`chrome-extension://<id>/popup.html`) — 3-tab settings UI (`Translation`, `Engine`, `Audio`) persisted to `chrome.storage.local`.
2. **Content Script Overlay** (`<transmatrix-ui>` Shadow DOM on any webpage) — floating trigger on text selection, draggable viewport-clamped translation window, cross-language phrase matching, Japanese furigana (`<ruby>`), copy button, read-aloud button, and on-demand grammar explanations.
3. **Background Service Worker** (`background.js`) — context menu (`Translate with TransMatrix`, falling back to standalone `translator.html` on PDFs/restricted pages), local OpenAI-compatible HTTP streaming proxy, `chrome.storage.session` L2 cache, and offscreen Supertonic TTS coordination.

All commands below use the bundled executable helper:

```bash
CTRL=.agents/skills/verify-transmatrix/scripts/control-transmatrix
```

Read [`features/README.md`](./features/README.md) before driving a feature. The feature map is the maintained source of user journeys, entry points, and gotchas.

## Launch

Build (if needed) and start an isolated verification instance with a unique `--run-id`:

```bash
RUN_ID="run-$(date +%s)"
$CTRL launch --run-id "$RUN_ID" --rebuild
```

What `launch` does from a clean slate:
- Runs `npm run build` (when `--rebuild` is passed or `.output/chrome-mv3/manifest.json` is missing).
- Starts a disposable local HTTP server (`fixture-server.mjs`) on an ephemeral `127.0.0.1` port serving `/fixture.html` (English, Japanese, Chinese, and >2,000-char test text) and a deterministic OpenAI-compatible SSE stub at `/v1/models` and `/v1/chat/completions` (logging every `/v1/*` request to `<run-dir>/stub-requests.jsonl`). Pass `--no-stub` to test against an external LM Studio server instead.
- Launches Playwright's bundled `Google Chrome for Testing` (`--headless=new` by default; pass `--headed` to view the window) with a disposable `--user-data-dir=/tmp/transmatrix-verify-$RUN_ID/profile`, `--remote-debugging-port=0`, and `--load-extension=.output/chrome-mv3`.
- **Ready condition:** exits `0` only after Chromium writes `DevToolsActivePort`, the TransMatrix MV3 `background.js` service worker registers in CDP `/json/list`, and the fixture server responds `200 OK` on `/health`.
- Prints JSON with `extensionId`, `popupUrl`, `fixtureUrl`, `stubApiUrl`, and `evidenceDir` (default `/tmp/transmatrix-verify-evidence/$RUN_ID`).

**Isolation:** Each `--run-id` gets its own `--user-data-dir`, ephemeral CDP port, ephemeral HTTP port, and state file (`/tmp/transmatrix-verify-$RUN_ID/state.json`). Concurrent runs do not collide and never touch the user's real Chrome profile.

**Teardown:** Always run `$CTRL cleanup --run-id "$RUN_ID"` when finished (including after failed runs).

## Doctor

Run this read-only check before driving or whenever anything looks off:

```bash
$CTRL doctor --run-id "$RUN_ID"
```

Checks performed (read-only):
- Recorded `chromePid` and `serverPid` are alive.
- CDP `/json/version` responds on this run's port.
- TransMatrix service worker (`chrome-extension://<id>/background.js`) is active.
- On-disk `.output/chrome-mv3/manifest.json` SHA-256 matches the launched build (flags stale builds).
- Fixture server `/health` and stub `/v1/models` return `200 OK`.

Exits `0` only when every check passes. Do not drive an instance that fails `doctor` or was not started by your run.

## Drive

`control-transmatrix` drives both the popup (`--target popup`) and the host webpage + `<transmatrix-ui>` Shadow DOM (`--target fixture`) over CDP, piercing the ShadowRoot automatically. Prefer ARIA roles and accessible names from the extension components:

- **Open pages:**
  - `$CTRL open popup --run-id "$RUN_ID"`
  - `$CTRL open fixture --run-id "$RUN_ID"`
- **Popup tabs & controls (`--target popup`):**
  - Tabs: `--role tab --name "Translation" | "Engine" | "Audio"`
  - Interface language: `$CTRL select --target popup --label "Interface language" --value "ja"`
  - Source language: `$CTRL select --target popup --label "Source language" --value "en"`
  - Target language tiles (1–3): `$CTRL click --target popup --role button --name "Japanese"`
  - Grammar toggle: `$CTRL click --target popup --selector "label.switch"` (the underlying `role="switch"` input has `opacity: 0`, so `--role switch` fails visibility checks); once enabled, select `$CTRL select --target popup --label "Explanation language" --value "en"`
  - Engine mode: `$CTRL click --target popup --role radio --name "Local Mode"`
  - Local server setup popover: `$CTRL click --target popup --role button --name "Local server setup instructions"`
  - Local server URL: `$CTRL fill --target popup --label "Local Server URL" --value "<stubApiUrl>"`
  - Connection test: `$CTRL click --target popup --role button --name "Test connection"`
  - Audio controls: `Voice` (`--label "Voice"`), `Reading speed` (`--label "Reading speed"`), `Install Supertonic 3 model` (`--role button`).
- **Content script & Shadow DOM (`--target fixture`):**
  - Select text on fixture page: `$CTRL select-text --selector "#sample-en" --run-id "$RUN_ID"`
  - Click floating trigger: `$CTRL click --target fixture --role button --name "Translate with TransMatrix"`
  - Wait for output: `$CTRL wait-for --target fixture --text "敏捷的棕色狐狸" --run-id "$RUN_ID"`
  - Copy row: `$CTRL click --target fixture --role button --name "Copy Chinese translation"`
  - Explain grammar: `$CTRL click --target fixture --role button --name "Explain grammar for English"`
  - Select phrase inside translation window for cross-language matching: `$CTRL select-text --in-window --selector ".tm-source-text" --text "quick brown fox" --run-id "$RUN_ID"`
  - Drag window header: `$CTRL drag --from-testid tm-window-header --dx 120 --dy 60 --run-id "$RUN_ID"`
  - Dismiss: `$CTRL press --target fixture --key Escape`, `$CTRL click --target fixture --role button --name "Close translation window"`, or `$CTRL click --target fixture --selector "#outside-area"`.
- **Inspect state & side effects:**
  - `$CTRL snapshot --target popup|fixture --out <file> --run-id "$RUN_ID"`
  - `$CTRL screenshot --target popup|fixture --out <file> --run-id "$RUN_ID"`
  - `$CTRL storage --run-id "$RUN_ID"` (reads `chrome.storage.sync`, `local`, and `session`; TransMatrix settings live in `local`)
  - `$CTRL stub-log --run-id "$RUN_ID"` (reads recorded `/v1/*` requests to prove network calls or L2 cache hits)

See [`features/`](./features/README.md) for complete step-by-step recipes per feature.

## Evidence

Store all proof artifacts under the run's evidence directory (`/tmp/transmatrix-verify-evidence/$RUN_ID/<feature-id>/`, or the custom `--evidence-dir` passed to `launch`).

Proof standards:
- **Real user path:** Drive real clicks, selections, and keyboard events through the loaded MV3 extension. Never mutate `chrome.storage` directly to simulate user input.
- **Action + resulting state:** Capture both the trigger/action output and the resulting DOM/Shadow-DOM snapshot + PNG screenshot showing the `TransMatrix` identity.
- **Side effects:** Verify persistence with `$CTRL storage` (or a fresh popup reload) and verify local-engine network calls or L2 session-cache hits with `$CTRL stub-log`.
- **Boundary-only mocking:** The local OpenAI stub sits behind TransMatrix's real production HTTP boundary (`http://127.0.0.1:<port>/v1`) called by `entrypoints/background.ts`. Do not mock internal extension functions during verification.
- **Chrome Built-in AI caveat:** Headless `Google Chrome for Testing` does not ship downloaded on-device Gemini Nano / Chrome Translator packs. Verify Local Mode end-to-end against the stub (or real LM Studio with `--no-stub`), and report Chrome Built-in AI pack tests as skipped with the unmet browser precondition if `Translator`/`LanguageModel` APIs are unavailable.

## Cleanup

Tear down the exact processes and disposable profile created by this run:

```bash
$CTRL cleanup --run-id "$RUN_ID"
```

- Sends `SIGTERM` (escalating to `SIGKILL` after 4s) **only** to `chromePid` and `serverPid` recorded in `/tmp/transmatrix-verify-$RUN_ID/state.json`. Never kills Chromium or Node by process name.
- Removes `/tmp/transmatrix-verify-$RUN_ID` (profile, state, server logs).
- **Preserves evidence:** `/tmp/transmatrix-verify-evidence/$RUN_ID` is never deleted by `cleanup`. Confirm your proof files still exist after cleanup.

## Helpers

Both helpers are executable and live in `.agents/skills/verify-transmatrix/scripts/`:

- **`scripts/control-transmatrix`** — Main Node 22+ CLI (`launch`, `doctor`, `open`, `snapshot`, `screenshot`, `click`, `fill`, `select`, `select-text`, `press`, `drag`, `wait-for`, `storage`, `stub-log`, `cleanup`). Requires no external npm packages. Override the browser binary with `TRANSMATRIX_CHROME_BIN` if Playwright's Chromium cache is not present.
- **`scripts/fixture-server.mjs`** — Spawned automatically by `control-transmatrix launch`; serves `/health`, `/fixture.html`, `/v1/models`, and `/v1/chat/completions` (SSE). Can also be run standalone for debugging:
  ```bash
  .agents/skills/verify-transmatrix/scripts/fixture-server.mjs --port 4321 --log /tmp/stub.jsonl
  ```
