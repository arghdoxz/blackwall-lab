# Blackwall Lab runbook (Phase 03)

Offline numerical defence game. Nothing here touches a real system. Models only return one JSON decision, which is validated against enums.

## Requirements
- Windows 11, Node.js ≥ 22 (tested with 26.15.1, npm 11.21.3). The isolation fixture needs a Node with `--allow-net` in its permission model (Node 26 has it); on older Node it shows as blocked and everything else works. The first install needs an internet connection; after that the lab runs offline.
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
npx blackwall replay runs/<record>.json --until-tick 15   # verify a prefix
npx blackwall org --seed 7 --size 50 --template finance   # print a generated org summary + orgHash
npx blackwall run --seed 42 --defender adaptive --org generated --org-seed 3 --size 50 --template finance
npx blackwall fixture                             # isolation probe + routines; exit 0 passed, 2 blocked, 1 failed
npx tsx tools/bench-org.ts                        # size / time / prompt benchmark
```
Org options: `--org first-contact|generated`, `--org-seed N`, `--size 12..1000` (presets 12/50/200), `--template finance|healthcare-admin|manufacturing|software`.

## Opposition episodes and fixed traces

```powershell
npx blackwall episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive
npx blackwall run --seed 41 --scenario adaptive-duel --defender none --out runs/duel.json
npx blackwall trace runs/duel.json --out runs/duel-trace.json
npx blackwall compare --seed 41 --scenario adaptive-duel --trace runs/duel-trace.json --defenders none,adaptive
```

Omit opposition options for the legacy First Contact run. Choose scenario presets with `--scenario` and override them using `--difficulty easy|normal|hard|progressive`, `--opponent scripted|random|adaptive`, or `--coordinated` to require a shared budget. Add `--json` to `episodes` for machine-readable outcomes. Reuse the same scenario, seed, organization, difficulty, coordination, and incident tick to compare defenders against an extracted trace. Adaptive matches can produce different choices as each actor receives feedback.

## Saves, data and import
- Saves are stored in SQLite at `data/blackwall.sqlite` (git-ignored). Set `BLACKWALL_DATA_DIR` to use another folder. To reset all saves, stop the server and delete that file.
- Loading a save replays the record and verifies its hash, so a loaded run can continue.
- A branch replays the parent up to a tick with no model calls, then continues with the chosen defender as a new run.
- Import accepts JSON run records up to 8 MiB and replays them fully. A mismatch is rejected with 400. Accepted imports are labelled "imported (unverified telemetry)", because their latency, token and source labels cannot be proven.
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
5. **Organization:** pick First Contact or Generated (size, template and org seed) before you click Start. The Organization panel shows departments, staff on shift, jobs, assets and traffic, plus a dependency trace. The activity feed shows normal work before the incident begins.
6. **Saves panel:** Save run, Load (also after a restart), Branch from tick N with a defender, Export (download) and Import a .json record. The **Isolation fixture** panel shows whether the sandbox is supported and runs the validation.
7. The compare table shows the latest completed run for each defender, labelled RULES, LIVE or MOCK. MOCK never counts as live inference.
8. For an opposition smoke test, select **Compound storm** and **Adaptive rules**, click **Start**, step once, then click **Begin incident** and **Run to end**. Select **Observer view** to see the shared budget, actor outcomes, and played cards. Switch to **Defender view** to check that the opposition panel disappears.
