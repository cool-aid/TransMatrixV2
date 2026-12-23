# Select and translate

Select and translate lets a user highlight text on any webpage, click the Shadow DOM floating trigger, view parallel streaming translations in the target languages, copy a translation row, reuse cached results on repeat selection, and dismiss the window.

## Sub-features

- `translate-trigger` shows the `Translate with TransMatrix` floating button when webpage text is selected.
- `translate-parallel` streams translations for all configured target languages inside the `TransMatrix translation` dialog.
- `translate-copy` copies a row's translation and toggles the button's visible text from `Copy` to `Copied` (its `aria-label` remains `Copy <Language> translation`).
- `translate-cache` serves repeat selections from the in-page L1 cache and, after a page reload, from the `chrome.storage.session` L2 cache without issuing new `/v1/chat/completions` requests (Local Mode still probes `GET /v1/models` before cache lookup).
- `translate-dismiss` closes the window on `Esc`, clicking `×` (`Close translation window`), or clicking outside the window.

## How to get to it (user POV)

- Select text on any webpage (including inside iframes and `<input>`/`<textarea>` controls) and click the floating TransMatrix icon (`Translate with TransMatrix`).
- Or select text, right-click, and choose `Translate with TransMatrix` from the browser context menu (native OS context menu; not directly drivable via CDP). On tabs that cannot host content scripts (such as `file://` PDFs or restricted browser pages), the context menu falls back to a standalone `translator.html` popup window.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- Local Mode is configured and connected to `$STUB_URL` (complete `local-mode-connection` first), with `sourceLanguage: "en"` selected in the popup `Translation` tab and `targetLanguages: ["zh", "ja", "ko"]`.

- **Open fixture page.** Load the test page and confirm Shadow DOM mount. Run `$CTRL open fixture --run-id "$RUN_ID"`. Output reports `ok: true` and `<transmatrix-ui>` is attached.
- **Select webpage text.** Highlight the English sample paragraph. Run `$CTRL select-text --selector "#sample-en" --run-id "$RUN_ID"` and `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/select-and-translate/trigger.snapshot.txt"`. `[shadow] button "Translate with TransMatrix"` appears.
- **Trigger translation.** Click the floating trigger. Run `$CTRL click --target fixture --role button --name "Translate with TransMatrix" --run-id "$RUN_ID"` and `$CTRL wait-for --target fixture --text "敏捷的棕色狐狸" --run-id "$RUN_ID"`. The `TransMatrix translation` dialog opens with `Original text`, and one translation row per configured target language (for example `Chinese translation`, `Japanese translation`, `Korean translation`) populated.
- **Capture translation proof.** Save snapshot, screenshot, and initial stub log count. Run `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/select-and-translate/window.snapshot.txt"`, `$CTRL screenshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/select-and-translate/window.png"`, and `$CTRL stub-log --run-id "$RUN_ID"`. `stub-log` shows `POST /v1/chat/completions` calls for the target languages.
- **Copy a translation row.** Click `Copy Chinese translation`. Run `$CTRL click --target fixture --role button --name "Copy Chinese translation" --run-id "$RUN_ID"` and `$CTRL wait-for --target fixture --text "Copied" --run-id "$RUN_ID"`. The button text changes to `Copied`.
- **Dismiss with Escape.** Press `Escape`. Run `$CTRL press --target fixture --key Escape --run-id "$RUN_ID"`. The `TransMatrix translation` dialog is no longer present in `$CTRL snapshot --target fixture --run-id "$RUN_ID"`.
- **Verify session cache hit.** Reload the page first (this clears the in-page L1 cache so the background `chrome.storage.session` L2 cache is what answers), then re-select `#sample-en` and click `Translate with TransMatrix` again. Run `$CTRL open fixture --run-id "$RUN_ID"`, `$CTRL select-text --selector "#sample-en" --run-id "$RUN_ID"`, `$CTRL click --target fixture --role button --name "Translate with TransMatrix" --run-id "$RUN_ID"`, `$CTRL wait-for --target fixture --text "敏捷的棕色狐狸" --run-id "$RUN_ID"`, and `$CTRL stub-log --run-id "$RUN_ID"`. The translation appears immediately and `stub-log` has **no** new `POST /v1/chat/completions` entries compared to the first translation (a `GET /v1/models` probe is still expected).
- **Dismiss via close button and outside click.** Click the header close button (`$CTRL click --target fixture --role button --name "Close translation window" --run-id "$RUN_ID"`), re-open on `#sample-en`, then click outside the dialog (`$CTRL click --target fixture --selector "#outside-area" --run-id "$RUN_ID"`). In both cases the dialog closes cleanly and disappears from `$CTRL snapshot --target fixture --run-id "$RUN_ID"`.

## Gotchas

- If `sourceLanguage` is left on `Auto Detect` (`"auto"`) in headless `Google Chrome for Testing`, Chrome's built-in `LanguageDetector` model is not downloaded and rows stall at `Translating…`. Set `Source language` to an explicit language (e.g. `en`) in the popup before running headless Local Mode translations.
- If `engineMode` is still `chrome` in headless `Google Chrome for Testing`, Chrome's built-in `Translator` API is unavailable and rows show an error instead of translations. Configure Local Mode first or report Chrome Built-in AI as skipped due to unmet browser precondition.
- The `Copied` button label resets to `Copy` after 1,600 ms.
- Browser native right-click context menus cannot be clicked via CDP; report the context-menu entry point as skipped when verifying headlessly rather than claiming it was covered by the floating trigger.
