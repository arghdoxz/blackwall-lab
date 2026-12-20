# Checkpoint — Phase 07 (Research bench)

- **Objective:** scoring (`score/1`), version registry, paired seed sweeps, cumulative budgets, crash-safe checkpointed queue with stop/resume, held-out splits, reproducible reports with history charts, CLI + web Research page.
- **Approved plan:** `docs/phase07-plan.md` (source of truth for scope and the gate).
- **Approvals granted with the plan:** CLI + offline HTML report + web Research page that can start/stop/resume; at most 4 bounded live Basalt calls for the smoke. `k_tmp.ts` is never committed.

## Status
- [x] 1 Checkpoint and plan copy
- [x] 2 Core `score.ts`, `versions.ts`, baseline helper + tests (13 tests; seed 42 scores none 13.6, playbook 11.1, adaptive 86.9 — playbook < none is a real finding; signature = fixed-denominator terms + scheduled weight + baseline key)
- [x] 3 Bench store (migration 4), queue, diag-shutdown, CLI + tests (253 tests total; apps/server/src/bench/*, apps/cli/src/bench.ts)
- [x] 4 Report/statistics/HTML SVG + determinism test (266 tests; packages/core/src/charts.ts, bench/{stats,report,render,verify}.ts)
- [x] 5 Server API, Research page, Results score card, browser check (275 tests; `npm run test:research` passes, screenshots in exports/phase07/; observer score 87.3 — incident begun at tick 0 in the browser)
- [x] 6 `tools/phase07-bench.ts` (`npm run test:bench`: 9 pass, 1 skip = console Ctrl+C on Windows) and live smoke
- [x] 7 Independent review and fixes (lease-token record names, lease-loss abort, error sanitising, comparable/stable history, progress isolation; 277 tests)
- [x] 8 Docs, commit, tag (all gates green on the final tree; see docs/verification.md Phase 07)

## Next exact task
Phase 07 is complete and tagged `phase-07-verified`. Next: Phase 08 (Windows release), see HANDOVER.md.

## Live smoke evidence (stage 6 item, done early)
`bench create --preset model-smoke --name live-smoke` → exp-8eb8165429 (temp data dir), `bench run`: Basalt `qwen4-35b-a3b-ud-iq2_xs`, 2 live requests (cap), 3,696 tokens. t6 restore file-svc (6,279 ms, 1,727/75 tok), t8 wait (3,742 ms). 22 later decisions missed after ceiling → job `invalid` (coverage 0.08, ceiling hit), score 13.7 not ranked. adaptive 86.9, baseline 13.6. `bench verify` 3/3 ok. Copies in exports/phase07/live-smoke/.
