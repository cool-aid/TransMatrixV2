# Local mode connection

Local mode connection lets a user switch TransMatrix from Chrome Built-in AI to a local OpenAI-compatible server (such as LM Studio), rejects non-localhost URLs, lists loaded models through the background service worker, and verifies connectivity via `Test connection`.

## Sub-features

- `local-mode-select` switches the translation engine radio to `Local Mode`.
- `local-setup-popover` toggles the `Local server setup` instructions popover for LM Studio, Ollama, and llama.cpp.
- `local-url-reject` rejects remote/non-localhost URLs with an inline error and refuses to save them.
- `local-url-save` accepts `http://127.0.0.1:<port>/v1` or `http://localhost:<port>/v1` and auto-populates loaded models.
- `local-test-conn` runs `Test connection` through `background.ts` and reports the loaded model ready.

## How to get to it (user POV)

- Open the TransMatrix toolbar popup, choose the `Engine` tab, and select `Local Mode`.

## Driving it with control-transmatrix

Preconditions:

- `$CTRL doctor --run-id "$RUN_ID"` exits `0` and reports a non-null `stubApiUrl` (for example `http://127.0.0.1:<port>/v1`).
- Save `STUB_URL` from the `launch` or `doctor` JSON output.

- **Open Engine tab.** Navigate to the popup and click `Engine`. Run `$CTRL open popup --run-id "$RUN_ID"` and `$CTRL click --target popup --role tab --name "Engine" --run-id "$RUN_ID"`. The `Translation engine` radiogroup appears with `Chrome Built-in` checked.
- **Switch to Local Mode.** Select the Local Mode radio. Run `$CTRL click --target popup --role radio --name "Local Mode" --run-id "$RUN_ID"`. The `Local mode configuration` panel expands with `Local server setup instructions`, `Local Server URL`, `Loaded Model`, `Refresh`, and `Test connection`.
- **Inspect setup instructions popover.** Open and dismiss the setup popover. Run `$CTRL click --target popup --role button --name "Local server setup instructions" --run-id "$RUN_ID"`, `$CTRL wait-for --target popup --text "OLLAMA_ORIGINS" --run-id "$RUN_ID"`, and `$CTRL press --target popup --key Escape --run-id "$RUN_ID"`.
- **Reject non-localhost URL.** Enter an external URL. Run `$CTRL fill --target popup --label "Local Server URL" --value "https://api.example.com/v1" --run-id "$RUN_ID"`. An alert appears reading `Server address must use localhost or 127.0.0.1`, and both `Refresh` and `Loaded Model` become disabled (while `Test connection` stays enabled).
- **Configure local server URL and model.** Enter `$STUB_URL` and choose the stub model in `Loaded Model`. Run `$CTRL fill --target popup --label "Local Server URL" --value "$STUB_URL" --run-id "$RUN_ID"`, `$CTRL wait-for --target popup --text "qwen3.5-4b-verify" --run-id "$RUN_ID"`, and `$CTRL select --target popup --label "Loaded Model" --value "qwen3.5-4b-verify" --run-id "$RUN_ID"`. The `Loaded Model` combobox value is `"qwen3.5-4b-verify"`.
- **Test connection.** Click `Test connection`. Run `$CTRL click --target popup --role button --name "Test connection" --run-id "$RUN_ID"` and `$CTRL wait-for --target popup --text "Connected" --run-id "$RUN_ID"`. A status message reads `Connected — qwen3.5-4b-verify is loaded and ready.`.
- **Proof.** Capture snapshot, screenshot, storage, and stub log. Run `$CTRL snapshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/local-mode/connected.snapshot.txt"`, `$CTRL screenshot --target popup --run-id "$RUN_ID" --out "$EVIDENCE/local-mode/connected.png"`, `$CTRL storage --run-id "$RUN_ID"`, and `$CTRL stub-log --run-id "$RUN_ID"`. Storage records `engineMode: "local"`, `localServerUrl: "$STUB_URL"`, `localModel: "qwen3.5-4b-verify"`, and `stub-log` contains `GET /v1/models`.

## Gotchas

- `Local Server URL` validation rejects any host other than `localhost` or `127.0.0.1` (including LAN IPs like `192.168.x.x`, IPv6 `[::1]`, embedded credentials, query strings, and hash fragments); HTTP redirect rejection (`redirect: 'error'`) and the 5,000 ms connect timeout are enforced at fetch time in `listLocalModels`.
- Immediately after switching to Local Mode, the popup probes `http://localhost:1234/v1`. If LM Studio is already running on the host, it auto-selects LM Studio's loaded model; explicitly selecting `qwen3.5-4b-verify` in `Loaded Model` after changing `Local Server URL` ensures `Test connection` tests the stub model.
- To verify against a real LM Studio instance instead of the stub, launch with `--no-stub` and fill `http://localhost:1234/v1`.
