# Popup settings

Popup settings lets a user configure source language, 1 to 3 target languages, optional grammar explanations, translation engine mode, and read-aloud preferences from the extension toolbar popup with immediate `chrome.storage.sync` persistence.

## Sub-features

- `popup-tabs` switches between `Translation`, `Engine`, and `Audio` panels via click or arrow keys.
- `popup-languages` changes the source language and enforces the 1-to-3 target language bounds with inline feedback.
- `popup-grammar-toggle` toggles grammar explanations and reveals the `Explanation language` selector.
- `popup-audio-prefs` changes Supertonic voice and reading speed and displays model installation status.
- `popup-persist` persists all changes to `chrome.storage.sync` across popup reloads.

## How to get to it (user POV)

- Click the TransMatrix extension icon in the Chrome toolbar to open `popup.html`.
- Inside the popup, click the `Translation`, `Engine`, or `Audio` tab buttons or press `ArrowRight` / `ArrowLeft` while focus is on a tab.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- Default settings are active (`sourceLanguage: "auto"`, `targetLanguages: ["zh", "ja", "ko"]`, `grammarEnabled: false`).

- **Open popup.** Open the extension popup page. Run `$CTRL open popup --run-id "$RUN_ID"` and `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/initial.snapshot.txt"`. The `Translation` tab is `selected=true`, `Source language` is `"auto"`, and `Chinese`, `Japanese`, `Korean` are `pressed=true`.
- **Enforce 3-language maximum.** Try selecting a 4th target language. Run `$CTRL click --target popup --role button --name "French" --run-id "$RUN_ID"`. A status message reads `You can select up to 3 target languages.` and `French` stays `pressed=false`.
- **Change target languages.** Deselect `Korean` and select `French`. Run `$CTRL click --target popup --role button --name "Korean" --run-id "$RUN_ID"` and `$CTRL click --target popup --role button --name "French" --run-id "$RUN_ID"`. The status indicator briefly shows `Saved`, `Korean` is `pressed=false`, and `French` is `pressed=true`.
- **Change source language.** Set source language to English. Run `$CTRL select --target popup --label "Source language" --value "en" --run-id "$RUN_ID"`. `Source language` value becomes `"en"`.
- **Enable grammar explanations.** Toggle the grammar switch. Run `$CTRL click --target popup --role switch --name "Grammar explanations" --run-id "$RUN_ID"`. The switch reports `checked=true` and the `Explanation language` combobox appears.
- **Inspect Audio tab.** Switch to `Audio` and change speed. Run `$CTRL click --target popup --role tab --name "Audio" --run-id "$RUN_ID"` and `$CTRL select --target popup --label "Reading speed" --value "1.25" --run-id "$RUN_ID"`. The `Read aloud` section shows `Not installed`, `Voice`, and `Reading speed` set to `"1.25"`.
- **Confirm persistence.** Reload the popup and verify storage. Run `$CTRL open popup --run-id "$RUN_ID"`, `$CTRL storage --run-id "$RUN_ID"`, `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/after-reload.snapshot.txt"`, and `$CTRL screenshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/popup-settings/popup.png"`. Both `chrome.storage.sync` and the reloaded UI show `sourceLanguage: "en"`, `targetLanguages: ["zh", "ja", "fr"]`, `grammarEnabled: true`, and `ttsSpeed: 1.25`.

## Gotchas

- Trying to deselect the last remaining target language does not remove it; it displays `Select at least 1 target language.` and keeps the button pressed.
- The `Saved` status indicator clears back to idle after 1,600 ms. Always confirm persistence with `$CTRL storage` or a fresh `$CTRL open popup`.
- The `Audio` tab shows `Install` for the ~263 MB Supertonic 3 model from Hugging Face; do not click `Install` in offline or sandboxed verification runs.
