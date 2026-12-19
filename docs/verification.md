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
