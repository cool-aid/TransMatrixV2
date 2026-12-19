# TransMatrix verification map

This directory is the maintained source for verifying the user-facing behavior of TransMatrix. Read this index before driving the extension, then follow the matching feature file as the recipe.

## Baseline preconditions

- Build and launch an isolated verification instance with `.agents/skills/verify-transmatrix/scripts/control-transmatrix launch --run-id "$RUN_ID" --rebuild`.
- Export `CTRL=.agents/skills/verify-transmatrix/scripts/control-transmatrix` and `EVIDENCE=/tmp/transmatrix-verify-evidence/$RUN_ID`.
- Run `$CTRL doctor --run-id "$RUN_ID"` and confirm `ok: true` with active `extension_service_worker`, matching `build_matches_launch`, healthy `fixture_server`, and loaded `local_stub_models`.
- Never drive a Chromium profile or instance that was not started by this verification run.

## Driving conventions

- Start every recipe from a clean launched profile unless its preconditions specify prior setup (such as enabling Local Mode or Grammar explanations).
- Prefer ARIA roles, accessible names, and `<label>` text over CSS selectors or coordinates.
- Treat every command in the feature recipes as literal; substitute only `$RUN_ID`, `$EVIDENCE`, and the `stubApiUrl` returned by `launch`.
- Run popup interactions with `--target popup` and webpage/Shadow-DOM interactions with `--target fixture`.
- Verify storage mutations via `$CTRL storage --run-id "$RUN_ID"` or a fresh popup reload, not only transient status badges.
- Run `$CTRL cleanup --run-id "$RUN_ID"` after every run (pass or fail). Cleanup never deletes `$EVIDENCE`.

## Proof and skip reporting

- Capture both the user action and the resulting state, not only the final screen.
- UI proof includes a DOM/Shadow-DOM snapshot (`$CTRL snapshot --out ...`) and a PNG screenshot (`$CTRL screenshot --out ...`) with the `TransMatrix` identity visible.
- Side-effect proof includes `$CTRL storage` (for persisted settings or session cache) and/or `$CTRL stub-log` (for Local Mode HTTP requests).
- Record the feature ID and entry point used with every artifact.
- Report an unreachable path (such as Chrome Built-in AI on headless `Google Chrome for Testing` without downloaded on-device models, or native browser right-click context menu dispatch) with the attempted command and unmet precondition. Never report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order:

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with control-transmatrix` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Popup settings](./popup-settings.md) covers tab navigation, source/target language limits, grammar toggle, audio controls, and `chrome.storage.sync` persistence.
- [Local mode connection](./local-mode-connection.md) covers switching to Local Mode, localhost URL validation, model discovery, and `Test connection` diagnostics.
- [Google Translate](./google-translate.md) covers switching to Google Translate, optional device-local Cloud API v2 key management, `Test connection`, free-endpoint and Cloud API v2 translation, auto-detection fallback, explicit error surfacing, and the 3-engine inline dropdown.
- [Select and translate](./select-and-translate.md) covers selecting webpage text, clicking the Shadow DOM floating trigger, parallel multi-language streaming, copying a row, L2 session caching, and dismissal.
- [Grammar and phrase matching](./grammar-and-phrase-match.md) covers on-demand grammar explanations, collapsing/expanding the breakdown, and selection-triggered cross-language phrase highlighting.
- [Window interaction](./window-interaction.md) covers dragging the viewport-clamped window, inline engine switching, Japanese furigana ruby annotations, and 2,000-character truncation notices.
