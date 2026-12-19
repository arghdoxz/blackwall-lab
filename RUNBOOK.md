# Blackwall Lab runbook (Phase 01)

Offline numerical defence game. Nothing here touches a real system. Models only return one JSON decision, which is validated against enums.

## Requirements
- Windows 11, Node.js ≥ 22 (tested with 24.12.0, npm 11.6.2). The first install needs an internet connection; after that the lab runs offline.
- Optional: a local OpenAI-compatible model server such as Basalt-Ada at `http://127.0.0.1:8080/v1`. Without one, the rule defenders and the MOCK provider still work.

## Start
- Double-click `START-LAB.bat`. On first run it does `npm ci` and builds, then serves `http://127.0.0.1:5317/` and opens the browser. Paths with spaces work.
  - `START-LAB.bat --no-open` (or `BLACKWALL_NO_OPEN=1`) starts without opening a browser.
  - `BLACKWALL_PORT=NNNN` picks another port. If the port is busy, the server takes a free one and prints the URL.
- Manual start: `npm ci`, then `npm run build`, then `npm start`.
- To stop, press Ctrl+C in the window. If asked "Terminate batch job", answer N.

## Provider configuration
- The defaults are in `config/local.example.json`.
- For local overrides, copy it to `config/local.json`, which git ignores. Fields:
  - `baseUrl`
  - `model`
  - `timeoutMs` (default 120000)
  - `maxTokens` (200)
  - `temperature` (0.2)
  - `reasoningEffort` (`none` switches thinking off on Basalt)
- You can also set `BLACKWALL_PROVIDER_URL` or pass `--provider-url` on the CLI.
- Only loopback hosts are accepted (127.0.0.1, localhost, ::1). Cloud providers come in Phase 04 and are opt-in.
- If the provider test fails:
  1. Start Basalt yourself.
  2. Check `GET http://127.0.0.1:8080/v1/models`.
  3. Make the `model` value match the listed id.

## CLI (same engine as the UI)
```
npx blackwall provider-test                       # lists models + one synthetic decision
npx blackwall provider-test --mock-provider       # in-process fake server (MOCK)
npx blackwall run --seed 42 --defender adaptive   # none|playbook|adaptive|model; --incident-at 5; --out runs/x.json
npx blackwall compare --seed 42 --defenders none,playbook,adaptive,model
npx blackwall replay runs/<record>.json           # recomputes from recorded decisions, no provider; exit 1 on hash mismatch
```
Run records are saved under `runs/`, which git ignores.

## Tests
- `npm test`: vitest for core, providers and server. The tests use fake servers only and never contact Basalt.
- `npm run typecheck`
- `npm run build`: builds the web UI and typechecks.

## UI walkthrough
1. Click **Test provider**. It shows the model id the server actually returned, and whether the decision was valid and labelled live.
2. Choose seed 42 and a defender, then click **Start**. Normal work runs, and the job counts rise.
3. Click **Begin incident**, then **Step** or **Run to end**. While the model thinks, the UI shows "waiting for model… Ns" and stays usable. **Stop** cancels the request and freezes the world. **Retry** re-asks after a missed decision.
4. Click an action in the decision timeline to see a before/after summary. Use **Defender view / Observer view** to switch between what the defender may see and the ground truth.
5. The compare table shows the latest completed run for each defender, labelled RULES, LIVE or MOCK. MOCK never counts as live inference.
