# Checkpoint — Phase 06B (Cyberpunk Terrarium overhaul)

- **Objective:** presentation-layer overhaul. It covers the desktop workspace shell, distinct Operator and Spectator modes, the living miniature world, guardian state plus reactions, shader dome and containment, director, and Setup/Results pages. Engine, record schema, prompts and providers are unchanged.
- **Approved plan:** copied to `docs/phase06b-plan.md`. It is the source of truth for scope and the gate.
- **Approvals granted with the plan:**
  - milestone commits after each stage
  - the final commit includes the pre-existing edits to AGENTS, CLAUDE, PHASES and VISUAL-DESIGN; `k_tmp.ts` is never committed
  - Chrome sandbox escalation as in Phase 06
  - no new npm dependencies without asking

## Status
- [x] 0 Baseline: copied the Phase 05/06 artifacts to `exports/phase06b/before/` and added 12 `b-*.png` shots made with `npx.cmd tsx tools/phase06b-capture.ts`
- Streams A (stages 1–3, outside `cinematic/`) and B (stages 5–8, `cinematic/` only) were launched in parallel. Stream C (stages 4 and 9) starts after A. Stream D is test tooling.
- [x] 1 Design system (`apps/web/src/design/`)
- [x] 2 Shell and `useConsole` refactor
- [x] 3 Operator command center
- [ ] 4 Spectator, `story.ts` and storyboard fallback
- [x] 5 World architecture and districts (stream B; world.ts/architecture.ts/district.ts/actors.ts)
- [x] 6 Guardian, state machine and reactions
- [x] 7 Dome, containment and stage effects
- [x] 8 Director and framing (stream B; no bloom pass, see wip-B notes)
- [ ] 9 Setup and Results pages
- [ ] 10 Test tooling (`test:visual`), metrics and screenshots
- [ ] 11 Docs and final commit

## Modified files
Stream A: apps/web/src/design/*, shell/*, shared.tsx, useConsole.ts, App.tsx, main.tsx, styles.css, console.css, operations-map.css, OperationsMap.tsx, test/design-tokens.test.ts, tools/phase05-browser.ts, tools/phase06-browser.ts, tools/phase06b-captureA.ts

## Verification
(none yet)

## Next exact task
Stage 0 baseline.

## Continuation commands
- `npm.cmd test`
- `npm.cmd run build`
- `npm.cmd run test:e2e`
- `npm.cmd run test:cinematic`
