# Blackwall Lab runbook (Phase 09)

Offline numerical defence game. Nothing here touches a real system. Models only return one JSON decision, which is validated against enums. Scores are a fictional simulation measure, never a real-world security guarantee. Problems? See [docs/troubleshooting.md](docs/troubleshooting.md).

## Requirements
- Windows 11. Browser mode needs Node.js ≥ 22 (tested with 26.15.1, npm 11.21.3). The desktop zip needs no Node. The isolation fixture needs a Node with `--allow-net` in its permission model (Node 26 has it); on older Node, and in the desktop app (bundled Node 24.24.0), it shows as blocked and everything else works. The first `npm ci` needs an internet connection; after that the lab runs offline.
- A local OpenAI-compatible server such as Basalt is needed for live local inference or a live provider test. Rules, mock inference, the 2D console, evidence chat, and replay work with Basalt off.

## Start

### Browser mode
- Double-click `START-LAB.bat`. On first run it does `npm ci` and builds, then serves `http://127.0.0.1:5317/` and opens the browser. Paths with spaces work. Run it from an extracted folder, not from inside a zip.

| Flag | Effect |
|---|---|
| `--no-open` | Start without opening a browser (or `BLACKWALL_NO_OPEN=1`) |
| `--check` | Report Node, npm, dependency and web build state only; exit 0 ready, 1 action needed |
| `--repair` | After confirmation, delete `node_modules` and `apps\web\dist`, then `npm ci` and rebuild |
| `--desktop` | Start the packaged desktop app if built (`release\.pack\...`), else dev mode (`npm run desktop:dev`) |
| `--help` | List the options. Flags can be combined, e.g. `--repair --no-open`. |

- `BLACKWALL_PORT=NNNN` picks another port. If the port is busy, the server takes a free one and prints the URL.
- A stale web build (sources newer than `apps\web\dist`) is rebuilt automatically.
- Manual start: `npm ci`, then `npm run build`, then `npm start`.
- To stop, press Ctrl+C in the window. The launcher runs `node` directly, so there should be no "Terminate batch job" prompt; if one appears, answer Y (this was not verified on every console).

### Desktop app
- Extract `BlackwallLab-<version>-win-x64-portable.zip` (right-click the zip, Properties, Unblock first if offered) and run `Blackwall Lab\BlackwallLab.exe`. The build is unsigned: on a SmartScreen warning choose More info, then Run anyway. Only one instance runs; starting a second focuses the first.
- The server runs inside the app on `127.0.0.1` with a random port and a per-launch session token. Quitting stops runs and in-flight inference, releases bench leases and checkpoints SQLite.
- The isolation fixture reports "blocked" in the desktop app (bundled Node 24.24.0 lacks `--allow-net`). Use browser mode with Node 26 for the fixture.

### First-run wizard
- Opens at `#/welcome` until completed; rerun it from **Settings, Setup wizard**. Steps: Welcome, Settings check (a malformed `config/local.json` offers **Repair settings**: it is renamed to `local.json.broken-<timestamp>` and defaults are restored), Choose mode (**Demo without inference**, **Local provider** with Save then Test provider or Test with mock, **Optional cloud** which opens Providers), Finish. Add `?nowizard` to the URL to skip it in automation.

### Where data lives
| Item | Browser mode (default) | Desktop app |
|---|---|---|
| Saves (SQLite) | `data\blackwall.sqlite` in the project folder | `%APPDATA%\Blackwall Lab\data\blackwall.sqlite` |
| Run records | `runs\` | `%APPDATA%\Blackwall Lab\runs\` |
| Settings | `config\local.json` | `%APPDATA%\Blackwall Lab\config\local.json` |
| Bench experiments | `experiments\` | `%APPDATA%\Blackwall Lab\experiments\` |
| Reports | `reports\` | `%APPDATA%\Blackwall Lab\reports\` |

Environment overrides (browser mode and CLI): `BLACKWALL_HOME` (base folder for data, runs, config, experiments and reports), `BLACKWALL_DATA_DIR`, `BLACKWALL_CONFIG_DIR`, `BLACKWALL_RUNS_DIR`, `BLACKWALL_EXPERIMENTS_DIR`, `BLACKWALL_REPORTS_DIR`, `BLACKWALL_WEB_DIST`, `BLACKWALL_PORT`, `BLACKWALL_NO_OPEN`, `BLACKWALL_PROVIDER_URL`. A specific variable beats `BLACKWALL_HOME`. In the desktop app, Settings has **Open data folder**; to reset, quit the app and delete that folder.

## Desktop release (Phase 08)
- Build: `npm run package:win`. It builds the web UI and the server bundle, packages with `@electron/packager` from an explicit allowlist, zips, writes the manifest and runs the distribution scan, which fails the build on a forbidden file or string.
- Outputs: `release\BlackwallLab-<version>-win-x64-portable.zip` and `release\RELEASE-MANIFEST.json` (file list, sizes, sha256, Electron and Node versions, `signed:false`, git commit). No installer is produced and the zip is unsigned.
- Scan any folder or zip yourself: `npx tsx tools/dist-scan.ts <folder-or-zip>` (exit 1 if a forbidden file or string is found).
- Gate: `npm run test:release` extracts the zip to a path with spaces, runs the wizard, checks the offline baseline, save, quit and reopen, malformed-config repair, renderer security probes and fixture status, and does a clean browser-mode install.
- Release notes and the provisional checklist: [docs/release.md](docs/release.md).
- Dev run of the desktop shell without packaging: `npm run desktop:dev`.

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

## Play a sandbox run

1. In **Setup**, turn on **Sandbox: play the opposition yourself** and pick a defender. Turn on **Keep computer opponents** to play alongside the scenario's computer actors. Ambient scenario events still run either way.
2. Start, then select **Begin incident**. In **Observer view**, open **Deck** and choose a card. Click a highlighted node or building to target it directly, or use a zone button to let the engine choose an eligible node. The 3D asset picker also supports keyboard targeting.
3. Queue up to six plays for the next tick. Use **Cancel** on a queued play or **Step** to apply the queue while paused. During playback, a stale or busy request can be retried at the next settled tick. The Deck is available at the live incident tick. Use **Defender view** to inspect the effects and responses without the play history.
4. Save or export after the plays settle. A branch starts with the applied and refused plays through its fork tick and an empty queue. Run **Replay** to inspect historical ticks. The Results score uses the same submitted trace for its no-defender baseline. Sandbox runs are excluded from compare and research rankings.

For headless playback, use `npm run blackwall -- run --sandbox --plays tools/fixtures/sandbox-plays.json --seed 42 --defender adaptive`. The file is a JSON array with `tick`, `cardId`, `zoneId` and optional `targetId` per item. Ticks are the resolution ticks, in ascending order, strictly after `--incident-at` (default 5). Use `--with-computer` to keep computer opponents and `--out` to choose a record path. Use `npm run blackwall -- replay <record.json>` to verify a completed record.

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

## Research bench (Phase 07)

```powershell
npm.cmd run blackwall -- versions                                   # version registry
npm.cmd run blackwall -- score runs/<record>.json                   # score/1 breakdown of one completed record
npm.cmd run blackwall -- bench create --preset baseline-20          # prints the experiment id (125 jobs)
npm.cmd run blackwall -- bench run <id> --trial 2                   # first 2 dev seeds, then pauses
npm.cmd run blackwall -- bench run <id>                             # full run, or resume after stop/crash
npm.cmd run blackwall -- bench stop <id>                            # from another window: stops after the current job
npm.cmd run blackwall -- bench status <id>
npm.cmd run blackwall -- bench report <id>                          # reports/generated/<id>/{report.json,results.csv,summary.html}
npm.cmd run blackwall -- bench verify <id> --sample 10              # replays stored records; exit 1 on mismatch
```

- Presets: `baseline-20` (First Contact, dev 41–60, held-out 9001–9005, arms none/playbook/adaptive/diag-shutdown), `scenario-sweep --scenario <id>` (fixed-trace pairing), `trial` (seeds 41–42), `model-smoke` (seed 42, at most 2 live requests per run, 4 per experiment), `model-heldout --snapshot <lessonId>` (frozen memory). Budgets: `--max-requests`, `--max-tokens`, `--max-wall-ms`; pass raised values to `bench run` to resume a `budget_exhausted` experiment. `--retry-failed` requeues failed jobs.
- A killed runner is safe: run `bench run <id>` again. Its stale lease is taken over after 60 s or immediately if its process is gone. Results are never duplicated.
- The web **Research** page creates experiments from presets, runs a 2-seed trial, starts, stops and resumes, and shows progress, budgets, tables, charts and downloads. Model sweeps with live Basalt are long; start them yourself (CLI or the page) and leave the window open.
- Scores are a fictional numerical simulation measure, not a real-world security guarantee. Invalid runs (mock, provider outage, coverage < 0.9, request ceiling) are listed with reasons and never ranked.
- Tests: `npm.cmd run test:bench` (headless gate, about 25 s) and `npm.cmd run test:research` (Chrome; screenshots to `exports/phase07/`).

## Saves, data and import
- Saves are stored in SQLite at `data/blackwall.sqlite` (git-ignored; see "Where data lives" for the desktop app). Set `BLACKWALL_DATA_DIR` to use another folder. To reset all saves, stop the server and delete that file.
- Loading a save replays the record and verifies its hash, so a loaded run can continue.
- A branch replays the parent up to a tick with no model calls, then continues with the chosen defender as a new run.
- Import accepts JSON run records up to 8 MiB and replays them fully. A mismatch is rejected with 400. Accepted imports are labelled "imported (unverified telemetry)", because their latency, token and source labels cannot be proven.
Run records are saved under `runs/`, which git ignores.

## Tests
- `npm test`: vitest for core, providers and server. The tests use fake servers only and never contact Basalt.
- `npm run typecheck`
- `npm run build`: builds the web UI and typechecks.
- `npm run build:server`: bundles the server for the desktop app into `dist-app/`.
- `npm run package:win` and `npm run test:release`: see "Desktop release" above.
- `npm.cmd run test:bench` and `npm.cmd run test:research`: the Phase 07 bench gates (see the Research bench section).
- `npm.cmd run test:sandbox`: opens the built web UI in Chrome or Edge, plays cards in 2D and 3D, checks the Defender boundary, and verifies save, reload and replay. Screenshots at 1366×768 go to `exports/phase09/`.
- `npm.cmd run test:e2e`: runs the Phase 05 gate against the production build in installed Chrome or Edge. Build first. Set `BLACKWALL_TEST_BROWSER` to an executable path if the browser is installed somewhere other than the standard Windows locations. Screenshots and the test download go to `exports/phase05-browser/`.
- `npm.cmd run test:cinematic`: runs the Phase 06 browser gate and captures screenshots and render metrics in `exports/phase06-browser/`. For an explicitly software-rendered run set `$env:BLACKWALL_TEST_SOFTWARE='1'` in PowerShell. Add `$env:BLACKWALL_RECORD_DEMO='1'` with FFmpeg on PATH to record the browser replay.
- `npm.cmd run test:visual`: runs the Phase 06B workspace gate (`tools/phase06b-browser.ts`) with mock and rules only. It checks:
  - no page scroll at 1366×768 and 1920×1080;
  - Spectator viewport coverage;
  - Emergency stop visibility, keyboard shortcuts and live/replay chips;
  - 2D/3D sync, defender scope, run controls, and 3D-on versus 3D-off determinism.

  It writes the screenshot matrix, `gate-results.json` and `render-metrics.json` to `exports/phase06b/after/`. Set `$env:BLACKWALL_RECORD_DEMO='1'` with FFmpeg on PATH to record `first-contact-replay.mp4`.

## Cinematic walkthrough

1. Run `START-LAB.bat`. A fresh browser opens **3D terrarium** in **Spectator** layout at tick 0. Choose **Setup**, select **Adaptive rules**, and start a new First Contact seed 42 run to demonstrate the complete response sequence.
2. Step through tick 5, then choose **Begin incident** and **Resume**. Use **Observer view** to see the synthetic entities. Switch back to **Defender view** to see only observable evidence and outcomes. In the adaptive run, tick 11 shows failed containment, tick 14 shows verified adaptation, and tick 16 shows recorded restoration.
3. Drag to orbit, scroll to zoom, and use the arrow keys while the scene is focused to pan. Pick a building or use **Pick an asset**, then choose **Focus asset**, **Follow guardian** (`G`), or **Overview** (`O`). In Spectator the **Director** frames story events by default, and any manual camera input or `Esc` hands control back to you. Press `F` or **Present** for presentation mode. **Graphics** holds quality, frame cap, motion preference, and optional event framing. Manual input interrupts camera assistance. The global dome is decorative. Rings and segmented local fields indicate simulated controls.
4. Switch to **2D map** to inspect the same asset and tick. Use the replay controls to revisit an outcome or branch from it. **Run to end** in turn mode suspends the 3D scene while the server advances the run. If hardware graphics fail, the 2D map takes over at the same tick and offers **Retry 3D**.

## UI walkthrough
1. First Contact seed 42 starts paused at tick 0 with the playbook defender. Press **Step** five times to see completed work, then **Begin incident** and **Resume**. **Setup** changes the organization, roles, provider mode and clock for a new run.
2. Select **Pause**, open a timeline action, and inspect the highlighted asset and dependency edges. The slider and **Play replay** inspect recorded ticks without inference. **Go to live tick** returns to the settled world. **Operator / Spectator** switches layouts. **Defender view / Observer view** switches the authorized projection independently.
3. In **Branch / export**, branch from the selected tick, then **Resume** the new run. The original stays available through its save or export. Save/load and import use checked replay. Export a completed `.json` and run `npm.cmd run blackwall -- replay <file>` to verify it offline.
4. In Operator layout and Defender view, use **Operator assistance** at a paused live incident tick. Select a legal action and any required visible evidence, review it, and confirm. Hints use a predefined topic and visible asset, then travel with the next eligible defender request. **Evidence chat** can answer questions across the selected view through the selected tick without changing the run.
5. **Turn mode** waits for decisions. **Real time** bounds each inference slot. At 1× the intervals are one second in turn mode and ten seconds in real time. **Pause** finishes the active tick, while **Emergency stop** cancels in-flight work and freezes the run. **Retry decision** re-asks at the same eligible tick. Toggle **Simulate inference outage** while paused to test a missed decision without disconnecting Basalt. Assisted, outage-tested, and real-time runs stay out of the current comparison table.
6. For live inference, start Basalt separately, open **Providers**, and use **Test provider** to verify the reported model ID and valid response. To smoke-test without Basalt, choose **Adaptive Duel**, model opposition, **Sequential specialists**, and **Use mock provider**. Select an event and open the **Roles** inspector tab (Operator) to see role inputs, decisions and linked verification. Observer view also shows numerical opposition plays.
