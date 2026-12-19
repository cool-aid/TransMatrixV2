# Window interaction

Window interaction lets a user drag the translation window within viewport bounds, switch translation engines inline via the header badge, view automatic Japanese furigana ruby annotations on kanji text, and see a truncation notice when selecting more than 2,000 characters.

## Sub-features

- `window-drag` repositions the translation dialog by dragging its header while keeping it clamped to the viewport.
- `window-engine-switch` clicks the header engine badge to open a compact 3-engine dropdown (`Chrome Built-in`, `Local Mode`, `Google Translate`), dismisses it with `Escape` or an outside click, and switches directly to the chosen engine while persisting the change.
- `window-furigana` renders `<ruby>` / `<rt>` furigana readings on Japanese kanji text via the bundled Kuromoji dictionary.
- `window-truncation` caps selections longer than 2,000 characters and displays a truncation notice.

## How to get to it (user POV)

- Drag the header bar of the open translation window to move it.
- Click the engine badge button (`Local · <model>`, `Chrome Built-in`, or `Google Translate`) in the window header to open the inline engine dropdown.
- Translate Japanese kanji text (or translate into Japanese) to see furigana annotations.
- Select more than 2,000 characters on a webpage and click `Translate with TransMatrix`.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- Local Mode is connected to `$STUB_URL` and the translation window is open on `#sample-en` with Japanese (`ja`) included in target languages.

- **Drag window header.** Drag the header by `(+120, +60)` pixels. Run `$CTRL drag --from-testid tm-window-header --dx 120 --dy 60 --run-id "$RUN_ID"`. JSON output shows `after.left` and `after.top` shifted from `before` and remaining within the `1280x900` viewport.
- **Verify truncation notice.** Dismiss the current window, select the >2,000-char paragraph, and translate. Run `$CTRL press --target fixture --key Escape --run-id "$RUN_ID"`, `$CTRL select-text --selector "#sample-long" --run-id "$RUN_ID"`, `$CTRL click --target fixture --role button --name "Translate with TransMatrix" --run-id "$RUN_ID"`, and `$CTRL wait-for --target fixture --text "2,000" --run-id "$RUN_ID"`. A status notice informs the user that the selection was truncated to 2,000 characters.
- **Switch engine inline.** Click the header engine badge to open the dropdown, press `Escape` to verify it closes without dismissing the window, then re-open and choose `Chrome Built-in`. Run `$CTRL click --target fixture --role button --name "Engine:" --run-id "$RUN_ID"`, `$CTRL press --target fixture --key Escape --run-id "$RUN_ID"`, `$CTRL click --target fixture --role button --name "Engine:" --run-id "$RUN_ID"`, `$CTRL click --target fixture --role menuitemradio --name "Chrome Built-in" --run-id "$RUN_ID"`, and `$CTRL storage --run-id "$RUN_ID"`. The header badge switches to `Chrome Built-in` and `chrome.storage.sync.engineMode` updates to `"chrome"`.
- **Proof.** Capture snapshot and screenshot after dragging and truncation. Run `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/window-interaction/state.snapshot.txt"` and `$CTRL screenshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/window-interaction/state.png"`.

## Gotchas

- Dragging by clicking a button inside the header (the engine badge or `×` close button) intentionally does not start a drag.
- Clicking the engine badge immediately persists the switched `engineMode` to `chrome.storage.sync` and re-runs the current translation; switch it back to Local Mode if subsequent features rely on the stub.
- Furigana tokenization loads Kuromoji dictionary files from `.output/chrome-mv3/kuromoji-dict/` asynchronously; allow ~500 ms after Japanese text renders for `<ruby>` elements to appear.
