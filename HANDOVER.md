# Current project state

**Phase 04, Defender and provider harness, passed its role inspection gate through the CLI and authenticated HTTP. Phase 05 is next.** See `docs/verification.md` for live, mock and browser evidence.

| Phase | Status |
|---|---|
| 01 Discovery and first playable model loop | Done. The live gate passed on 2026-12-19. |
| 02 Living organization | Done. The gate passed on 2026-12-19: 139 tests, a live Basalt run on a generated org, and the fixture enabled on Node 26. |
| 03 Autonomous simulated opposition | Done. Five unattended episodes finished with measurable outcomes. |
| 04 Defender and provider harness | Done. Role traces, results and replay verified with fake providers and bounded live Basalt calls. |
| 05–08 | Pending. |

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
  replay.ts         replayRecord(record,{untilTick}); modes state-hash (v2) / legacy-event-match (migrated v1)
  branch.ts         branchRun(parent, atTick, decider): verified prefix replay, own runId (-b<8hex>), lineage
  opposition/       bounded numerical cards, scenario presets, seeded actors, shared budget and fixed traces
packages/providers  prompt/3: compacts inventory above 30 assets; First Contact payload identical to prompt/2
apps/server
  store.ts          node:sqlite at data/blackwall.sqlite (BLACKWALL_DATA_DIR overrides); migrations 1 saves, 2 provenance, 3 lessons
  importer.ts       zod v1/v2 record import, 8 MiB cap, full replay verification; labelled "imported (unverified telemetry)"
  fixture/          disposable child (node --permission, no net/fs-write/child/worker/eval, empty env, zod IPC);
                    isolation probe gates the routines (seed/read/write/deny/restore/continuity)
apps/cli            blackwall run|compare|episodes|trace|replay|provider-test|org|fixture
apps/web            Org picker + preview, Organization panel (departments, staff on shift, jobs, assets by kind,
                    traffic, dependency trace), activity feed, saves, fixture and observer opposition panels
tools/bench-org.ts  size/time/prompt benchmark
```

**Key contracts**
- The record schema is `blackwall.run/2`. It adds `config.org`, `orgHash`, `lineage`, `tickHashes`, `deciderFromTick` and `provenance`. v1 records migrate on load.
- Versions are engine 0.3.0, rules/3 and prompt/3. Opposition is optional in `config.opposition` and the record's observer summary. The default First Contact path retains the existing state hashes and prompt format.
- The incident binding (carrier, decoy and targets) is chosen by the generator's RNG. It is hidden from the defender projection, the prompt and the defender API view, and only the observer sees it.
- Snapshots: the view returns the latest one plus `snapshotTicks`. Older ones come from `GET /api/runs/:id/snapshot?tick=N&view=defender|observer`.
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

## Commands
- **Setup and start:** `START-LAB.bat`. Without it, run `npm ci`, then `npm run build`, then `npm start` (http://127.0.0.1:5317/).
- **Tests:** `npm test` and `npm run build`. The build includes type checks.
- **Org:** `npx blackwall org --seed 7 --size 50 --template finance`.
- **Run:**
  - `npx blackwall run --seed 42 --defender adaptive --org generated --org-seed 3 --size 50 --template finance`
  - `compare` takes the same org flags.
  - `npx blackwall episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive`.
- **Replay:** `npx blackwall replay runs/<file>.json [--until-tick N]`.
- **Fixture:** `npx blackwall fixture`. Exit code 0 means passed, 2 blocked, 1 failed.
- **Benchmark:** `npx tsx tools/bench-org.ts`.
- RUNBOOK.md has the full details.

## Basalt
- The check was read-only, done in Phase 01. Basalt serves `http://127.0.0.1:8080/v1` with model `qwen4-35b-a3b-ud-iq2_xs`, a single slot and no auth.
- **Phase 02 generated-org runs (50 assets):** 3.7 s p50 / 4.8 s p95 per decision, with a maximum prompt of about 2.2k tokens.
- **Phase 04 smoke:** the live analyst and coordinator both returned a valid restore choice. The coordinator's restore later failed verification. In a separate live run, model opposition played `noise_burst` in `zone:systems`. Both records replayed exactly.

## Known limitations
- **Model performance:** live model runs are not deterministic (temperature 0.2), and N=1 per configuration, so there are no benchmark claims yet; that comes in Phase 07. The model beats none and playbook, but trails the adaptive rules.
- **Imported records:** they are replay-verified, but their telemetry (latency, tokens, source labels) cannot be authenticated. That is why they are labelled "imported (unverified telemetry)" and their lineage is dropped.
- **Fixture on Windows:** Windows injects base env vars (USERNAME, USERPROFILE and others) into the child, even with `env:{}`. They are allowlisted and only the key names are reported.
- **Maintenance feed:** `maintenance_notice` events in the event log don't carry the window end. The feed shows "planned window started", and adding the end would change event hashes.
- **Still to come:**
  - Phase 05 adds the interactive 2D graph, full time controls, layouts and replay workflow. Phase 06 adds 3D.
  - Phase 04 uses turn mode. Paid providers and gateways were exercised through fake contracts only.
- **Org size:** at 1000 assets the view is about 829 KB, and a 40-tick run takes about 0.2–0.3 s. ORG_MAX_SIZE is 1000.
- **Historical record:** `runs/gen50.json` has a pre-existing organization hash mismatch. The other three records present at recovery replayed.
- **Phase 03 and 04 browser:** the browser host and Windows native pipe were unavailable. The served bundle and integrated HTTP workflows passed. Establish browser automation for the Phase 05 gate.
- **Launcher:**
  - Pressing Ctrl+C in the .bat triggers cmd's "Terminate batch job" prompt.
  - START-LAB auto-open was exercised (the server ran with `BLACKWALL_OPEN=1` and served the UI), but the default-browser window itself was not observed by automation.

## Version control
- The repository is local Git on `main` with no remote. Every session ends with a verified commit. Passed gates are tagged `phase-NN-verified`.
- The commit convention is in docs/version-control.md. Run `npm run git:setup` once per clone.

## Next exact task
Start Phase 05 in a fresh Plan Mode session with `prompts/05.txt` and `brief/PHASES.md` §05. First inventory the graph, snapshots, role inspector and turn controls, then confirm browser access against `START-LAB.bat`. Use the saved role inspector and replay endpoints as inputs to the operations console. Keep these green:
- The First Contact compare: 28/25/68 completed for none/playbook/adaptive at seed 42.
- The legacy v1 fixture replays.
- The Phase 03 unattended episodes, fixed traces and observer visibility checks.
- The Phase 04 role inspector HTTP workflow, frozen lessons, provider limits and exact mixed-role replay.
- `npx blackwall fixture`.

No approvals are pending. Provider API tests used fakes, with live traffic limited to local Basalt.
