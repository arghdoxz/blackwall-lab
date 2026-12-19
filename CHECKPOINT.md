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
- [x] 4 Spectator, `story.ts` and storyboard fallback (stream C; screenshots exports/phase06b/wip-C)
- [x] 5 World architecture and districts (stream B; world.ts/architecture.ts/district.ts/actors.ts)
- [x] 6 Guardian, state machine and reactions
- [x] 7 Dome, containment and stage effects
- [x] 8 Director and framing (stream B; no bloom pass, see wip-B notes)
- [x] 9 Setup and Results pages (stream C; apps/web/src/pages/)
- [ ] 10 Test tooling (`test:visual`), metrics and screenshots
- [ ] 11 Docs and final commit

## Modified files
Stream A: apps/web/src/design/*, shell/*, shared.tsx, useConsole.ts, App.tsx, main.tsx, styles.css, console.css, operations-map.css, OperationsMap.tsx, test/design-tokens.test.ts, tools/phase05-browser.ts, tools/phase06-browser.ts, tools/phase06b-captureA.ts
Stream C: apps/web/src/story.ts, spectator/*, pages/*, Org.tsx (card picker), shell/SimulationPage.tsx, shell/pages.tsx, cinematic/CinematicView.tsx, cinematic/cinematic.css, test/story.test.ts, tools/phase06b-captureC.ts, tools/phase05-browser.ts, tools/phase06-browser.ts

## Verification
- B2 (cinematic polish): guardian scale constant ~1 with screen-space beacon and reaction halo, district badges and impostor LOD by viewport coverage, packets on bundled ribbons, distance-scaled effects and light shafts, light-theme materials, director dedupe; unit tests 212 pass, typecheck clean, 200 assets 48 draw calls and Balanced p95 33.4 ms; screenshots in exports/phase06b/wip-B2; test:cinematic reaches 2D selection step then fails on a shell/map selector owned by stream C (not 3D).

## Next exact task
**Update:** C and B2 are done, all four gates are green, and the C and B2 work is uncommitted. Two agents are now running:
- Polish: overlay safe-area framing, honest residual-disruption wording in Results and the end narration, storyboard glyph overlap, and setup preview tiles.
- Stream D: `tools/phase06b-browser.ts` plus `test:visual`, writing to `exports/phase06b/after/`.

After both, make milestone commit 2, review the after shots, update docs, and make the final commit.

Previous: milestone 1 is committed (`73a09b8`, stages 1–3 and 5–8). Two streams ran:
- Stream C: Spectator story overlays, storyboard 2D, presentation mode, and the Setup and Results pages.
- Stream B2: cinematic polish, covering guardian scale, district badges at 200 assets, bundled packets, reaction legibility, light theme and director exercise.

After both, run Stream D: `tools/phase06b-browser.ts` (`test:visual`) with the after matrix, the recording and metrics. Then review, update docs, and make the final commit.

## Continuation commands
- `npm.cmd test`
- `npm.cmd run build`
- `npm.cmd run test:e2e`
- `npm.cmd run test:cinematic`
