# Popup settings

Popup settings lets a user configure source language, 1 to 3 target languages, optional grammar explanations, translation engine mode, and read-aloud preferences from the extension toolbar popup with immediate `chrome.storage.local` persistence.

## Sub-features

- `popup-tabs` switches between `Translation`, `Engine`, and `Audio` panels via click or arrow keys.
- `popup-languages` changes the source language and enforces the 1-to-3 target language bounds with inline feedback.
- `popup-grammar-toggle` toggles grammar explanations and reveals the `Explanation language` selector.
- `popup-audio-prefs` changes Supertonic voice and reading speed and displays model installation status.
- `popup-ui-language` changes the header `Interface language` combobox (default `auto`) and relocalizes every popup string live.
- `popup-persist` persists all changes to `chrome.storage.local` across popup reloads.

## How to get to it (user POV)

- Click the TransMatrix extension icon in the Chrome toolbar to open `popup.html`.
- Inside the popup, click the `Translation`, `Engine`, or `Audio` tab buttons or press `ArrowRight` / `ArrowLeft` / `Home` / `End` while focus is on a tab.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- Default settings are active (`sourceLanguage: "auto"`, `targetLanguages: ["zh", "ja", "ko"]`, `grammarEnabled: false`).

- **Open popup.** Open the extension popup page. Run `$CTRL open popup --run-id "$RUN_ID"` and `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/initial.snapshot.txt"`. The `Translation` tab is `selected=true`, `Source language` is `"auto"`, and `Chinese`, `Japanese`, `Korean` are `pressed=true`.
- **Enforce 3-language maximum.** Try selecting a 4th target language. Run `$CTRL click --target popup --role button --name "French" --run-id "$RUN_ID"`. A status message reads `You can select up to 3 target languages.` and `French` stays `pressed=false`.
- **Change target languages.** Deselect `Korean` and select `French`. Run `$CTRL click --target popup --role button --name "Korean" --run-id "$RUN_ID"` and `$CTRL click --target popup --role button --name "French" --run-id "$RUN_ID"`. The status indicator briefly shows `Saved`, `Korean` is `pressed=false`, and `French` is `pressed=true`.
- **Change source language.** Set source language to English. Run `$CTRL select --target popup --label "Source language" --value "en" --run-id "$RUN_ID"`. `Source language` value becomes `"en"`.
- **Enable grammar explanations.** Toggle the grammar switch. Run `$CTRL click --target popup --selector "label.switch" --run-id "$RUN_ID"` (the native `role=switch` checkbox is visually hidden, so `--role switch` reports element-not-found). The `Explanation language` combobox appears; optionally pick one with `$CTRL select --target popup --label "Explanation language" --value "en" --run-id "$RUN_ID"`.
- **Inspect Audio tab.** Switch to `Audio`, check model status, and change voice and speed. Run `$CTRL click --target popup --role tab --name "Audio" --run-id "$RUN_ID"`, `$CTRL wait-for --target popup --text "Not installed" --run-id "$RUN_ID"`, `$CTRL select --target popup --label "Voice" --value "M1" --run-id "$RUN_ID"`, and `$CTRL select --target popup --label "Reading speed" --value "1.25" --run-id "$RUN_ID"`. The `Read aloud` section shows `Not installed` (a status pill verified via `wait-for` or screenshot, not `snapshot`), `Voice` set to `"M1"`, and `Reading speed` set to `"1.25"`.
- **Switch interface language.** Change the header `Interface language` combobox and verify live relocalization, then restore `"auto"`. Run `$CTRL select --target popup --label "Interface language" --value "ja" --run-id "$RUN_ID"`, `$CTRL wait-for --target popup --text "読み上げ" --run-id "$RUN_ID"`, and `$CTRL select --target popup --label "表示言語" --value "auto" --run-id "$RUN_ID"`.
- **Confirm persistence.** Reload the popup and verify storage. Run `$CTRL open popup --run-id "$RUN_ID"`, `$CTRL storage --run-id "$RUN_ID"`, `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/after-reload.snapshot.txt"`, and `$CTRL screenshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/popup.png"`. `$CTRL storage` (under `local`; `sync` is always `{}`) and the reloaded UI show `sourceLanguage: "en"`, `targetLanguages: ["zh", "ja", "fr"]`, `grammarEnabled: true`, `ttsVoice: "M1"`, `ttsSpeed: 1.25`, and `uiLanguage: "auto"`.

## Gotchas

- Trying to deselect the last remaining target language does not remove it; it displays `Select at least 1 target language.` and keeps the button pressed.
- The `Saved` status indicator clears back to idle after 1,600 ms. Always confirm persistence with `$CTRL storage` or a fresh `$CTRL open popup`.
- The `Audio` tab shows `Install` for the ~401 MB Supertonic 3 model from Hugging Face; do not click `Install` in offline or sandboxed verification runs.
- Changing `Interface language` immediately relocalizes all tab, button, and `<label>` text; reset it to `"auto"` (or `"en"`) using its localized label before running subsequent English `--name` / `--label` commands.
