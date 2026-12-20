# Checkpoint: Phase 09 (Sandbox opposition), planned

- **Objective:** a player-controlled opponent that plays existing cards on chosen zones or nodes, in sandbox style (no budget, same win, lose and score rules), with a hidden-from-defender boundary, exact replay and branch, a 2D and 3D deck UI, and exclusion from rankings and the bench.
- **Plan:** `docs/phase09-plan.md`. Brief: `brief/PHASES.md` §09. Prompt: `prompts/09.txt`.
- **Phase 08:** complete, tagged `phase-08-verified`, pushed to the private `origin` (`blackwall-lab`).

## Status
- [x] Plan, brief section, prompt, and a todo test scaffold (`packages/core/test/player-opposition.test.ts`)
- [ ] 1 Core player actor (types, config, turn loop, targetId in resolve)
- [ ] 2 Run queue, record, versions, replay, branch, sandbox label
- [ ] 3 Information-boundary sentinel test
- [ ] 4 Server routes (plays, cancel, deck) and the CLI `--sandbox --plays`
- [ ] 5 Web: Setup option, Deck panel, 2D and 3D targeting
- [ ] 6 Browser gate `tools/phase09-browser.ts` (`test:sandbox`) and regressions
- [ ] 7 Docs, then commit and tag `phase-09-verified` only if the gate passes

## Modified files
None yet; implementation has not started.

## Next exact task
Read `prompts/09.txt` and `docs/phase09-plan.md`, present the plan for approval, then start step 1.

## Continuation commands
`npx.cmd vitest run`, `npm.cmd run build`, then the regression list in HANDOVER.md "Next exact task".
