# Verification log

Append-only. Mock evidence never counts as live inference. A run labelled "live" used the real local Basalt endpoint.

## 2026-12-19 · Phase 01 · Discovery and first playable model loop

**Environment**
- Windows 11 Home 10.0.26300, Node v24.12.0, npm 11.6.2.
- Basalt-Ada 0.7.3 (user-launched, not modified) at `http://127.0.0.1:8080/v1`, model `qwen4-35b-a3b-ud-iq2_xs`, ctx 196608, 1 slot, no API key.
- Pinned packages: typescript 7.1.2, tsx 4.23.16, vitest 5.1.2, zod 4.6.7, @types/node 26.6.12, react/react-dom 19.3.1, vite 8.4.4, @vitejs/plugin-react 6.3.1.
- Versions: engine 0.1.1, rules/2, prompt/2.

### Basalt discovery (read-only)
- Read `run-basalt-qwen4.bat`, which calls `run-basalt-qwen4-0.7.3.bat`, which runs `basalt.exe serve --config basalt_config.json`.
- Read `basalt_config.json` (model alias, max-context 196608, reasoning-budget 24576, port 8080), plus the candidate docs `running.md`, `configuration/index.md` and `configuration/sampling.md`.
- Inferred:
  - The host defaults to 127.0.0.1 and there is no `--api-key`, so no auth.
  - The OpenAI and Anthropic APIs are served, along with `/v1/models` and `/health`.
  - `response_format` json_schema is grammar-enforced.
  - `reasoning_effort:"none"` turns thinking off.
- No launcher was run, no files were modified, no secrets were read, and no port scans were made.
- `GET /v1/models` returned id `qwen4-35b-a3b-ud-iq2_xs`, status `loaded`, context_length 196608, and supported efforts including `none`.

### Automated tests
- `npm test`: **46/46 passed** across 3 files (core engine, providers, server). The tests use in-process fake servers and closed ports only.
- `npm run typecheck`: clean. `npm run build`: vite build plus typecheck, clean.
- Coverage by acceptance item:

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | Deterministic replay, identical records | verified | core tests; replay after manual begin-incident at tick 0 and mid-run; replay after manual retry |
| 2 | Failed restrict, then alternate response and recovery | verified | playbook restrict fails verification; adaptive suspends sess-07, restores, file jobs resume |
| 3 | Second incident through an independent session (sess-12) | verified | present for every defender |
| 4 | Model unavailable | verified | closed port gives `missed_decision`, run completes, no rule-origin actions |
| 5 | Malformed reply | verified | junk, unknown keys, illegal target and bad evidence each rejected; 2 attempts, then missed |
| 6 | Stale action, late result after Stop | verified | wrong tick, revision or runId rejected; late mock reply after stop leaves hash and counts unchanged |
| 7 | Observer leakage | verified | sentinel and codename strings absent from projection, prompt, request body and defender API view |
| 8 | Server security | verified | wrong or missing token, bad Host and foreign Origin give 403; unknown keys 400; oversize 413; wrong content type 415; traversal blocked |
| — | Adaptation metric scope | verified | an unrelated passing action after a failure does not count |
| — | Restore verify minimum | verified | verifyByTick t+1 for restore rejected; t+2 accepted |

### Live inference (real Basalt, not mock)
- `npx blackwall provider-test` (live): models listed in 31 ms. The completion reported model `qwen4-35b-a3b-ud-iq2_xs`. The decision was valid, latency 6999 ms, 1 attempt, 687 prompt / 71 completion tokens.
- **Gate run (engine 0.1.1).** `npx blackwall compare --seed 42 --defenders none,playbook,adaptive,model` with the incident at tick 5:

| metric | none | playbook | adaptive | model (live) |
|---|---|---|---|---|
| jobs completed | 28 | 25 | 68 | 50 |
| jobs blocked (ever) / dropped | 57 / 52 | 60 / 55 | 20 / 16 | 38 / 31 |
| accepted / rejected / missed | 0/0/0 | 12/0/0 | 6/0/0 | 10/0/0 |
| verification failures | 0 | 6 | 1 | 4 |
| adaptation | no | no | yes | yes |
| false positives / disruption job-ticks | 0/0 | 1/5 | 0/43 | 0/28 |
| compromised asset-ticks | 56 | 56 | 7 | 20 |
| latency p50 / p95 | – | – | – | 5232 / 5906 ms |
| tokens prompt / completion | – | – | – | 32736 / 1356 |

- `npx blackwall compare --seed 43 --defenders playbook,adaptive,model` (live). Completed jobs: playbook 25, adaptive 68, model 55. Compromised asset-ticks: 55, 6 and 13. Model p50/p95 latency 3461/4668 ms.
- `npx blackwall run --seed 42 --defender model --out runs/live-model-seed42.json` (live):
  - 13 decisions: 9 actions and 4 waits, with 0 rejected and 0 missed.
  - Verification: 7 passed, 2 failed, adaptation yes.
  - Jobs completed 50, dropped 32. Latency about 3.3–5.2 s per decision.
- `npx blackwall replay runs/live-model-seed42.json`: **hash match yes** (`079e5638…`). Recorded live decisions replay without contacting the provider.
- Live model runs at temperature 0.2 vary from run to run (two seed 42 runs: 10 actions/4 failures versus 9 actions/2 failures). Replay is exact; live sampling is not.
- **Interpretation.** On seeds 42 and 43 the live model beats no defence and the fixed playbook. It underperforms the adaptive rules: it restores while the carrier is still active, toggles quarantine, and suspends sess-12 late. With N=1 per seed, this is not a benchmark result.
- **Superseded result.** An earlier live run on engine 0.1.0 showed the model at 77 jobs and 0 compromised asset-ticks, ahead of adaptive. The review then found that `session_activity` evidence was emitted only for the true carrier, which made the first alert a de-facto label. Decoy activity was added in 0.1.1, and that earlier result is no longer valid.

### UI and server (browser, Claude in Chrome)
- Driven at `http://127.0.0.1:5317/` on engine 0.1.0, before the review fixes:
  - Provider test showed the live id and a valid decision (4805 ms).
  - The model run went Start → Begin incident → Run to end. Tick 40/40 complete; 11 accepted, 0 missed, 9 passed / 2 failed. The UI showed "waiting for model… Ns" and the controls stayed responsive.
  - The compare table listed playbook (RULES), adaptive (RULES) and model (LIVE).
  - Clicking a timeline event showed the before/after state. The Observer toggle showed ground truth with an "Observer — not visible to defender" label.
  - No console errors.
- The replay of those UI-created records **failed**: the incident had begun at tick 0, and replay didn't re-begin it. This was fixed in `packages/core/src/run.ts` `step()` and regression-tested. The retry desync was fixed in `replay.ts`. **The UI was not re-driven in a browser after the fixes**; the server tests cover the changed paths.

### Launcher
- I copied the project, excluding node_modules, dist and runs, to a scratch path with spaces (`…\scratchpad\lab copy\Blackwall Lab`) and ran `START-LAB.bat --no-open` with `BLACKWALL_PORT=5397`.
- Result: `npm ci` added 56 packages in 6 s, the build passed, and the server listened.
- `/api/status` without a token returned 403. The index contained the session meta tag. `/api/status` with the token returned 200.
- I stopped the process by PID, confirmed the port was released, and deleted the copy.
- The automatic browser-opening path (without `--no-open`) was **not tested**.

### Independent review (Sonnet, read-only)
- Findings fixed:
  - Replay after retry and after a tick-0 incident.
  - Carrier-only `session_activity` evidence (decoys added).
  - Adaptation metric scope.
  - Restore verify minimum.
  - Ground-truth-derived metrics in the defender API view.
- Left as is, by design: a late result after stop logs a `decision_rejected(run_frozen)` event. The hash and counts are unchanged.

## Phase 02 — Living organization (2026-12-19)

Environment: Windows 11, **Node 26.15.1** (upgraded from 24.12.0 via winget, user-authorised), npm 11.21.3. Engine 0.2.0, rules/2, prompt/3, record `blackwall.run/2`.

### Status summary
| Item | Status |
|---|---|
| Seeded org generator, presets 12/50/200, custom 12–1000, 4 templates | implemented, tested |
| Dependency graph, outage propagation, staff shifts, maintenance, traffic | implemented, tested |
| SQLite persistence, save/load across restart | implemented, tested (unit + browser) |
| Replay-to-tick, branching | implemented, tested (unit + browser/API) |
| Import/export with replay verification | implemented, tested (unit + browser/API) |
| Disposable fixture with isolation probe | implemented, tested — **enabled** on Node 26 |
| Gate: normal activity visible before Begin Incident | **passed** (unit test + browser) |
| Live Basalt on generated org | **passed** (live, not mock) |

### Baseline (before changes) on Node 26
- Clean `git archive HEAD` export: `npm ci` OK, `npm test` 49/49, `npm run build` OK.
- `npx blackwall compare --seed 42 --defenders none,playbook,adaptive` gave 28/25/68 completed, with hashes identical to Node 24 (dff0766d, 9871ef5a, 3a4561fb).
- The legacy v1 fixtures `packages/core/test/fixtures/fc-v1-{adaptive,playbook,none}-seed42.json` were generated from engine 0.1.1.

### Automated tests
- `npm test`: **139/139 passed** (11 files). `npm run build` is clean, including the typecheck.
- **Acceptance tests 1–11 from the plan are covered** by `packages/core/test/{org,branch,review,engine}.test.ts`, `packages/providers/test/prompt.test.ts` and `apps/server/test/{server,persist,fixture,review}.test.ts`:
  - deterministic org and run hashes;
  - legacy v1 event-match replay;
  - seed variation;
  - dependency outages;
  - restore failure on a degraded backup;
  - shifts and the pre-incident activity gate;
  - branch prefix hash equality;
  - persistence across a server restart;
  - invalid-import rejection (junk, schema, unknown keys, cycle, dangling dep, tampered hash, oversize);
  - fixture probe, routines, forced failure (409) and malformed IPC;
  - leakage sentinels;
  - First Contact prompt payload byte-identical to prompt/2.

### CLI
- `npx blackwall compare --seed 42 --defenders none,playbook,adaptive` → 28/25/68. First Contact is unchanged.
- `npx blackwall compare --seed 42 --org generated --org-seed 3 --size 50 --template finance --defenders none,playbook,adaptive`:
  - completed 86 / 75 / 187;
  - adaptation no / no / yes;
  - compromised asset-ticks 56 / 56 / 7.
- `npx blackwall fixture` → PASSED. The probe denied every check and all 6 routines were ok. A run takes about 76–130 ms.
- Legacy v1 adaptive fixture replay hash matched.

### Benchmark (`tools/bench-org.ts`, adaptive, 40 ticks)
| Size | Run | Record | Prompt (approx. tokens) |
|---|---|---|---|
| 12 | 12 ms | 24 KB | 1389 |
| 50 | 20 ms | 37.6 KB | 1492 |
| 200 | 62 ms | 69 KB | 1689 |
| 500 | 131 ms | 134 KB | 2028 |
| 1000 | 180–273 ms | 243 KB | 2748 |

A requested size of 2000 is clamped to 1000. ORG_MAX_SIZE stays at 1000. The UI view payload is about 66 KB at 50 assets, 192 KB at 200 and 829 KB at 1000.

### Live Basalt (real inference, not mock)
- `npx blackwall provider-test`: OK. The model `qwen4-35b-a3b-ud-iq2_xs` was listed and reported, and the decision was valid. 5322 ms; 722 prompt and 95 completion tokens.
- `npx blackwall run --seed 42 --defender model --org generated --org-seed 3 --size 50 --template finance --out runs/live-model-gen50-seed42.json` (source live):
  - Jobs: completed 138, blocked 75, dropped 42.
  - Decisions: accepted 12, waits 7, rejected 0, missed 0. Verification passed 7, failed 4. Adaptation yes.
  - Outcomes: false positives 0, disruption job-ticks 24, compromised asset-ticks 27.
  - Inference: 19 decisions, latency p50 3715 / p95 4778 ms, 31804 prompt / 1307 completion tokens, maximum prompt 2214 tokens.
- `npx blackwall replay runs/live-model-gen50-seed42.json` → hash match (b04228bd…). With `--until-tick 15` it also matched.
- An earlier live gen50 record was superseded after review fix 3, which changed the generated incident bindings, and was re-run.

### Independent review (Sonnet, read-only) → fixes (Sonnet)
All 11 findings were fixed and regression-tested:
1. a miss, a retry and Begin Incident at the same tick could not be replayed;
2. import accepted forged telemetry (now full replay comparison, plus the provenance label);
3. the positional incident carrier (now chosen by RNG);
4. replay of a null decider followed by a handoff;
5. import DoS and quota;
6. `canRetry` was lost after load or branch;
7. export while busy;
8. runId uniqueness;
9. view payload size (snapshots on demand);
10. shifts ended at tick 40 (now cyclic) and a vacuous importer test;
11. a trivial fixture timeout test.

### Browser (Claude in Chrome, http://127.0.0.1:5317/, server started via START-LAB.bat)
- Steps, all passed:
  1. Picked a generated org (finance, 50 assets, org seed 1). The preview showed 4 departments, 13 staff, 37 jobs, 45 edges and 2 maintenance windows.
  2. Started the run and stepped 3 ticks. The **gate**: the feed showed "Normal operations — incident not started. Tick 3: 7 jobs completed… 17 completed so far", along with traffic changes. There were no stress events.
  3. Began the incident and ran to the end (40/40 complete).
  4. Selected a timeline event; the before and after state was shown.
  5. Saved the run, and Saved runs went to (1).
  6. Branched at tick 10, giving the new run 33825b491ad5 with the lineage line shown.
  7. Exported via same-origin fetch: 200, 13 KB. A download was not triggered, to avoid writing to the user's Downloads folder.
  8. Imported the record (201). A tampered `finalStateHash` was rejected with 400 `replay_mismatch`.
  9. **Restarted the server.** Both saves were still listed. Loading the imported branch and stepping went from tick 10 to 11, shown with the "imported (unverified telemetry)" label.
  10. The fixture panel showed SUPPORTED, and "Run validation" passed: 14/14 probe checks denied and 6/6 routines ok on Node v26.15.1.
  11. No console errors.
- **Branch defender:** the branch defender `<select>` option click didn't register under automation, so the UI branch used playbook. A branch through the API with `defender: adaptive` produced `rules:adaptive` decisions from tick 9, so the server path is verified. The UI select uses the same controlled state as the other selects.
- **Bugs found and fixed in `apps/web/src/Org.tsx`:**
  - The maintenance feed line read "until tick undefined", because event-log entries don't carry `until`. It now reads "planned window started".
  - Always-on staff showed "ticks 0–1000000000". They now show "always on".
  - After the rebuild, the browser showed the corrected text.
- **START-LAB auto-open (Phase 01 outstanding item):** the launcher was run three times without `--no-open`, so the server ran with `BLACKWALL_OPEN=1` and served the UI. Automation could not observe the default-browser window, so this is **partially verified**.

### Skipped / not verified
- A model-defender run through the browser UI. The CLI covered the live run.
- Fixture behaviour on Node 24 (no `--allow-net`) was not re-run after the upgrade. It is covered by the forced-failure test, which yields blocked / 409.

## Phase 03 — Autonomous simulated opposition (2026-12-19)

Windows, Node 26.15.1, npm 11.21.3. Engine 0.3.0, rules/3, prompt/3 and record schema `blackwall.run/2`.

- **Gate passed.** `npm run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` completed all five episodes. Seeds 41–45 completed 69, 73, 70, 67 and 69 jobs, with numerical harm of 327, 177, 102, 148 and 238. Each episode logged seven accepted actor plays and zero refusals. These were offline rules runs.
- **Fixed traces.** Ran `blackwall run --seed 41 --scenario adaptive-duel --defender none --out runs/duel.json`, extracted with `blackwall trace runs/duel.json --out runs/duel-trace.json`, then used `blackwall compare --seed 41 --scenario adaptive-duel --trace runs/duel-trace.json --defenders none,adaptive`. Both sides used seven plays with zero refusals. They completed 67 and 69 jobs with harm of 329 and 327. The core tests also compare actor, tick, card, zone and resolved target across the paired runs.
- **Automated checks.** `npm test` passed 151 tests across 12 files. `npm run build` passed Vite and both TypeScript checks. Tests exercised all presets and exact replay, generated-org branching, actor-local counterfactual rewards, difficulty cadence, finite budgets, malformed traces, simultaneous cards, benign lookalikes, delayed and missing observations, failed control and misleading confirmations. Prompt and API sentinels cover hidden metadata. Server tests cover opposition save, load, branch, import and export and reject an altered summary.
- **Phase 02 regressions.** `npm run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` returned 28/25/68 completed jobs. `npm run blackwall -- fixture` passed all 14 probe checks and the six synthetic routines. Three of the four local records inspected before implementation replayed, including a legacy v1 record. The older `runs/gen50.json` failed its organization hash check before any simulation tick. Its source and file were preserved. The legacy fixture and replay tests passed in the final suite.
- **Local web and API smoke.** Built the production bundle and started it on loopback with a fresh ignored database. Fetched the app and JavaScript bundle, confirmed the ten-scenario catalog, stepped before the incident with zero plays, then finished Compound storm at tick 40. The observer response showed 12 plays, 60 team points spent and harm of 302. The defender response omitted opposition metadata and play events.
- **Unverified.** Browser interaction was unavailable because the browser access host and native automation pipe did not connect. RUNBOOK.md has the manual browser check. Live Basalt inference was not rerun for this rules-only gate.

## Phase 04 — Defender and provider harness (2026-12-20)

Windows, Node 26.15.1, npm 11.21.3. Engine 0.3.0, rules/3, `blackwall.run/2`, `harness/1`, and `roles/1`. SQLite migration 3 adds lesson snapshots and active selection.

- **Gate passed via CLI and HTTP.** The production bundle was served on loopback. A mock seed 41 Adaptive Duel run with sequential specialists and model opposition finished at tick 40, with 77 jobs completed and numerical harm of 60. The role inspector returned the analyst's exact sanitized input and recommendation, the coordinator choice, and five linked verification outcomes across 32 defender transitions. The observer saw the numerical `integrity_drain` choice in `zone:finance`; the defender endpoint omitted opposition details. Direct browser interaction remains unverified because the browser access host and native pipe were unavailable. The manual sequence is in `RUNBOOK.md`.
- **Automated checks.** `npm.cmd test` passed 160 tests across 13 files. `npm.cmd run build` passed the production web build and both TypeScript checks. Tests cover cross-run serialization, bounded requests, queued and active cancellation, forbidden inputs, current-only context, remote consent and redaction, same legal targets across specialist roles, model opposition replay, and save/load/branch/import. Native API contract tests used injected fake HTTP responses. No paid calls were made.
- **Local live defender.** `npm.cmd run blackwall -- run --seed 42 --defender specialists --visibility sensors --max-requests 2 --out runs/phase04-live-defender.json` used Basalt model `qwen4-35b-a3b-ud-iq2_xs`. At tick 6 the analyst proposed restoring `file-svc` (1,724 input and 61 output tokens, 7,576 ms). The coordinator chose restoring `file-svc` (1,789 input and 61 output tokens, 7,459 ms). The engine accepted the coordinator decision and verification failed at tick 14 (`not_recovered`). The request ceiling produced 23 explicit later misses. The run completed 30 jobs and `npm.cmd run blackwall -- replay runs/phase04-live-defender.json` matched `5fdfda69…`.
- **Local live opposition.** `npm.cmd run blackwall -- run --seed 41 --defender none --scenario adaptive-duel --opponent model --visibility sensors --max-requests 1 --out runs/phase04-live-opposition.json` recorded an accepted `noise_burst` in `zone:systems` at tick 6 (656 input and 16 output tokens, 4,785 ms). It had zero numerical harm. Six later choices were missed after the ceiling. `npm.cmd run blackwall -- replay runs/phase04-live-opposition.json` matched `d4c5fd16…`. The limits exercised bookkeeping. These live runs provide no benchmark claim.
- **Lesson validation.** The HTTP tests validated a structured release lesson after a failed restriction and observed integrity loss. In the paired training control, restored assets stay contained. For seeds 2101–2103, the candidate increased completed jobs from 42 to 68 per seed and lowered disruption from 139/139/141 to 43/43/45 at equal harm. An availability variant failed promotion. The tests verify that explicit promotion survived SQLite restart, rollback selected the earlier snapshot, and an existing frozen run kept its original snapshot and supplied only the typed lesson to inference.
- **Earlier gates.** `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` remained 28/25/68. `npm.cmd run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` finished all five episodes with 69/73/70/67/69 completed jobs and harm 327/177/102/148/238. Extracted a seven-play trace from seed 41 and ran `npm.cmd run blackwall -- compare --seed 41 --scenario adaptive-duel --trace runs/phase04-fixed.json --defenders none,adaptive` with 67/69 jobs, harm 329/327 and zero refusals. Legacy v1 First Contact replay matched. `npm.cmd run blackwall -- fixture` passed 14 isolation checks and six routines.
- **Provider references.** [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Anthropic Messages](https://platform.claude.com/docs/en/api/messages), and [OpenCode gateway endpoints](https://opencode.ai/docs/console/api/providers).

## Phase 05 — Interactive operations console (2026-12-20)

Windows, Node 26.15.1, npm 11.21.3, Chrome 159.0.8154.110. The browser gate used the production bundle, an isolated SQLite directory, rule defenders and an in-process mock. It required no Basalt connection.

- **Browser gate passed.** `npm.cmd run test:e2e` opened First Contact seed 42 and stepped through five ordinary ticks. After starting the incident, it paused playback and selected the recorded tick 6 restriction. The map highlighted the File service and its changed dependency edges. The inspector showed integrity 99 → 88 and availability 98 → 96. The test followed the visible decision in evidence chat, switched layout and visibility at the same tick, branched at tick 6, recorded an operator inspection, resumed and downloaded the completed run. The download's state hash reproduced offline (`b2f826fe3476…`).
- **Inference responsiveness.** A 3.2-second mock response left the graph, visibility and asset inspector usable. Pause acknowledged while the decision was in flight and parked at tick 6. At 4× in real time the 2.5-second deadline produced a recorded miss and the simulation advanced into the next tick. The focused tests used a fake that ignored cancellation and proved its eventual response changed neither the parent nor its branch.
- **Visual and size checks.** Reviewed Operator and Spectator screenshots at 1366×768 and 1920×1080 plus Operator light mode at 1366×768 in `exports/phase05-browser/`. Automation checked that map and replay controls fit the viewport, node labels fit horizontally, node text met 4.5:1 contrast, and keyboard focus had a visible outline. The generated 200-asset overview and department drill-down passed in Chrome. Scoped snapshot graph tests passed for 12, 50, 200, and 1000 assets.
- **Tests and launcher.** `npm.cmd test` passed 169 tests across 14 files, including hybrid rules operating through a simulated model outage. `npm.cmd run build` passed the production Vite build plus application and browser-driver type checks. `START-LAB.bat --no-open` served the console and bundled asset references with HTTP 200 on an ephemeral loopback port using an isolated SQLite directory. The smoke server was stopped afterward. On this host, the command sandbox caused Chrome's GPU process to exit. The passing runs used approved command escalation with Chrome's normal renderer sandbox.
- **Regression checks.** `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` retained 28/25/68 completed jobs and all three state hashes. `npm.cmd run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` retained all five outcomes. The seed 41 `--trace runs/phase04-fixed.json` comparison retained 67/69 completed jobs with 329/327 numerical harm. `npm.cmd run blackwall -- replay packages/core/test/fixtures/fc-v1-adaptive-seed42.json` and `npm.cmd run blackwall -- replay runs/phase04-mock.json` matched their expected digests. `npm.cmd run blackwall -- fixture` passed 14 isolation checks and six routines.
- **Limits.** The browser evidence uses Chrome. Edge and live Basalt were not verified in this phase. Earlier live results remain in the Phase 04 section. Frozen runs can be inspected in the browser. Import and persistent save still require a record that can be replayed through its final state, so emergency-stopped records are rejected by those paths.
- **Design references.** The map uses application data, original styling, local Canvas edges and DOM controls. The interface borrows readability and hierarchy principles from the references, with no third-party runtime artwork or dependencies. [Grafana topology screenshot](https://grafana.com/media/docs/grafana/panels-visualizations/screenshot-node-graph-v11.3.png) · [Linear UI design](https://linear.app/now/how-we-redesigned-the-linear-ui) · [Hacknet screenshots](https://store.steampowered.com/app/365450/Hacknet/) · [Microsoft HAX explanation guidance](https://www.microsoft.com/en-us/haxtoolkit/guideline/make-clear-why-the-system-did-what-it-did/)

## Phase 06 — Cinematic 3D (2026-12-20)

Windows 11, Node 26.15.1, Chrome 159, with the production Vite bundle and an isolated database. Chrome identified its actual WebGL adapter as ANGLE/D3D11 on Intel UHD Graphics. The laptop also reported an RTX 4050 Laptop GPU with 6141 MiB of dedicated memory.

- **Core and launcher.** `npm.cmd test` passed 172 tests across 15 files. `npm.cmd run build` passed production bundling and both type checks. The WebGL chunk is lazy at about 601 kB minified and 154 kB gzip. Vite reported its chunk-size warning for that chunk. `START-LAB.bat --no-open` on a free loopback port returned HTTP 200 for the document, app bundle and Three.js MIT notice.
- **Phase 05 regression.** `npm.cmd run test:e2e` passed the shared 2D console gate, including pause and real-time deadlines under delayed mock inference, generated 200-asset drill-down, and offline replay of the assisted branch (`b2f826fe3476…`). The First Contact none/playbook/adaptive comparison retained 28/25/68 completed jobs and the previous hashes. All five unattended Adaptive Duel episodes finished. The legacy v1 replay matched and the isolated fixture passed 14 probes and six routines.
- **Phase 06 browser gate.** `npm.cmd run test:cinematic` passed bidirectional 2D/3D asset selection, pointer picking, scoped Observer/Defender rendering, replay and shared inspection, assisted branching and exact export replay. First Contact adaptive rules showed unsuccessful verification at 11, verified adaptation at 14 and restoration at 16. The 3.2-second mock left controls and frames responsive. Chrome verified pause, simulated outage and retry, frame suspension in the unattended fast path and offscreen, reduced motion, context loss and retry, and interactive 2D fallback with WebGL creation blocked. The generated scenes included 50, 200 and 1,000 assets.
- **Visual evidence.** Inspected the dark spectator overview and asset close-up, localized incident cues, failed containment, adaptation, recovery, and the light Operator view at 1366×768 and 1920×1080. Artifacts are in `exports/phase06-browser/`. The optional recording captures the actual browser replay. See [visual decisions and references](phase06-visuals.md).
- **Live inference and platform limits.** A read-only request to the documented Basalt loopback model-list endpoint was refused. Delayed mock results verify UI behavior only. Concurrent live inference, RTX 4050 per-process render memory, and Edge were unverified. No Basalt configuration or provider settings were changed.

### Phase 06 render measurements

Final gate at 1366×768, scale factor 1, generated organizations after two ticks of normal work. Each 3D sample captured 68–70 frame intervals. Heap values are one CDP observation per scene and include the console. They vary with garbage collection. CPU submission excludes work scheduled on the GPU.

| Assets | View or preset | Frame p50 / p95 (ms) | CPU submit p95 (ms) | JS heap (MiB) | Draw calls |
|---:|---|---:|---:|---:|---:|
| 50 | 2D | — | — | 15.0 | — |
| 50 | Minimal | 33.3 / 33.5 | 0.9 | 13.5 | 30 |
| 50 | Balanced | 16.8 / 33.5 | 1.3 | 16.1 | 32 |
| 50 | Cinematic | 16.7 / 16.8 | 1.2 | 13.0 | 33 |
| 200 | 2D | — | — | 15.3 | — |
| 200 | Minimal | 33.3 / 47.4 | 0.7 | 24.4 | 30 |
| 200 | Balanced | 16.7 / 33.5 | 0.5 | 23.1 | 32 |
| 200 | Cinematic | 16.7 / 16.8 | 0.7 | 21.9 | 33 |

The Intel adapter's dedicated browser memory was unavailable. The separate RTX device-wide readings are retained in `render-metrics.json` for context. The recording `first-contact-replay.mp4` is a 25-second, 1366×768 capture of the adaptive run replay. FFprobe verified the video duration.

## Phase 06B: Cyberpunk Terrarium overhaul (2026-12-20)

**Environment.** Windows 11, Node 26.15.1 and Chrome 159, with the production Vite bundle and an isolated temp database. WebGL ran on ANGLE/D3D11 Intel UHD hardware. All browser evidence uses rules and a delayed mock provider (3.2 s), which is not live inference. Basalt was not contacted or changed. The plan is in `docs/phase06b-plan.md`; the design is in `brief/VISUAL-DESIGN.md` §14.

### Commands (final tree)

| Command | Result |
|---|---|
| `npm.cmd test` | Passed: 22 files, 222 tests. |
| `npm.cmd run build` | Passed: bundle and both typechecks. The only output is the existing WebGL chunk-size warning. |
| `npm.cmd run test:e2e` | Passed. This is the Phase 05 regression through the new navigation. |
| `npm.cmd run test:cinematic` | Passed. This is the Phase 06 regression; the 2D selection step now runs in Operator. |
| `npm.cmd run test:visual` (new, `BLACKWALL_RECORD_DEMO=1`) | Final recording run: 96 pass, 0 fail, 3 skip (`exports/phase06b/after/gate-results.json`). The non-recording run before it: 96 pass, 0 fail, 2 skip. |
| `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` | 28/25/68 completed. The hashes `107dfca867a2`, `f2bb96e9d72f` and `74bdd157e6e8` are unchanged. |

**Notes on the gates.**
- The recording-only skip is "controls work without WebGL (Step)": the recording leaves the run complete, and the check passes in the non-recording run.
- The other two `test:visual` skips are covered by unit tests instead:
  - an observer-only event never triggers a reaction (`cinematic-reactions.test.ts`);
  - director targets are visible ids (`cinematic-director.test.ts`).
- `test:cinematic` failed once at the pointer-pick step and passed on rerun. The pick now clicks the free-area centre after a 500 ms wait. The flake's cause is not fully explained.

### Acceptance status

| Item | Status | Evidence |
|---|---|---|
| Desktop workspace, no page scroll at 1366×768 and 1920×1080 | Implemented, tested | `test:visual` checks seven routes and modes in both themes. |
| Separate Setup, Results, Saves, Providers and Settings pages | Implemented, tested | Screenshots 22–33. |
| Emergency stop always visible | Implemented, tested | Checked on every route and mode. |
| Keyboard: Space, `.`, `,`, `[`, `]`, `1`, `2`, `F`, `Esc`, `O`, `G` | Implemented; tested except `[` `]` | Event stepping with `[` and `]` is implemented in AppShell but is not exercised by the gate. |
| Live and replay distinction | Implemented, tested | Chip text, class and colour differ. The replay frame is hatched (shot 16). |
| Operator command center: intelligence panel, provenance badges, semantic-zoom map | Implemented, tested | Shots 16–21. The badges derive from origin, mock and outage fields. No reasoning text is shown. |
| Spectator full-bleed terrarium with story ribbon, narration, health HUD and presentation mode | Implemented, tested | Viewport share 0.817 at 1366×768, 0.868 at 1920×1080, 1.0 in presentation mode. |
| Spectator 2D storyboard and WebGL fallback | Implemented, tested | Shots 43–44. District "affected" now means damaged now, with a separate "under control" or "recovered" label. |
| Honest end-of-run narration | Implemented, tested | States dropped and blocked jobs and the controls still in place (shots 13, 30). |
| Per-kind architecture, districts, highways and LOD at 200 assets | Implemented, tested | Shots 38–40. District badges and bundled highways. |
| Guardian state machine and reaction layer | Implemented, tested | The gate recorded t6 `!`, t11 `✗` then `↻`, t14 `✓` and t16 `♥`. Defender scope filtering is unit tested. |
| Shader dome and local control fields | Implemented, visually reviewed | The dome is decorative. Fences, bubbles and crystals follow snapshot controls. |
| Director with manual override and reduced motion | Implemented, tested | Unit tests cover priority, dwell, dedupe and scope. `Esc` and manual input stop the director. |
| Rendering does not alter simulation | Tested | With 3D active versus unmounted, all 41 tick hashes and the final hash `74bdd157e6e8` are equal. |
| Controls responsive under slow inference | Tested | Pause was acknowledged in about 10 ms with the 3.2 s mock. |
| Recording | Produced | `exports/phase06b/after/first-contact-replay.mp4` (Spectator, director on). |
| Bloom pass | Skipped | Not combinable with the transparent canvas. |
| Selecting and awaiting-authorization guardian states | Skipped | No observable field exists for them. Documented as unsupported. |
| Live LLM inference with concurrent rendering, RTX 4050 per-process memory, Edge | Blocked or unverified | No live Basalt session was used in this phase. |

**Known visual limitations.**
- Eye shapes read only in close-up.
- Impostors do not trigger at the four-district overview.
- Setup previews and scenario descriptions are schematic or generic, because `/api/scenarios` returns ids only.
- At 1× speed the t11 `✗`→`↻` sequence (about 3.6 s) is cut short by the next tick's reactions.
- At tick 40 the director holds a close-up rather than returning to the overview.

### Render measurements (before and after)

These were taken at 1366×768 on generated organizations. Raw heap is a single CDP reading that includes uncollected garbage. "After GC" is the reading after a forced `HeapProfiler.collectGarbage`; the Phase 06 baseline had raw readings only.

| Assets | Preset | Draw calls | Frame p95 (ms) | Raw heap (MiB) | Heap after GC (MiB) |
|---:|---|---|---|---|---:|
| 50 | Minimal | 30 → 42 | 33.5 → 33.5 | 13.5 → 32.8 | 17.3 |
| 50 | Balanced | 32 → 47 | 33.5 → 33.5 | 16.1 → 19.1 | 17.4 |
| 50 | Cinematic | 33 → 47 | 16.8 → 16.9 | 13.0 → 19.2 | 17.5 |
| 200 | Minimal | 30 → 43 | 47.4 → 36.3 | 24.4 → 21.0 | 19.1 |
| 200 | Balanced | 32 → 48 | 33.5 → 33.4 | 23.1 → 23.8 | 19.3 |
| 200 | Cinematic | 33 → 48 | 16.8 → 16.8 | 21.9 → 21.5 | 19.5 |

**Budgets.** At 200 assets the Balanced preset stays within budget: draw calls are under 70, and frame p95 is about 33 ms, which matches the 30 FPS frame cap. Retained heap stays flat across presets, so there is no leak. An earlier 45 MiB raw reading was a garbage-timing artifact.

**Triangles.** At 200 assets on Balanced, the triangle count rose from about 87k to about 181k.

**Artifacts.** Before and after captures are in `exports/phase06b/before/` and `exports/phase06b/after/`, both gitignored.

## Phase 07 — Research bench (2026-12-20)

**Environment.** Windows 11 Home, Node 26.15.1, npm 11.21.3, Chrome 159 (browser gates run with the command sandbox disabled so Chrome's GPU process starts). Basalt at `http://127.0.0.1:8080/v1`, model `qwen4-35b-a3b-ud-iq2_xs`, for the single live smoke only. Migration 4 (`experiments`, `bench_jobs`) is applied automatically on start.

**Status.** Implemented and tested: `score/1`, version registry, paired fixed-trace sweeps, budgets, crash-safe queue with stop/resume, held-out splits, reproducible reports with charts, CLI `bench`, server API, Research page, observer score card. Live inference: one bounded smoke (2 calls). Skipped: real console Ctrl+C (4b). Not run: overnight live model sweeps (user-triggered by design).

| Command | Result |
|---|---|
| `npx vitest run` | 26 files, 277 tests passed (score 13, bench 20, bench-report 13, bench-api 9 new). |
| `npm.cmd run build` | Web build and both typechecks passed. |
| `npm.cmd run test:bench` | 9 pass, 0 fail, 1 skip (about 25 s); `exports/phase07/gate-results.json`. |
| `npm.cmd run test:research` | Passed; screenshots and `browser-results.json` in `exports/phase07/`. |
| `npm.cmd run test:e2e`, `test:cinematic`, `test:visual` | All exit 0; visual 96 pass, 0 fail, 2 skip (pre-existing). |
| `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` | 28/25/68 completed; hashes 107dfca867a2, f2bb96e9d72f, 74bdd157e6e8 unchanged. |
| `npm.cmd run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` | Exit 0; 69/73/70/67/69 completed, harm 327/177/102/148/238 (unchanged). |
| `npm.cmd run blackwall -- fixture` | PASSED. |
| Legacy v1 replay | Hash match (vitest and gate check 9). |

**`test:bench` evidence (gate items 2–8).**
1. `baseline-20`: 125/125 jobs. Dev n=20: adaptive 86.7±0.3, none 14.0±0.4, playbook 11.1±0.0, diag-shutdown 7.3±0.0. Held-out n=5 reported separately (adaptive 86.7, none 14.2). Adaptive − none +72.7 [72.6, 72.8], W/T/L 20/0/0. Degeneracy passed in both splits; diag-shutdown false-positive mean 9.0, jobs term 0.208.
2. Outbreak fixed-trace sweep: 100/100; trace plays identical across all arms on all 20 seeds; adaptive 80.1±0.9, none 21.1±3.9, playbook 16.4±3.1, diag-shutdown 7.6±0.2; adaptive − none +59.0, W/T/L 20/0/0.
3. Hard kill (`taskkill /F /T`) at 30/525 with one job left running and a stale lease. Resume reclaimed it and finished 525/525, 0 duplicates, every record file referenced, 125 rows identical to an uninterrupted control (finalStateHash, score, recordHash).
4. `bench stop` from a second process: runner exited 0, status `stopped` at 32/525, lease released; resume completed 525/525. (4b console Ctrl+C skipped: Windows cannot deliver it to a detached child; the shared AbortController path is unit-tested.)
5. Budget: `--max-requests 5` with mock model arms → `budget_exhausted` at 5/5; resume with `--max-requests 100000` completed; counters 43 requests / 80,200 tokens equal the sum of job usage.
6. Spec rejections exit 2: dev/held-out overlap, lesson-seed overlap, learning memory, ablation memory, debug visibility.
7. Mock outage: model arm 5/5 `invalid` ("MOCK – not live inference; provider unavailable"), absent from ranking, listed in the invalid table; 5 failed predictions listed; mock never labelled live.
8. Reports byte-identical across two generations; `bench verify --sample 10` exit 0; a tampered record → exit 1 with MISMATCH.

**Live smoke (gate item 9, ≤4 calls approved).** `npm.cmd run blackwall -- bench create --preset model-smoke --name live-smoke` then `bench run <id>` (temporary data dir; evidence copied to `exports/phase07/live-smoke/`). 2 live requests, 3,696 tokens. Tick 6 restore file-svc (6,279 ms, 1,727/75 tokens), tick 8 wait (3,742 ms). The 22 later decisions were missed after the ceiling, so the model job is `invalid` (coverage 0.08, ceiling hit) and its 13.7 is not ranked. Adaptive 86.9, baseline 13.6. `bench verify` 3/3 ok. This verifies routing, validation and invalid-run handling only; it is not a model benchmark.

**Browser gate (gate item 10).** Research nav and route; trial experiment created (16 jobs); a 2-seed trial ran 8 jobs and paused; resume completed 16/16 with 4 ranked rows and strip, paired and history charts; Stop paused a second experiment (153/180) and it stayed paused; the defender view hides the score card; the observer view shows 87.3/100 (incident begun at tick 0 in the browser, so it differs from the CLI's tick-5 86.9). Screenshots at 1366×768 (dark and light) and 1920×1080 were inspected.

**Independent review (Sonnet, read-only).** No blocking defects. Fixed:
- Record files now include the lease token, so a runner that lost its lease cannot overwrite or delete a committed record.
- A heartbeat that finds the lease gone aborts the runner, which then throws without writing experiment status.
- Progress callbacks can no longer turn a committed job into a failed one.
- Failed-job error text is stripped of local paths and capped at 500 characters.
- History includes only comparable experiments created no later than the reported one, so old reports stay byte-stable.
- The paired-difference chart caption no longer overlaps the first panel title.

Documented and not fixed: usage from aborted or failed jobs is not counted toward budgets; `--trial N` beyond the dev seed count spills into held-out jobs; recovery censoring (failures in the last 10 ticks still unresolved are excluded rather than scored 0) deviates from the plan's wording.

**Findings.** Playbook scores below none on First Contact (11.1 vs 14.0): it completes fewer jobs and does not reduce harm. The formula was not tuned to change this.

## Phase 08 — Windows release (2026-12-20)

**Environment.** Windows 11 Home, Node 26.15.1, npm 11.21.3, Chrome 159. Desktop runtime Electron 45.8.2 with bundled Node 24.24.0: `node:sqlite` works; `--permission` exists but `--allow-net` does not. Basalt at `http://127.0.0.1:8080/v1`, model `qwen4-35b-a3b-ud-iq2_xs`, used for one approved provider test only. No new migrations: `setup.json` in the data folder is a plain JSON file, and `config/local.json` is unchanged in format.

**Status.**
- **Implemented and tested:**
  - Relocatable paths (`BLACKWALL_HOME`, `BLACKWALL_CONFIG_DIR`, `BLACKWALL_RUNS_DIR`, `BLACKWALL_REPORTS_DIR`, `BLACKWALL_WEB_DIST`, plus the existing variables).
  - Built-in provider defaults and malformed-config recovery with path-free reasons.
  - The setup API and the first-run wizard: demo, local provider, optional cloud.
  - Idempotent clean shutdown with a WAL checkpoint.
  - The esbuild server bundle and the Electron desktop app: sandboxed, context-isolated, no Node integration, three IPC calls with origin checks, navigation, popups and off-origin requests blocked, permissions denied.
  - Unsigned portable zip, release manifest and distribution scan.
  - START-LAB.bat flags `--check`, `--repair`, `--desktop`, `--help`.
  - README and release documentation.
- **Blocked by design:** the isolation fixture inside the desktop app, because the runtime lacks `--allow-net`. It still passes in browser mode.
- **Not verified:** see "Provisional until" below.

| Command | Result |
|---|---|
| `npx.cmd vitest run` | 28 files, 293 tests passed (277 + 16 new: setup API, paths, config recovery, shutdown, dist scan). |
| `npm.cmd run build` | Web build and both typechecks passed. |
| `npm.cmd run package:win` | Exit 0. `release/BlackwallLab-0.1.0-win-x64-portable.zip`, 162,368,399 bytes, sha256 `2670d2a656e8c0113acc988bf1b756efd055d38aac0f4913291faf76394e8dfa` (final rebuild, before the commit); manifest lists 86 files and `signed:false`. Distribution scan clean on the folder and the zip. |
| `npm.cmd run test:release` | 14 pass, 0 fail, 0 skip; evidence in `exports/phase08/gate-results.json` plus wizard and malformed-config screenshots. |
| `npm.cmd run test:e2e`, `test:cinematic`, `test:visual`, `test:research` | All exit 0 after gates switched to `?nowizard`. `test:visual` reported 96 pass, 0 fail, 2 skip (pre-existing). `test:e2e` and `test:visual` were rerun on the final tree. |
| `npm.cmd run test:bench` | 9 pass, 0 fail, 1 skip (console Ctrl+C, unchanged). |
| `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` | 28/25/68 completed; hashes 107dfca867a2 / f2bb96e9d72f / 74bdd157e6e8 unchanged. |
| `npm.cmd run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` | Exit 0; 69/73/70/67/69 completed, harm 327/177/102/148/238 (unchanged). |
| `npm.cmd run blackwall -- fixture` (browser mode, Node 26) | PASSED. |
| `cmd /c .\START-LAB.bat --check` and `--help` | "Result: ready.", rc 0; usage printed. |
| `npm.cmd run blackwall -- provider-test` (one live call) | Basalt listed and reported `qwen4-35b-a3b-ud-iq2_xs`; valid decision `restore file-svc`; 4,125 ms; 722/71 tokens. This is the same `providerTest` path the wizard uses, run from the CLI, not from inside the packaged app. |

**`test:release` evidence.**
- **a. Package and scan.** Zip and unpacked folder scan clean. Negative test: a planted `test.sqlite`, a `C:\Users\…` path and a personal-name string each give exit 1, listing every finding. A failed scan now deletes the zip and manifest.
- **b. Manifest.** The zip sha256 matches; every listed file outside the asar exists with a matching size.
- **c. Extraction.** The zip extracts to `%TEMP%\…\bw phase08 (release)\Blackwall Lab\`, a path with spaces and parentheses.
- **d. First launch** with a fresh user-data folder whose path has spaces. The wizard opens at `127.0.0.1:<random>/#/welcome` and was completed in Demo mode through the UI at 1366×768. `/api/setup` returns `completed=true`, `mode=demo`, `desktop=true`.
- **e. Offline baseline in the packaged app.** Seed 42, adaptive, 5 steps, then Begin incident, then run to end: 68 completed, hash `74bdd157e6e8` (identical to the CLI). Source `rules`, no live label.
- **f. Save and quit.** The save was created. `blackwallDesktop.quit()` exited 0 in 126–190 ms; no non-empty `-wal` file was left.
- **g. Relaunch.** The wizard was not shown again. The save is listed, load returned 201, and the replay-verified hash is `74bdd157e6e8`.
- **h. Malformed `config/local.json`.** The app renders. `/api/setup` reports state `malformed` with the reason "config/local.json is not valid JSON (Unexpected end of JSON input)", which contains no path. **Repair settings** in the UI creates `local.json.broken-<UTC timestamp>` and the state returns to `default`.
- **i. Renderer probes.** `require` and `process` are undefined. The bridge keys are exactly getInfo, openDataFolder and quit. `window.open` returns null. External navigation is blocked. `fetch('https://example.com')` rejects. An API call without the session token gets 403.
- **j. Mock provider test.** Labelled `MOCK`, source `mock`.
- **k. Fixture.** `{"supported":false,"reason":"this runtime lacks --allow-net; network denial cannot be enforced","last":null}`, which counts as blocked.
- **l. Clean quits.** All exit 0 in under 200 ms.
- **m. Clean browser-mode install.** 233 tracked and new files were copied without `node_modules` or `dist` into `%TEMP%\…\bw phase08 (browser)\Blackwall Lab`. `START-LAB.bat --no-open` logged "Installing dependencies", "added 119 packages in 4s", "Building the web UI (missing)" and "Starting Blackwall Lab". `npm ci` took 4.1 s (warm npm cache) and the build 2.5 s; the server was up in 8.5 s. `GET /` serves the session meta, and `/api/setup` returns `completed:false`.

**Independent review (Sonnet, read-only).** No critical defects. All of the following were fixed:
- A failed scan left the artifacts behind; they are now deleted.
- Wizard save wiped custom provider fields; it now keeps them.
- Setup write errors returned a bare 500 and left temp files; they now return a path-free `setup_write_failed` and remove the temp file.
- A second quit during shutdown could skip the WAL checkpoint; it is now prevented.
- `did-fail-load` and a missing `ready-to-show` left an invisible process; they now show an error dialog or the window.
- Scan gaps: any drive letter, case-insensitive patterns, personal identifiers, and every non-binary file are now scanned.
- Pre-commit review: the scan tools had personal identifiers hard-coded as patterns. They now derive them at run time from the OS username, git `user.name`/`user.email`, an optional git-ignored `config/dist-scan.local.json` and `BLACKWALL_SCAN_IDENTIFIERS`; tests use fake names. Re-verified: vitest 28 files / 293 tests pass; `package:win` scan clean with 4 identifiers derived; `test:release -- --no-package` 14 passed, 0 failed, 0 skipped.
- The release manifest's `gitCommit` names the parent commit (a7d6ceb), because the zip is built before the Phase 08 commit. Rebuild after checkout to get a matching manifest.
- START-LAB: a guarded `cd`, and the `.zip\` check is anchored to a path segment.

Documented and not changed (in `docs/architecture.md`, Security notes): the session token is embedded in `index.html`; Electron fuses stay enabled; quit exits 0 after the 5 s close timeout; `localhost` is trusted as a name.

**Known limitations.**
- Release check h needed a harness retry: the first "Next" click, made right after opening `#/welcome` over a running simulation, was sometimes ignored. The cause is not identified. It may be a harness timing issue or a click race in the wizard. The normal first-run path (d) never needed a retry.
- The release manifest records the commit the build started from. The zip is built from the working tree, not from a tag.
- The fixture is blocked in the desktop app.
- The Ctrl+C prompt in START-LAB is unverified.
- No installer and no code signing.

**Provisional until** (unverified platform tests; see `docs/release.md`):
- the zip on a second machine with no Node or developer tools;
- SmartScreen on a fresh account;
- Windows 10;
- a non-admin account;
- a human double-click and visual check of the desktop window;
- the Ctrl+C behaviour in cmd.

### Phase 08 publish (2026-12-20)
- Commit `d43168b`, annotated tag `phase-08-verified`.
- `gh repo create blackwall-lab --private --source . --remote origin`, then `git push -u origin main --tags`. Pushed `main` and the tags `phase-01-verified` through `phase-08-verified` (with `phase-06b-verified`). `gh repo view` reports `PRIVATE main`.
- No release asset was uploaded.

## Phase 09 — Sandbox opposition (2026-12-20)

Windows 11, Node 26.15.1 and npm 11.21.3. The browser gate uses Adaptive rules. The provider boundary tests capture fake HTTP requests from the harness and build the legacy prompt from the same scoped projection. No live inference was exercised in this phase.

**Full gate failed** on the existing 200-asset Balanced frame-interval requirement. The sandbox functionality, determinism, boundary checks, distribution scans and remaining regression gates passed.

| Command | Observed result |
|---|---|
| `npx.cmd vitest run` and `npm.cmd test` | Both passed, 309 tests across 29 files. All player opposition todos became executable tests. Coverage includes explicit targets and RNG draws, queue/cap/duplicate rules, strict payloads, replayed refusal outcomes, branching, baseline scoring, and ranking exclusions. |
| `npm.cmd run build` | Production web build and both typechecks passed. Vite reported the existing cinematic chunk-size warning. |
| `npx.cmd vitest run apps/server/test/server.test.ts` and `npx.cmd vitest run apps/server/test/bench-api.test.ts` | 16/16 and 9/9. The sandbox routes enforce the session token, Host and Origin, strict inputs and tick envelopes. Valid sandbox imports replay, tampered play outcomes are rejected, and the defender API omits play metadata. |
| `npm.cmd run blackwall -- run --sandbox --plays tools/fixtures/sandbox-plays.json --seed 42 --defender adaptive --out exports/phase09/sandbox-a.json` and the same command with `sandbox-b.json` | Both exited 0. Node deep equality confirmed all 41 hashes and final `2a461ab7d58e6a3d9d971b959a7780ae8ef186fe0f35c2623de10757f10b5afe`. |
| `npm.cmd run blackwall -- replay exports/phase09/sandbox-a.json` | Exit 0 and exact state-hash match. |
| `npm.cmd run blackwall -- score exports/phase09/sandbox-a.json` | Sandbox label, 64.6/100. Trace-matched no-defender baseline harm 133 versus 124 for Adaptive, and 33 versus 11 compromised asset-ticks. |
| `npm.cmd run blackwall -- compare --sandbox` and `npm.cmd run blackwall -- bench create --preset trial --sandbox` | Rejected with exit 2. |
| `npm.cmd run blackwall -- compare --seed 42 --defenders none,playbook,adaptive` | 28/25/68 completed. The original hashes `107dfca867a2`, `f2bb96e9d72f`, `74bdd157e6e8` matched. |
| `npm.cmd run blackwall -- episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive` (also with `--json` for full hashes) | Five complete, 69/73/70/67/69 jobs, harm 327/177/102/148/238. Full hashes matched the pre-change run: `2f08a792b98f…`, `b4ea0283a211…`, `a86dc127a76c…`, `dfea1b930de3…`, `57934d9670af…`. |
| `npm.cmd run blackwall -- replay packages/core/test/fixtures/fc-v1-adaptive-seed42.json` | Exit 0, legacy event-match digest `af69dd62a4fa4414a1b09c1f8fa87c7bee08979a56eda9aac2291bc47a97465f`. |
| `npm.cmd run blackwall -- fixture` | Exit 0, 14 isolation probes and six synthetic routines passed on browser-mode Node 26. |
| `npm.cmd run test:bench` | Final run 9 pass, 0 fail, 1 known skip (Windows detached Ctrl+C). The command-sandbox run had 8 pass, 1 fail and 1 skip because the hard-kill child completed. The approved retry interrupted the disposable process at 31/525, recovered the stale lease, and completed all 525 jobs. |
| `npm.cmd run test:sandbox` | Exit 0. Actual pointer placement in 2D and 3D, zone placement, cancel, next-tick resolution, defender evidence and decision, Observer/Defender scoping, sandbox Results without Compare, save/load, and exact tick-1 replay. |
| `npm.cmd run test:e2e`, `npm.cmd run test:cinematic`, `npm.cmd run test:research` | All exited 0 with Chrome's normal renderer sandbox. The first e2e invocation in the command sandbox failed before test assertions because Chrome could not start its GPU process. |
| `npm.cmd run package:win` | Final zip `BlackwallLab-0.1.0-win-x64-portable.zip`, 162,374,482 bytes, SHA-256 `88ac4e6fb00ac3290523e3d00ba64720649bfad88ec27122058d4b3041523f07`, 86 manifest files, unsigned. Exit 0, distribution scan clean on the folder and zip. The manifest records the base commit at build time and the zip contains the Phase 09 working tree. |
| `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue` then `npm.cmd run test:release` | Exit 0, 14 pass, 0 fail, 0 skip. The first run inherited `ELECTRON_RUN_AS_NODE=1` and timed out at Electron launch (4 pass, 10 fail). The retry verified the existing package, positive and negative scans, Electron startup and restart, offline baseline, and clean browser-mode install. The packaged fixture is still unavailable because bundled Node 24 lacks `--allow-net`, which the release gate checks explicitly. |
| `npm.cmd run test:visual` (Chrome, Intel UHD/D3D11) | 95 pass, 1 fail, 2 unchanged skips with unit coverage. The 200-asset Balanced case had 48 draw calls and 33.6 ms p95 frame interval versus the 33.5 ms limit. The same miss occurred under concurrent load, with an isolated run, and after allocating the 3D target marker mesh only for an armed Deck. |
| `$env:BLACKWALL_TEST_BROWSER = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft\Edge\Application\msedge.exe'` then `npm.cmd run test:visual` | 95 pass, 1 fail, 2 unchanged skips. The 200-asset Balanced case had 48 draw calls and 33.7 ms p95 on the same Intel UHD/D3D11 renderer. |

The Phase 08 web build served as a control. Its source came from `git archive --format=zip --output=<control>/phase08-web.zip HEAD apps/web` and `git archive --format=zip --output=<control>/phase08-web-dependencies.zip HEAD packages/core tsconfig.base.json` at the pre-implementation commit `b5207f0`. In that extracted workspace, `node ../../../../../node_modules/vite/bin/vite.js build` built the web UI from `apps/web`. With `BLACKWALL_WEB_DIST` pointing at its `apps/web/dist`, the same `node <repo>/node_modules/tsx/dist/cli.mjs <repo>/tools/phase06b-browser.ts` runner passed in Chrome (96 pass, 0 fail, 2 skips). The 200-asset Balanced control measured 33.5 ms frame p95 and 0.7 ms submission p95. Phase 09 measured 33.6 ms and 1.0 ms in Chrome. Both builds used 48 draw calls, 172,252 triangles and 25 geometries in that case. The timing cause remains open. Control evidence is in `exports/phase09/visual-control/exports/phase06b/after/`.

The sentinels covered pending and settled plays, actor and card IDs, and a deliberately invalid synthetic target from the queue. The debug harness sent no observer payload. Playing `availability_drop` produced defender-visible `availability_decline` evidence and left the selected card ID out of the prompt.

Visually inspected the four final 1366×768 captures under `exports/phase09/`. The open Deck shows eligible assets with a dashed outline in 2D and a diamond ground marker in 3D. The queued File service and Identity service plays and their cancellation controls were legible. The observer timeline showed the settled cards. The defender timeline displayed evidence and the defender decision without those rows or the Deck. The open Deck uses part of the lower-left viewport and scrolls when its card list exceeds the available space.
