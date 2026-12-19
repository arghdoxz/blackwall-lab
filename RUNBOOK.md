# Blackwall Lab runbook (Phase 04)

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
- The default `provider` entry accepts loopback hosts only (127.0.0.1, localhost, ::1). Use **Session provider settings** for an additional loopback route or an opt-in HTTPS provider. Preview the destination and synthetic inputs, enter a session API key if required, and activate the route. Choose the route for the intended role in **Defender harness**. Remote runs require a positive spend ceiling. Provider keys and consent expire when the app stops.
- Enter input/output prices in USD millionths per million tokens. The cap uses configured prices and reported token usage, with a conservative reservation for each attempt and when usage is unavailable. Actual provider billing follows the provider's account and pricing. For a free local provider set both prices to zero.
- CLI routes use a JSON array passed to `--routes-file`; each entry takes `id`, `kind` (`compatible`, `openai`, or `anthropic`), `model`, and `baseUrl` for compatible routes. Remote routes also need `inputMicrosPerMillion` and `outputMicrosPerMillion`. Use `npm.cmd run blackwall -- provider-preview --routes-file PATH` to inspect destinations and synthetic inputs. Supply the session environment variable `BLACKWALL_KEY_<ROUTE_ID>` (uppercase with hyphens changed to underscores), then pass `--allow-remote --max-spend-micros N` explicitly when running. Keep keys outside the JSON. Compatible gateways can choose `compatibleOutputLimit` of `max_tokens` or `max_completion_tokens`.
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

Omit opposition options for the legacy First Contact run. Choose scenario presets with `--scenario` and override them using `--difficulty easy|normal|hard|progressive`, `--opponent scripted|random|adaptive|model`, or `--coordinated` to require a shared budget. Use `run` or `compare` for a model opponent. Add `--json` to `episodes` for machine-readable outcomes. Reuse the same scenario, seed, organization, difficulty, coordination, and incident tick to compare defenders against an extracted trace. Interactive matches can diverge as actors receive feedback.

## Defender harness and lesson experiments

```powershell
npm.cmd run blackwall -- run --seed 41 --scenario adaptive-duel --defender specialists --opponent model --mock-provider --visibility sensors --out runs/phase04-mock.json
npm.cmd run blackwall -- roles runs/phase04-mock.json --tick 6 --view observer
npm.cmd run blackwall -- transitions runs/phase04-mock.json --out runs/phase04-transitions.json
npm.cmd run blackwall -- replay runs/phase04-mock.json --until-tick 12
```

- **Specialists** shares a model between an analyst and coordinator by default. **Multi-provider** requires distinct route IDs. **Hybrid** allows the adaptive rules to make a legal non-wait choice and routes other decisions to a model. The role audit shows which one acted. The server schedules one inference at a time across all runs by default.
- **Current** sends current inventory and evidence without existing history or retrieval. **Sensors** sends observed changes and limited episode memory. **Investigation** starts with partial inventory and reveals assets through observations and inspection. **Debug** is local and unranked. Browser **Run to end** pauses if defender inference misses. Use **Retry** on that tick or **Step** to move on.
- In **Lesson experiments**, validate `restrict` → `release` for `integrity`. The paired training control retains containment after restoration and the candidate conditionally releases the repaired asset. Training seeds are 2101–2103, proposal seeds are 1101–1103, and holdout examples are 3101–3103. After a pass, click **Make active** and create a **Frozen active snapshot** run. Selecting an earlier passing snapshot restores it for new runs. Use **Memory ablation** for a paired run without episode memory. For CLI commands see `npm.cmd run blackwall -- help`.
- For a bounded live smoke use `npm.cmd run blackwall -- run --seed 42 --defender specialists --visibility sensors --max-requests 2 --out runs/phase04-live-defender.json`. The deliberate request ceiling causes later decisions to be logged as misses. A live smoke checks routing and validation, with too few decisions for a performance comparison.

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
7. The compare table shows completed runs with matching scenario settings and visibility, labelled RULES, LIVE or MOCK. MOCK evidence is generated by a fake provider.
8. For an opposition smoke test, select **Compound storm** and **Adaptive rules**, click **Start**, step once, then click **Begin incident** and **Run to end**. Select **Observer view** to see the shared budget, actor outcomes, and played cards. Switch to **Defender view** to check that the opposition panel disappears.
9. For a role smoke test, choose **Adaptive Duel**, **Model** as the opponent, **Sequential specialists** as the defender, and **Use mock provider**. Start the incident and run to completion. Select a decision in the timeline and open **Role inspector**. Check the analyst input, recommendation, coordinator decision, and later verification. With **Observer view** enabled, set inspect tick to 1 to see the opposition card and its recorded reward.
