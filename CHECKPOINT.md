# Checkpoint

- Phase 03 is complete. The unattended episode gate passed. Phase 04 is next.
- The approved scope preserved the core and legacy First Contact path, completed numerical opposition and fixed traces, integrated the CLI and app, and verified the gate.
- Opposition runs use engine 0.3.0 and rules/3. The optional opposition fields extend `blackwall.run/2`. The defender prompt remains prompt/3. The app exposes opposition outcomes only in the observer view.
- Verification on Node 26.15.1 covered 151 tests, the production build, the five-episode gate, paired trace reuse, the loopback app workflow, the isolated fixture, legacy replay, and First Contact totals of 28/25/68. See docs/verification.md for exact outcomes.
- Browser UI interaction was unavailable. The built app and its API sequence were checked through loopback HTTP. Live Basalt inference was outside this phase's gate and was not rerun.
- Preserve the untracked pre-recovery `k_tmp.ts` smoke script and the ignored `runs/gen50.json` whose organization hash predates the current generator output.

## Continue from here

1. Read `prompts/04.txt` and Phase 04 in `brief/PHASES.md`.
2. Inventory existing defender visibility, prompt construction, provider routing and queues before adding role or memory interfaces.
3. Keep the current regressions green with `npm test`, `npm run build`, and `npx blackwall episodes --seed 41 --count 5 --scenario adaptive-duel --defender adaptive`.
