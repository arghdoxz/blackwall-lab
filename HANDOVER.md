# Current project state

**Phase 01: complete, with the gate passed on live Basalt. Next phase: 02, Living organization.** The evidence is in docs/verification.md.

| Phase | Status |
|---|---|
| 01 Discovery and first playable model loop | done. Live gate passed 2026-12-19 (seed 42/43 compare with real Basalt decisions) |
| 02–08 | not started |

## Architecture (npm workspaces, TypeScript, run via tsx; no compile step except the web UI)
```
packages/core       pure deterministic engine (no I/O, no Date.now/Math.random)
  types.ts          contracts: DefenderProjection, Decision, Envelope, SimEvent, Metrics, versions
  world.ts          First Contact world: ~12 fictional assets, sess-07/sess-12, staff jobs + deps
  rng.ts            seeded named streams (background, stress)
  engine.ts         tick advance, stress cards, decoy session activity, verification, metrics, projection
  decision.ts       strict zod schema + validator (legal ids, visible evidence, budget, run/tick/revision, min verify tick)
  policies.ts       none / playbook / adaptive deciders
  run.ts            async Run controller: step, runToEnd, beginIncident, stop (abort + freeze), retryDecision, record()
  replay.ts         replays a RunRecord from recorded decisions (incl. retries), compares state hash
packages/providers  OpenAI-compatible adapter (Basalt preset), prompt builder (projection only), config loader
                    (loopback-only), listModels, providerTest, in-process mock server (MOCK label)
apps/cli            npx blackwall run|compare|replay|provider-test
apps/server         node:http on 127.0.0.1; session token in index meta → x-blackwall-session header;
                    Host/Origin checks; strict zod bodies; global inference mutex; per-tick snapshots; serves apps/web/dist
apps/web            React/Vite minimal console (setup, provider test, controls, defender/observer toggle,
                    timeline with before/after, job counts, compare table)
START-LAB.bat       Node ≥22 check → npm ci if needed → build if needed → start server → open browser
config/             local.example.json (committed); local.json (ignored) for overrides
runs/               saved run records (ignored)
```

**Key contracts**
- A decision is `{action, targetId, evidenceIds[], expectedEffect, verifyByTick, explanation?}` inside an envelope `{runId, tick, revision}`.
- Actions: wait, inspect, restrict, quarantine, suspend, restore, release, request_review.
- `projection.minVerifyByTick` gives the earliest allowed verification tick per action; restore needs tick+2.
- The record schema is `blackwall.run/1`. Versions are engine 0.1.1, rules/2, prompt/2. Bump them whenever simulation or prompt behaviour changes.
- Origins are `rules:playbook`, `rules:adaptive`, `model:<id>`, `harness` and `replay`. A failed inference becomes a `missed_decision` event; there is no rule fallback.
- The defender API view omits ground-truth-derived metrics. The observer view and `/api/runs/:id/record` carry the full truth and are for the human operator only.

## Commands
- Setup and run: `START-LAB.bat` (double-click), or `npm ci`, then `npm run build`, then `npm start` (http://127.0.0.1:5317/).
- Smoke test: `npm test` (49 tests), then `npx blackwall provider-test`, then `npx blackwall compare --seed 42 --defenders none,playbook,adaptive,model`.
- Without Basalt: `npx blackwall compare --seed 42 --defenders none,playbook,adaptive`, and `npx blackwall run --seed 42 --defender model --mock-provider` (labelled MOCK).
- Replay: `npx blackwall replay runs/<file>.json`.
- Shutdown: Ctrl+C in the server window, answering N to "Terminate batch job".
- Full details are in RUNBOOK.md.

## Basalt
- The read-only check was done in Phase 01. Basalt is the user-launched `C:\Programming\Basalt-Ada\run-basalt-qwen4.bat` (0.7.3). It serves OpenAI-compatible `http://127.0.0.1:8080/v1` with model `qwen4-35b-a3b-ud-iq2_xs`, one slot and no auth.
- These defaults are in `config/local.example.json`. Put personal overrides only in the ignored `config/local.json`.
- Requests send `reasoning_effort:"none"`, `response_format` json_schema, `max_tokens` 200 and temperature 0.2.
- Measured: about 3.4–7 s per decision, about 2.2–2.5k prompt tokens, about 100 completion tokens.

## Known limitations / changed assumptions
- **Model results:** live model runs are not deterministic (temperature 0.2), while replay is exact. With N=1 per seed there are no benchmark claims yet; that is Phase 07. On engine 0.1.1 the model beats none and playbook but trails adaptive rules.
- **Superseded result:** the engine 0.1.0 live result (model ahead of adaptive) is invalid because evidence identified the carrier. Decoys were added in 0.1.1.
- **Runtime scope:** turn mode only, so there is no real-time deadline mode yet. Runs live in server memory (max 40) and exports are JSON in `runs/`. SQLite persistence, save/load and branching are Phase 02.
- **Scenario and providers:** there is only one scenario (First Contact) and only a minimal UI (no graph, no 3D). Opponents are scripted cards, with adaptive opponents in Phase 03. There is one provider kind (OpenAI-compatible, loopback only); cloud adapters are Phase 04.
- **Untested:** the UI was browser-tested before the review fixes but not re-driven after them; the server tests cover the changed paths. START-LAB's automatic browser opening is untested (only `--no-open` was tested).
- **Ctrl+C:** in the .bat this triggers cmd's "Terminate batch job" prompt.
- **Retries:** network errors and timeouts are not retried; only invalid content gets one retry.
- **AGENTS.md:** this file (Codex instructions) appeared during the session. CHECKPOINT.md is maintained per its convention.

## Version control
- There is a local Git repository on `main` with no remote. Every phase or prompt session ends with a verified commit (pre-authorized), after all stale docs are updated. Never push or run destructive operations. The workflow is in docs/version-control.md.
- Commit only verified milestones, then tag passed gates `phase-NN-verified`.
- Commit naming and message format are defined in docs/version-control.md under "Commit convention" (the single authority), enforced by `.githooks/commit-msg` with the template `.gitmessage`. Activate them with `npm run git:setup` (repo-local config). The test count is now 49 (4 files, including `tools/test`).
- Check `git log --oneline --decorate` for the current checkpoints.

## Next exact task
Start Phase 02 in a fresh Plan Mode session with prompts/02.txt. Its first items:
- The seeded organization generator (12/50/200 presets).
- Persistent state via `node:sqlite` (check compatibility on Node 24.12; document any substitution).
- Save/load and snapshot branching built on `Run.record()` and `replayRecord`.
- Keep First Contact seed 42 as a curated preset, so its replay and the Phase 01 tests stay green.

No approvals are pending. No paid or cloud traffic has been used.
