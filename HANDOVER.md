# Current project state

**Phase 07 (Research bench) passed its gate on 2026-12-20. Phase 08, Windows release, is next.** `docs/verification.md` (Phase 07) has the commands, evidence, skips and limitations. `docs/phase07-plan.md` is the approved design.

| Phase | Status |
|---|---|
| 01 Discovery and first playable model loop | Done. The live gate passed on 2026-12-19. |
| 02 Living organization | Done. The gate passed on 2026-12-19: 139 tests, a live Basalt run on a generated org, and the fixture enabled on Node 26. |
| 03 Autonomous simulated opposition | Done. Five unattended episodes finished with measurable outcomes. |
| 04 Defender and provider harness | Done. Role traces, results and replay verified with fake providers and bounded live Basalt calls. |
| 05 Interactive operations console | Done. Browser automation verified navigation, incident graph changes, pause, assistance, branching, export and exact replay. |
| 06 Cinematic 3D | Done. Shared 2D/3D selection and replay, scoped animated terrarium, fallback and graphics controls verified in Chrome. |
| 06B Terrarium overhaul | Done. Desktop workspace, distinct Operator and Spectator modes, story narration, guardian reactions, director, and Setup and Results pages. Verified by `test:visual` (96 pass, 0 fail; skips are unit-covered or recording-only). |
| 07 Research bench | Done. `score/1` composite score, version registry, paired fixed-trace seed sweeps, cumulative budgets, crash-safe SQLite queue with stop/resume, held-out splits, byte-reproducible JSON/CSV/HTML reports with SVG charts, CLI `bench` and a web Research page. Gate: `test:bench` 9 pass, 1 skip; `test:research` passed; one bounded live Basalt smoke (2 calls). |
| 08 Windows release | Pending. |

## Environment change (Phase 02)
- **Node:** upgraded with the user's authorisation from 24.12.0 to **26.15.1** (`winget install OpenJS.NodeJS.LTS`), with npm 11.21.3. This was needed for `--permission` network denial (`--allow-net`) in the isolation fixture.
- **START-LAB minimum:** still Node ≥22. On an older Node the fixture reports itself as blocked or unsupported, and the rest of the lab works.
- **npm warning:** npm 11.21 warns that esbuild's postinstall is not covered by `allowScripts`. The warning is harmless; tests and build pass.

## Architecture (npm workspaces, TypeScript, run via tsx)
```
packages/core
  org/              OrgSpec types, curated First Contact, seeded generator (12/50/200 presets, custom 12–1000,
                    templates finance|healthcare-admin|manufacturing|software), validateOrg (zod + DAG/refs), orgHash
  world.ts          resolves an OrgSpec into world state; First Contact default
  engine.ts         0.3.0: generic org; dependency-outage propagation (topological); cyclic staff shifts
                    (SHIFT_DAY=40); maintenance windows (maintenance_notice evidence); per-asset traffic (rng 'traffic')
  run.ts            tickHashes, handoff, deferIncident/beginScheduledIncident, canRetry getter, deciderFromTick
  replay.ts         replayRecord(record,{untilTick,onTick}); modes state-hash (v2) / legacy-event-match (migrated v1)
  score.ts          score/1: composite 0-100 from replay samples + a cached no-defender baseline; comparable() signatures
  versions.ts       versionRegistry(), registryDrift(), bench/1, report/1
  charts.ts         pure SVG chart strings (score strip, paired difference, history) shared by reports and the web page
  branch.ts         branchRun(parent, atTick, decider): verified prefix replay, own runId (-b<8hex>), lineage
  opposition/       bounded numerical cards, scenario presets, seeded actors, shared budget and fixed traces
packages/providers  prompt/3: compacts inventory above 30 assets; First Contact payload identical to prompt/2
apps/server
  store.ts          node:sqlite at data/blackwall.sqlite (BLACKWALL_DATA_DIR overrides); migrations 1 saves, 2 provenance, 3 lessons
  importer.ts       zod v1/v2 record import, 8 MiB cap, full replay verification; labelled "imported (unverified telemetry)"
  fixture/          disposable child (node --permission, no net/fs-write/child/worker/eval, empty env, zod IPC);
                    isolation probe gates the routines (seed/read/write/deny/restore/continuity)
  bench/            Phase 07 research bench: spec (zod presets), store (migration 4), queue (leases), arms, shutdown
                    (diag-shutdown decider), stats, report/render (JSON, CSV, HTML), verify, service (server API)
apps/cli            blackwall run|compare|episodes|trace|replay|provider-test|org|fixture|score|versions|bench
apps/web            Research page (pages/ResearchPage.tsx) and observer-only Results score card; React operations console, Canvas dependency edges with keyboard-selectable asset nodes,
                    event and tick inspection, operator and spectator layouts, evidence chat and after-action report
  cinematic/        lazy Three.js scene, authorized snapshot projection, procedural districts, guardian and graphics controls
tools/bench-org.ts  size/time/prompt benchmark
```

**Key contracts**
- The record schema is `blackwall.run/2`. It adds `config.org`, `orgHash`, `lineage`, `tickHashes`, `deciderFromTick` and `provenance`. v1 records migrate on load.
- Versions are engine 0.3.0, rules/3 and prompt/3. Opposition is optional in `config.opposition` and the record's observer summary. The default First Contact path retains the existing state hashes and prompt format.
- The incident binding (carrier, decoy and targets) is chosen by the generator's RNG. It is hidden from the defender projection, the prompt and the defender API view, and only the observer sees it.
- Snapshots: the view returns the latest one plus `snapshotTicks`. Older ones come from `GET /api/runs/:id/snapshot?tick=N&view=defender|observer`.
- Phase 05 snapshots add department membership, historical graph status, on-shift staff, and an observer-only opposition ledger. The app owns the inspected tick and asset ID. Both views follow the selected snapshot independently of the live tick.
- Phase 06 adds per-tick `adaptationVerified` to the console snapshot and `defenderDecisionInFlight` to the current console view. The latter excludes opposition-only requests. These are display telemetry. The renderer uses the selected scoped snapshot and timeline, with the same app-owned selection and tick as 2D. Run records and provider prompts retain their existing contracts.
- The record schema stays `blackwall.run/2` with optional clock configuration, simulated outage metadata and typed `operatorEntries`. Those entries replay at the settled tick after defender attempts and use the same simulator action budget. Browser `play` and `pause` are server-owned. Turn mode waits for inference and real time bounds each slot. The CLI and legacy fast run-to-end path remain available.
- Phase 04 extends `blackwall.run/2` with optional `config.harness`, role audit entries, and deterministic `oppositionDecisions`. The harness and role prompt are `harness/1` and `roles/1`. Earlier records still replay. Use `GET /api/runs/:id/roles?tick=N&view=defender|observer` to load per-tick role audits and verification results without enlarging polling responses.
- `packages/core/src/harness.ts` owns visibility and role contracts. `packages/providers/src/harness.ts` routes roles and `transport.ts` owns the scheduling and wire limits. The server shares one inference slot across legacy and new routes. Browser **Run to end** pauses at a missed harness decision. CLI runs continue with explicit misses.
- `GET /api/providers` lists session routes. The preview/activate API holds credentials in memory. On restart, configure and consent to remote routes again before continuing a local save. Basalt remains the default. Lesson storage supports validation, explicit promotion and rollback. Frozen runs pin a snapshot and ablation omits episode memory.
- Server routes:
  - `POST /api/runs` (takes `org` and optional `opposition` selection)
  - `GET /api/scenarios` and observer-only opposition outcomes on `GET /api/runs/:id?view=observer`
  - `GET /api/orgs/preview`
  - `POST /api/runs/:id/save`
  - `GET /api/saves` (lists at most 200; the quota is 500)
  - `POST /api/saves/:id/load`
  - `POST /api/runs/:id/branch`
  - `GET /api/runs/:id/export` (returns 409 `run_busy` while inference runs)
  - `POST /api/import`
  - `GET /api/fixture/status`
  - `POST /api/fixture/run` (returns 409 `isolation_unavailable` when the probe fails)

**Phase 07 contracts**
- Scoring `score/1` (packages/core/src/score.ts, `SCORE_DEFINITION`): weighted jobs 35, prevented harm vs baseline 25, protected asset-time vs baseline 20, recovery within 10 ticks 10, verified adaptation 10. A term with no opportunity is N/A and its weight is renormalised. Failures starting in the last 10 ticks and still unrecovered are censored (excluded), not scored 0. The baseline is the same seed/org/opposition with `decider:null`. Ranking is refused when signatures (jobs/harm/protected applicability + scheduled weight + baseline key) differ. Records and state hashes are unchanged.
- Queue: SQLite migration 4 (`experiments`, `bench_jobs` UNIQUE(experiment, split, seed, arm)), WAL, `busy_timeout`. One experiment lease (`host:pid:rand`, heartbeat 5 s, stale 60 s or dead pid); a runner that loses its lease aborts without writing status. Job results and counters commit in one lease-guarded transaction. Records are `experiments/<id>/records/<split>-<seed>-<arm>-<leaseToken>.json` (temp + rename); unreferenced files are swept on resume.
- Validity: mock source, unavailable provider, coverage < 0.9 or a hit per-run request ceiling make a run `invalid` with stated reasons; invalid runs are listed and never ranked. `diag-shutdown` and the baseline are diagnostic arms. Dev and held-out splits are never pooled.
- Reports: `report.json`, `results.csv` (formula-injection guard), `summary.html` (CSP, inline SVG, no scripts). Regeneration is byte-identical; history includes only complete experiments with the same preset, org, scenario, seeds, settings and version registry created no later than the reported one. Failed-job error text is path-sanitised.
- Routes: `GET /api/bench/presets`; `GET|POST /api/bench/experiments`; `GET /api/bench/experiments/:id`; `POST …/:id/start` (202; 409 already_running, lease_held, already_complete) and `…/:id/stop`; `GET …/:id/report.json|csv|html`; `GET /api/runs/:id/score?view=observer` (403 for the defender view, 409 when the run is not complete).

## Commands
- **Setup and start:** `START-LAB.bat`. Without it, run `npm ci`, then `npm run build`, then `npm start` (http://127.0.0.1:5317/).
- **Tests:** `npm.cmd test`, `npm.cmd run build`, then `npm.cmd run test:e2e`. The browser suite uses a disposable Chrome or Edge profile and needs no Basalt. Screenshots and the downloaded test record are under `exports/phase05-browser/`.
- **Workspace gate:** `npm.cmd run test:visual` writes to `exports/phase06b/after/` (screenshot matrix, gate-results.json, render metrics, and the optional recording with `BLACKWALL_RECORD_DEMO=1`).
- **Cinematic gate:** `npm.cmd run test:cinematic`. Screenshots, the optional recording, and render metrics go to `exports/phase06-browser/`. `RUNBOOK.md` has the First Contact walkthrough and recording switch.
- **Org:** `npx blackwall org --seed 7 --size 50 --template finance`.
- **Run:**
  - `npx blackwall run --seed 42 --defender adaptive --org generated --org-seed 3 --size 50 --template finance`
  - `compare` takes the same org flags.
  - `npx blackwall episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive`.
- **Replay:** `npx blackwall replay runs/<file>.json [--until-tick N]`.
- **Fixture:** `npx blackwall fixture`. Exit code 0 means passed, 2 blocked, 1 failed.
- **Benchmark:** `npx tsx tools/bench-org.ts`.
- **Research bench:** `npm.cmd run blackwall -- bench create --preset baseline-20`, then `bench run <id> [--trial N]`, `bench stop <id>`, `bench status <id>`, `bench report <id>`, `bench verify <id> --sample 10`; `score <record.json>`; `versions`. Gates: `npm.cmd run test:bench` and `npm.cmd run test:research`.
- RUNBOOK.md has the full details.

## Basalt
- The check was read-only, done in Phase 01. Basalt serves `http://127.0.0.1:8080/v1` with model `qwen4-35b-a3b-ud-iq2_xs`, a single slot and no auth.
- **Phase 02 generated-org runs (50 assets):** 3.7 s p50 / 4.8 s p95 per decision, with a maximum prompt of about 2.2k tokens.
- **Phase 04 smoke:** the live analyst and coordinator both returned a valid restore choice. The coordinator's restore later failed verification. In a separate live run, model opposition played `noise_burst` in `zone:systems`. Both records replayed exactly.

## Known limitations
- **Model performance:** live model runs are not deterministic (temperature 0.2). Phase 07 ran only one bounded live smoke (2 requests, invalid by design: coverage 0.08 at the ceiling), so there is still no model benchmark claim. Overnight model sweeps are user-triggered (`bench create --preset model-heldout --snapshot <id>`, then `bench run`).
- **Phase 07 bench:**
  - Playbook scores below none on First Contact (11.1 vs 14.0 dev mean): fewer completed jobs and no harm reduction. This is a real finding, not a formula change.
  - Provider usage of a job that is aborted or throws is not added to the experiment counters, so repeated interruptions can exceed a request budget by up to the per-run cap each time.
  - `--trial N` cuts by job order, so N larger than the dev seed count spills into held-out jobs.
  - model-heldout cannot be created from the web page (no snapshot selector); use the CLI.
  - In-process Stop gives status `paused`; `bench stop` from another process gives `stopped`. Both resume identically.
  - A real console Ctrl+C cannot be automated on Windows (gate skip 4b); the same AbortController path is unit-tested and exercised by `bench stop`.
- **Imported records:** they are replay-verified, but their telemetry (latency, tokens, source labels) cannot be authenticated. That is why they are labelled "imported (unverified telemetry)" and their lineage is dropped.
- **Fixture on Windows:** Windows injects base env vars (USERNAME, USERPROFILE and others) into the child, even with `env:{}`. They are allowlisted and only the key names are reported.
- **Maintenance feed:** `maintenance_notice` events in the event log don't carry the window end. The feed shows "planned window started", and adding the end would change event hashes.
- **Console:** Evidence chat supports changes, job blockers, choices and verification. It uses recorded events. Simulated outage, assisted, and real-time runs are excluded from the existing comparison table. An emergency-stopped run remains inspectable in the browser, with the pre-existing restriction on saving or importing a frozen run.
- **Providers:** Paid providers and gateways were exercised through fake contracts only. The Phase 05 browser evidence used rules and a mock provider. See earlier gates for Basalt evidence.
- **Org size:** at 1000 assets the view is about 829 KB, and a 40-tick run takes about 0.2–0.3 s. ORG_MAX_SIZE is 1000.
- **Historical record:** `runs/gen50.json` has a pre-existing organization hash mismatch. The other three records present at recovery replayed.
- **Browser automation:** The command sandbox prevented Chrome’s GPU process from starting on this Windows host. Running the gate with Chrome’s usual renderer sandbox through approved command escalation worked. Chrome 159 was used. Edge remains a supported fallback path in the runner.
- **Phase 06 graphics and inference:** Chrome chose Intel UHD/D3D11. Render metrics cover 50 and 200 assets. A 1,000-asset scene was rendered and navigated. RTX-specific rendering memory and concurrent live inference remain unverified. The Basalt model-list request was refused on loopback.
- **Phase 06B visuals:**
  - No bloom pass.
  - Guardian eye shapes read only in close-up.
  - Setup previews and scenario descriptions are schematic.
  - At 1× speed the t11 ✗→↻ reaction sequence is cut short by the next tick.
  - `test:cinematic` had one unexplained pointer-pick flake that passed on rerun.
  - Raw CDP heap readings swing with GC timing; use the post-GC value.
  - The web app layout lives in `apps/web/src/shell/`, with `pages/`, `spectator/`, `design/` and `story.ts`. `useConsole.ts` owns all app state.
- **Launcher:**
  - Pressing Ctrl+C in the .bat triggers cmd's "Terminate batch job" prompt.
  - START-LAB auto-open was exercised (the server ran with `BLACKWALL_OPEN=1` and served the UI), but the default-browser window itself was not observed by automation.

## Version control
- The repository is local Git on `main` with no remote. Every session ends with a verified commit. Passed gates are tagged `phase-NN-verified`.
- The commit convention is in docs/version-control.md. Run `npm run git:setup` once per clone.

## Next exact task
Start Phase 08 (Windows release) with `brief/PHASES.md` §08 and its prompt. Keep these checks green:
- `npm.cmd test` (277 tests) and `npm.cmd run build`.
- `npm.cmd run test:bench` (9 pass, 1 skip) and `npm.cmd run test:research` (Chrome needs the command sandbox disabled).
- The First Contact compare: 28/25/68 completed for none/playbook/adaptive at seed 42, hashes 107dfca867a2/f2bb96e9d72f/74bdd157e6e8.
- The legacy v1 fixture replay; `episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive`; `npx blackwall fixture`.
- `npm.cmd run test:e2e`, `test:cinematic` and `test:visual`.

No approvals are pending. Overnight bench runs with live models need the user to start them.
