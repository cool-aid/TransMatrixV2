# Grammar and phrase matching

Grammar and phrase matching lets a user request an on-demand grammar breakdown for the original text (when enabled in settings) and highlight any phrase inside a translation row to highlight its corresponding match across all other rows.

## Sub-features

- `grammar-explain` clicks `Explain grammar` on the original text row and renders grammar points with 2–3 examples.
- `grammar-collapse` collapses and re-expands the grammar breakdown with `Hide grammar` / `Show grammar`.
- `phrase-match` selects a phrase inside the translation window and highlights verified matching spans across rows.

## How to get to it (user POV)

- Enable `Grammar explanations` in the popup (`Translation` tab), translate text, then click `Explain grammar` under the `Original` row.
- Drag-select any word or phrase inside the `Original` or any target language row in the open translation window to trigger cross-language phrase matching.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0`.
- Local Mode is connected to `$STUB_URL` and `Grammar explanations` is enabled (`grammarEnabled: true` in popup `Translation` tab).
- Translation window is open on `#sample-en` with completed translations (`select-and-translate` completed).

- **Request grammar explanation.** Click `Explain grammar for English`. Run `$CTRL click --target fixture --role button --name "Explain grammar for English" --run-id "$RUN_ID"` and `$CTRL wait-for --target fixture --text "Present simple action verb" --run-id "$RUN_ID"`. The grammar panel renders `Present simple action verb` with example sentences.
- **Toggle grammar collapse.** Collapse and re-expand the panel so the breakdown is visible for the proof screenshot. Run `$CTRL click --target fixture --role button --name "Hide grammar" --run-id "$RUN_ID"`, `$CTRL wait-for --target fixture --text "Show grammar" --run-id "$RUN_ID"`, `$CTRL click --target fixture --role button --name "Show grammar" --run-id "$RUN_ID"`, and `$CTRL wait-for --target fixture --text "Present simple action verb" --run-id "$RUN_ID"`.
- **Trigger phrase match.** Select a phrase inside the source row of the open dialog. Run `$CTRL select-text --in-window --selector ".tm-source-text" --text "quick brown fox" --run-id "$RUN_ID"`, then confirm completion by polling `$CTRL stub-log` for the `phrase_match` entry (a `wait-for --text "quick brown fox"` is a no-op because the text is already on screen). `$CTRL snapshot` lists the matched spans on its `HIGHLIGHTED_PHRASES:` line. `$CTRL stub-log --run-id "$RUN_ID"` records a `POST /v1/chat/completions` entry with `schemaName: "phrase_match"` and highlighted `.tm-aligned-phrase[data-highlighted="true"]` spans appear across rows.
- **Proof.** Save snapshot and screenshot. Run `$CTRL snapshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/grammar-and-phrase-match/result.snapshot.txt"` and `$CTRL screenshot --target fixture --run-id "$RUN_ID" --out "$EVIDENCE/grammar-and-phrase-match/result.png"`. The screenshot shows the expanded `Grammar breakdown`, and `HIGHLIGHTED_PHRASES` in the snapshot contains **at least 2 spans** (the selected source phrase plus at least one verified target-row match; a single span only reflects the optimistic source highlight before the model responds).

## Gotchas

- `Explain grammar` is hidden by default until `Grammar explanations` is switched on in the popup, a reasoning engine is available (`reasonerAvailable: true`), and the source language has resolved.
- If the local server returns `<think>…</think>` blocks before the JSON grammar or phrase-match payload, TransMatrix strips them and shows `Thinking…` while streaming; the stub emits a `<think>` block to exercise this path.
- Phrase matching requires `reasonerAvailable: true`; every matched span is verified against its row text (exact first, then tolerant case/whitespace/punctuation and bounded fuzzy matching); unverified rows are skipped, and if no other row verifies the whole match is dropped. At least one completed target row is required. The stub's `phrase_match` reply parses the production prompt's `<rowKey> [<Language (code)>]: "<text>"` lines.
