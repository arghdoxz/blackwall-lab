# Checkpoint: Phase 09 (Sandbox opposition), visual timing gate open

- **Objective:** a player-controlled opponent that plays existing cards on chosen zones or nodes, in sandbox style (no budget, same win, lose and score rules), with a hidden-from-defender boundary, exact replay and branch, a 2D and 3D deck UI, and exclusion from rankings and the bench.
- **Approved plan:** implement the player actor and per-tick queue, strict API and CLI inputs, exact replay and branches, sandbox-only score baselines, and the shared 2D/3D Deck. Verify the defender boundary and run the full Phase 09 gate in `docs/phase09-plan.md`.
- **Phase 08:** complete, tagged `phase-08-verified`, pushed to the private `origin` (`blackwall-lab`).

## Status
- [x] Plan, brief section, prompt, and a todo test scaffold (`packages/core/test/player-opposition.test.ts`)
- [x] 1 Core player actor (types, config, turn loop, targetId in resolve)
- [x] 2 Run queue, record, versions, replay, branch, sandbox label
- [x] 3 Information-boundary sentinel test (including debug and the availability evidence/card ID collision)
- [x] 4 Server routes (plays, cancel, deck) and the CLI `--sandbox --plays`
- [x] 5 Web: Setup option, Deck panel, 2D and 3D targeting
- [x] 6 Browser gate `tools/phase09-browser.ts` (`test:sandbox`) and screenshot inspection
- [x] 7 Docs and verification evidence

## Modified files
- Implementation spans `packages/core`, provider boundary tests, `apps/{server,cli,web}`, and `tools/fixtures/sandbox-plays.json`. Browser gate integration is in progress.
- Pre-change compare matched the three seed 42 hashes, Adaptive Duel episodes 41–45 ran successfully, and the legacy adaptive v1 fixture matched.
- Server tests 16/16, bench API tests 9/9, workspace typecheck, and CLI same-seed replay passed in targeted checks. The first core test pass caught an assertion counting ambient events as player refusals, now corrected for rerun.
- Full vitest passed 309/309 across 29 files and the build passed. Compare, episodes, adaptive v1 replay and isolation fixture matched. Sandbox browser gate passed on the final build. Four 1366×768 screenshots were inspected. E2E, cinematic, research, and bench gates passed after the applicable command-sandbox retries. Final package built and scans were clean.
- `test:release` passed 14/14 on the final package after removing the inherited `ELECTRON_RUN_AS_NODE=1` for the test process. The final build, 309 tests, sandbox, E2E, cinematic, research and package/scan passed again. Chrome's visual gate measured 33.6 ms against the 33.5 ms budget after making the target marker mesh lazy. Edge measured 33.7 ms. The full gate requires a WIP checkpoint.
- A Phase 08 frontend control passed on Chrome at 33.5 ms using the same runner and backend. Draw calls, triangles and geometry counts matched. The timing cause remains open.

## Next exact task
Profile the 200-asset Balanced frame interval on a clean Windows test session. Compare interval and submission p95 with the saved Phase 08 frontend control. Keep the 33.5 ms threshold and tag only after the full gate passes.

## Continuation commands
`npm.cmd run build`, then `npm.cmd run test:visual` without other browser suites running. See the Phase 09 evidence in `docs/verification.md` for the remaining checks.
