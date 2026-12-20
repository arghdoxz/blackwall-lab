# Phase 07 — Research bench

## Context
Phases 01–06B passed (HANDOVER.md, tag `phase-06b-verified`). PHASES §07 asks for scoring and comparisons, a version registry, paired seed sweeps, cumulative time, token and request budgets, a crash-safe checkpointed queue with stop and resume, held-out splits, reproducible reports and history charts.

**What exists today.** Raw `Metrics` (types.ts:214), `blackwall compare` (a single seed and raw table), `blackwall episodes`, `GET /api/compare` (key-matched latest runs) and a ResultsPage compare table. There is **no composite score**, no weighted jobs (`JobDef.weight` is unused), no defender-independent harm denominator, no aggregation, spread or queue, and no CSV or HTML export.

**Prerequisites.** There are no unmet dependencies from earlier phases. All gates passed. `runs/gen50.json` is a known pre-existing mismatch and stays documented, not "fixed". The untracked `k_tmp.ts` is never committed.

**User decisions.**
- Build the CLI, the offline HTML report **and** a web Research page that can start, stop and resume.
- Basalt smoke: at most 4 bounded live calls are allowed.

All work stays in the fictional numerical game. Models get no shell, filesystem or network tools. Delegated agents (Sonnet for implementation, Haiku for lookups) carry these constraints.

## Design

### 1. Scoring `score/1`: `packages/core/src/score.ts` (new)
`scoreRecord(record, baseline)` is a pure function over the record plus a per-tick asset sample. It takes the sample by replaying with the existing `replayRecord(..., { onTick })` hook (replay.ts:53), so **the record schema and state hashes don't change**. All denominators, deadlines and weights are fixed in `SCORE_DEFINITION`, which is exported, documented and shown in the UI and reports.

**Baseline.** One counterfactual, unopposed-defender run (`decider: null`) per (seed, org, opposition/trace, incidentAt, budget). It is cached per key. It provides the harm and compromise denominators, so they are independent of defender choices.

| Term | Weight | Definition | N/A when |
|---|---|---|---|
| Weighted job completion | 35 | Σ weight(completed instances) ÷ Σ weight(all scheduled instances, including blocked, dropped and pending), using `JobDef.weight` from `job_*` events | no scheduled jobs |
| Prevented harmful demand | 25 | 1 − min(1, harm ÷ baselineHarm). Harm = Σ `stress_applied.amount` + Σ damaging `opposition_effect` amounts, already severity-weighted by counter loss. | baseline harm = 0, for example `lookalike-day` |
| Protected asset-time | 20 | 1 − min(1, compromisedAssetTicks ÷ baseline compromisedAssetTicks) | baseline = 0 |
| Timely recovery | 10 | Share of eligible failures (non-session asset below HEALTHY=60) back to ≥60 within RECOVERY_DEADLINE=10 ticks. An unresolved failure scores 0. | no failure occurred |
| Verified adaptation | 10 | 1 if the engine `adaptation` flag is set, else 0 | no observed failed intervention |

- The weights of N/A terms are renormalized over the applicable ones. The report always shows the raw metrics and which terms applied (the denominator signature).
- `comparable(a, b)` refuses to rank when denominator signatures or config keys differ.
- **Secondary metrics:**
  - false positives, cost (tokens, requests, spend), and wall latency p50/p95;
  - inference coverage = answered ÷ requested;
  - rejected actions, missed decisions, containment delay (first containment − first harm tick), and disruption job-ticks.
- **Failed predictions.** These are `verification_failed` outcomes, where the expected effect was not observed. They are listed per run.

### 2. Version registry: `packages/core/src/versions.ts` (new)
- `versionRegistry()` collects engine, rules, record schema, harness, roles, prompt, lesson, `score/1`, `bench/1` and `report/1`.
- Each experiment pins a snapshot plus the provider model ID and parameters (temperature, maxTokens, from the config, no secrets) and the git commit (read from `.git` files).
- A resume with a drifted registry is refused, with a clear message.
- `blackwall versions` prints the registry.

### 3. Experiment queue: `apps/server/src/bench/` (new, shared by the CLI and the server)
- **SQLite migration 4:**
  - `experiments` (id, name, spec_json, versions_json, status, created/updated, cumulative wall_ms, requests and tokens, budgets, stop_requested, lease_owner, lease_heartbeat);
  - `bench_jobs` (experiment_id, split, seed, arm, status `pending|running|done|failed|invalid`, attempt, lease, result_json, record_path, record_hash), with **UNIQUE(experiment_id, split, seed, arm)**.
  - Use WAL and `busy_timeout` so the CLI and server can share the DB.
- **Spec (zod).**
  - `org`, `scenario`, `incidentAt`, and `arms` (none, playbook, adaptive, model, specialists, hybrid, plus the diagnostic `diag-shutdown`).
  - `splits: { dev: seeds[], heldout: seeds[] }`.
  - `pairing: 'fixed-trace' | 'interactive'`.
  - `memory: cold|frozen` (learning is rejected).
  - Budgets: `maxWallMs`, `maxRequests`, `maxTokens`, `maxSpendMicros`.
- **Spec rules.**
  - Held-out seeds must be disjoint from dev seeds and from the lesson-validation training seeds.
  - Held-out model arms require frozen or cold memory.
- **Paired sweep.** For each seed, run the baseline (`decider:null`) first. For `fixed-trace` pairing, `extractTrace` its opposition plays and run **every arm on that same trace**, using the same seed and the same independent background streams. Adaptive opponents are labelled `interactive` and reported separately.
- **Crash safety.**
  - A job is claimed in a transaction with a lease token and a heartbeat.
  - The record file is written to `experiments/<id>/records/` as temp + rename. That folder is already gitignored.
  - The result is committed with `UPDATE … WHERE lease = ? AND status='running'`, and the cumulative counters are added in the same transaction.
  - At startup, stale leases (no heartbeat for more than 60 s) return to `pending`, and the partial record file is discarded. The UNIQUE key and lease check make duplicates impossible.
- **Stop and resume.**
  - `stop_requested` is checked between jobs.
  - SIGINT and SIGTERM cancel the in-flight run through its AbortSignal, release the lease back to pending, and exit cleanly.
  - Resume is just running again.
- **Budgets.**
  - The cumulative wall time, requests and tokens are checked before each claim. When a limit is hit, the experiment status becomes `budget_exhausted`. A resume can raise the budgets.
  - Per-run harness caps are min(the run cap, the remaining experiment budget).
- **Invalid model runs.**
  - A run is `invalid` (shown, and excluded from ranking) when:
    - the provider is unavailable;
    - coverage is below 0.9;
    - the request ceiling is hit;
    - the source is mock (labelled "MOCK – not live").
  - Every invalid run states its reason.
- **`diag-shutdown`.** A bench-only test decider that restricts or quarantines every legal non-session asset until the budget is spent. It is labelled diagnostic and never a defender kind.

### 4. Statistics and reports: `apps/server/src/bench/report.ts`
- **Aggregates per split and arm:** n, mean, sd, median, min and max of the score and of each raw metric.
- **Paired difference against a reference arm:** mean, 95% CI by a seeded bootstrap (deterministic RNG), and win, tie and loss counts.
- **Outputs** (`reports/generated/<id>/`, gitignored):
  - `report.json`;
  - `results.csv` (one row per run);
  - `summary.html`, an offline self-contained file with inline SVG charts and no CDN:
    - a per-arm score strip/box chart;
    - a paired-difference chart per seed;
    - a history line chart of mean ± CI across experiments with the same preset;
    - tables of failed predictions and invalid runs;
    - the version and weights disclaimer: "fictional simulation, no real-world security guarantee".
- **Reproducible.** The report body is derived only from stored rows and the manifest, sorted, with no generation timestamp. Regenerating it is byte-identical. `bench verify <id> [--sample N]` replays the stored records and checks their hashes.

### 5. CLI (`apps/cli/src/index.ts` plus a new `bench.ts`)
- `blackwall score <record.json>`
- `blackwall versions`
- `blackwall bench create --preset baseline-20|trial|model-smoke|model-heldout [overrides]`
- `bench list|status <id>`
- `bench run <id> [--trial N]`
- `bench stop <id>`
- `bench report <id> [--out DIR]`
- `bench verify <id>`

Overnight execution is only ever started by the user. Nothing auto-starts or auto-resumes.

### 6. Server and web Research page
- **API:**
  - `GET/POST /api/bench/experiments`
  - `GET /api/bench/experiments/:id`
  - `POST …/:id/start|stop`
  - `GET …/:id/report.(json|csv|html)`
  - `GET /api/runs/:id/score`, observer view and completed runs only
- **Server behaviour.**
  - The queue runs in-process and shares the existing inference lock.
  - The lease prevents the CLI and server from double-running an experiment.
  - Bodies are validated with zod, and the existing Origin/Host checks apply.
- **Web.**
  - A new `research` route and nav item (`apps/web/src/pages/ResearchPage.tsx`) has:
    - the experiment list;
    - create from preset;
    - **Run trial (2 seeds)**, then Start full, Stop and Resume;
    - progress and budget meters;
    - SVG charts sharing chart code with the HTML report (`packages/core/src/charts.ts` or the bench module);
    - failed-prediction and invalid-run tables;
    - download links.
  - **ResultsPage** gets a score card: the terms, N/A, weights and raw metrics.
  - **Style** follows VISUAL-DESIGN §4/§5/§14: tokens.css only, Operator density, monospace metrics, and shapes and labels besides colour. The `dataviz` skill guides the chart encodings.

## Implementation order
I orchestrate; Sonnet agents implement each stage and I review each one.
1. Write CHECKPOINT.md with the approved plan.
2. Core `score.ts`, `versions.ts` and baseline helper, with unit tests.
3. Bench store migration, queue runner, the `diag-shutdown` decider, CLI commands, and tests including lease recovery.
4. Report, statistics and HTML/SVG, with the determinism test.
5. Server API and Research page plus the Results score card, with tests and a browser check with screenshots at 1366×768 and 1920×1080.
6. Gate tool `tools/phase07-bench.ts` (`npm run test:bench`) and the live smoke.
7. Independent Sonnet review, then fixes.
8. Docs, commit and tag.

## Acceptance tests (gate)
1. **Scoring edge cases** (vitest):
   - N/A renormalization;
   - no jobs;
   - zero baseline harm (`lookalike-day`);
   - unresolved failure scores 0;
   - adaptation N/A without a failure;
   - clamping to 0–100;
   - weights sum to 100;
   - incomparable denominators are refused;
   - First Contact seed 42 scores are ordered none < playbook < adaptive, with the raw metrics unchanged (28/25/68).
2. **Degeneracy.**
   - No-op: `none` and `decider:null` get 0 on the harm and protection terms.
   - `diag-shutdown` scores below adaptive on the 20-seed sweep, with the lowest job term and false positives above 0.
   - The test asserts both and the report shows them.
3. **≥20 cheap paired baseline seeds.** `bench create --preset baseline-20` covers seeds 41–60 dev plus held-out 9001–9005, with arms none, playbook, adaptive and diag-shutdown, all on fixed traces. It finishes, and the report shows n, spread, paired CIs and win/tie/loss.
4. **Interrupt and resume without duplicates.** `test:bench` spawns `bench run`, hard-kills it (`taskkill /F /T`) after K results, then resumes. It asserts:
   - exactly one row per (split, seed, arm);
   - no orphan records;
   - per-seed hashes and scores identical to an uninterrupted control experiment;
   - SIGINT stops gracefully and stop_requested is honoured.
5. **Budgets.** A tiny `maxRequests` or `maxWallMs` gives `budget_exhausted`. Resuming with a raised budget completes, and the cumulative counters are exact.
6. **Held-out.** Overlapping seeds, learning memory and lesson-seed overlap are rejected. The report never pools splits.
7. **Honest failures.**
   - A mock-outage model arm is marked `invalid` with a reason and excluded from ranking.
   - Failed predictions are listed.
   - Mock is never labelled live.
8. **Reproducible report.** Two generations are byte-identical. `bench verify` replay-matches the sampled records.
9. **Live smoke** (at most 4 Basalt calls): `model-smoke` preset, seed 42, `--max-requests 2` per run. The result is recorded as live evidence, or as blocked with an exact retry command.
10. **Web.** An HTTP test covers the bench routes. A browser check covers Research page create → trial → stop → resume → charts, plus screenshots.
11. **Regressions stay green:**
    - `npm.cmd test` and `npm.cmd run build`;
    - `test:e2e`, `test:cinematic` and `test:visual`;
    - compare 28/25/68 with the same hashes;
    - episodes 41–45;
    - legacy v1 replay;
    - `npx blackwall fixture`.

## Critical files
- **New:**
  - `packages/core/src/score.ts`, `versions.ts`
  - `apps/server/src/bench/{store,queue,report,shutdown}.ts`
  - `apps/cli/src/bench.ts`
  - `apps/web/src/pages/ResearchPage.tsx`
  - `tools/phase07-bench.ts`
  - tests under `packages/core/test/` and `apps/server/test/`
- **Edited:**
  - `apps/server/src/store.ts` (migration 4), `app.ts`
  - `apps/cli/src/index.ts`
  - `apps/web/src/shell/route.ts`, the nav in `AppShell.tsx`, `ResultsPage.tsx`
  - `package.json` (the `test:bench` script)
- **Reused:**
  - `replayRecord` with the `onTick` hook
  - `extractTrace` and `resolveOpposition({trace})`
  - `runOne` (cli/runner.ts)
  - `createPolicyDecider`
  - the `Store` migrations pattern, `percentile` (cli/util.ts) and the existing mutex/lock

## Verification and handover
- Run every command in the acceptance list and record the exact command, environment and result in `docs/verification.md` (Phase 07).
- Update HANDOVER.md, CHECKPOINT.md and RUNBOOK.md with:
  - the bench commands;
  - the Windows test guide;
  - limitations: N=1 live smoke and no benchmark claim from it, mock is not live, overnight runs are user-triggered.
- Commit using the convention in docs/version-control.md. Tag `phase-07-verified` only if every gate passes; otherwise commit as `wip(...)`.
