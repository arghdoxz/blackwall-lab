# Phase 09 plan: Sandbox opposition (player-played cards)

Status: **planned, not implemented.** The scaffold is `packages/core/test/player-opposition.test.ts`: `it.todo` acceptance items that currently do nothing. The next agent implements this plan.

## Goal
The user plays the opposition by hand, in sandbox style. Like placing waves in a tower-defense game, they pick a card from the existing deck and drop it on a zone or on a specific node of the running company. The selected defender (none, playbook, adaptive or model) reacts as usual, and the user watches what happens.

Decisions already made by the user:
- **No budget or energy.** It is a sandbox.
- **Win, lose and score rules stay exactly as they are.** This phase adds no new victory conditions.
- **Play is sandbox style, not a competitive mode.**

## Hard constraints (carry into every delegated task)
- The game is offline and fictional. A play is `{cardId, zoneId, targetId?}`: an id from `CARDS` (packages/core/src/opposition/cards.ts), an abstract zone id `zone:<dept>` and a synthetic asset id. A play has no free text, no new card content written in a real-world attack style, no operational steps, and no network or shell access.
- Player input is untrusted data. It is checked with a strict zod schema and against the legal plays of that tick.
- **Information boundary.** The defender projection (harness `scopedProjection`) and the model prompts must never contain player card ids, actor ids, queue contents or the "player" label. The defender sees only observable effects, as it does today.
- Existing runs, replays and hashes must not change: the compare 28/25/68 (hashes 107dfca867a2/f2bb96e9d72f/74bdd157e6e8), the v1 fixture replay and the episodes 41–45 hashes.

## Current wiring (mapped 2026-12-20)
- Actor policies: `ACTOR_POLICIES` (opposition/types.ts:5) = scripted | fixed-trace | random | adaptive | model. `parsePlay(raw, legal)` is at actors.ts:19 and `playSchema` at actors.ts:16.
- Config: `oppositionConfigSchema` (opposition/config.ts:19-37). The actor budget is 0..200, the mode is independent or coordinated, and the id `ambient` is reserved.
- Turn loop: `Opposition` (opposition.ts:49). The per-tick resolution is at :255-290. It checks cadence, observes, chooses or takes the model play, then runs `parsePlay`, the `unaffordable` check, the `duplicate_zone` check, the ledger and `spawn()`. Refusals go through `refuse()` (:211), which logs `opposition_refused`.
- Target choice: `resolve(def, zoneId)` (:179) **always makes two RNG draws**, one for the target and one for the auxiliary. Keep both draws when a player names a target, so that the RNG streams stay aligned.
- Engine: `advance(modelPlays?)` (engine.ts:216) passes model plays in per tick. Player plays should enter the same way.
- Run: `run.ts` records `oppositionDecisions` and `operatorEntries`. `assisted` is `operatorEntries.length > 0` (:190). `applyOperatorOperation` (:194-212) shows the envelope pattern (runId, tick, revision → `stale_operator_state`).
- Replay: `replay.ts` consumes `oppositionQueue` and `operatorEntries` and reports a desync on mismatch. Branch: `branch.ts` keeps entries with tick ≤ atTick.
- Server: app.ts uses a single handler. `createRunBody` (:84-95) has `opposition {scenario, difficulty?, opponent?, coordinated?}`. The operator POST route is at :460 and the observer view at :405-413. `RunManager` lives in runs.ts:396. The web polls `useConsole.ts` every 400 ms.
- Web: SetupPage.tsx and `OppositionPicker` (Opposition.tsx:7), `OppositionPanel` (:66), OperationsMap.tsx (2D, onSelect), cinematic/CinematicView.tsx (3D), OperatorPanel.tsx, shell/Inspector.tsx.

## Design

### 1. Core: a `player` opponent
- Add `'player'` to `ACTOR_POLICIES`. A config may hold **at most one** player actor, with the fixed id `player`. Its budget is ignored and not validated against 0..200, and the config schema gains `sandbox: true` when a player actor is present.
- A player actor does not choose. Each tick it takes the plays submitted for that tick, the way `model` takes `modelPlays`. Extend `advance()` with an optional `playerPlays: PlayerPlay[]` (in submission order) and pass it through to the opposition turn loop.
- `PlayerPlay = { cardId, zoneId, targetId?: string }`, a strict zod schema with the same id patterns as `playSchema`. `targetId` must be an asset in `eligibleIn(def, world, zoneId)`.
- Validation reuses `parsePlay` against `legalFor('player')`. A player actor gets all non-benign families, including those outside `DEFAULT_FAMILIES` if the deck allows it; decide this and document it.
  - Skip the `unaffordable` check for the player. There is no budget, so the ledger records the cost for display only.
  - Keep the `duplicate_zone` rule off for the player.
  - Add sandbox caps instead of a budget: **at most 6 player plays per tick**, and refuse an identical `(cardId, targetId)` while that instance is still active. Refusals reuse `refuse()` with the reasons `player_cap`, `player_duplicate_active`, `illegal_play` and `bad_target`.
- Targeting: in `resolve()`, keep both RNG draws, then replace the target with `targetId` when one was given and is eligible.
- Cadence: the player is "scheduled" (no cadence gate). Its plays apply at the next tick boundary.
- Computer opponents can still run beside the player. The `ambient` noise actor stays.

### 2. Run, record, replay, branch
- `run.ts` gains a player queue: `queuePlayerPlay(envelope, play)` and `cancelPlayerPlay(envelope, index)`. The envelope check matches `applyOperatorOperation`, and a stale state is refused. When ticking, the queue is drained into `advance()`.
- The record gains `playerPlays: Array<{tick, cardId, zoneId, targetId|null, outcome: 'played'|refusedReason}>` and `sandbox: true`. Bump the record or opposition version in `versions.ts` so that new records are distinguishable. **Old records must replay unchanged.**
- Replay feeds `playerPlays` back by tick and reports a desync if they diverge. Branch keeps the plays with tick ≤ atTick, and the user can then keep playing on the branch.
- Labels: `run.sandbox` is true when there is a player actor. The UI and the after-action report show "Sandbox run: player-controlled opposition". Sandbox runs are excluded from `compare` rankings, the research bench (`bench create` refuses a sandbox config) and the Results comparisons, but stay saveable, exportable and replayable.

### 3. Information boundary
- `scopedProjection` and the prompt builders already exclude opposition internals. Add a **hidden-sentinel test**: queue player plays whose ids carry a sentinel (use a real card id, and put a sentinel-named target in a fake world or check the serialized projection for `player`, the card id and the actor id), then assert that the defender projection JSON and the built prompt contain none of them.
- The observer endpoint (app.ts:405-413) and the observer view may show player plays. The defender view must not.

### 4. Server API
- `POST /api/runs/:id/plays`: body `{ envelope:{runId,tick,revision}, play:{cardId, zoneId, targetId?} }`, strict zod. It requires the session token, the Host and Origin checks, and a run whose config has a player actor. It returns 409 for `stale_state`, `not_sandbox`, `run_complete` or `queue_full`, and 400 for schema errors.
- `DELETE /api/runs/:id/plays/:index`: cancels a queued play before its tick.
- `GET /api/runs/:id/deck`: returns the cards (id, label, family, duration, damaging, needsCarrier), the zones, and the eligible target ids per card and zone for the current tick. It uses `legalFor` plus `eligibleIn`.
- `createRunBody.opposition` gains `player?: boolean`, plus `withComputer?: boolean` to keep the scenario's computer opponents. The default is false, meaning the player only plus ambient.
- The CLI adds `blackwall run --sandbox --plays <file.json>`, a headless list of `{tick, cardId, zoneId, targetId?}` used by tests and reproducible demos.

### 5. Web UI (follow brief/VISUAL-DESIGN.md: Cyberpunk Terrarium, redundant shape cues)
- The Setup page gets a new option, **"Sandbox: play the opposition yourself"**. It has a toggle for keeping the computer opponents, and the defender picker is unchanged.
- A **Deck panel** appears during sandbox runs:
  - a card list with label, family icon, duration and a damaging marker;
  - select a card, and eligible nodes highlight on the 2D map and in the 3D terrarium;
  - click a zone or a node to queue the play;
  - queued plays are listed with Cancel and apply at the next tick.
  - Refusals appear as toasts, with the reason.
- Use the same selection model in 2D and 3D, through the existing `onSelect` and the shared selection state.
- Observer view is on by default in sandbox, but the Defender view toggle stays, so the user can see what the guardian sees.
- Normal Step, Resume, Pause and Begin incident controls are unchanged. A play queued while paused applies on the next Step.
- The Results page and the after-action report carry the sandbox label, and the "Assisted" and ranked comparisons are hidden.

### 6. Docs
README (a "Sandbox mode" section), RUNBOOK, docs/demo-script.md (an optional sandbox segment), docs/architecture.md (the player actor and its boundary), HANDOVER.md, CHECKPOINT.md and docs/verification.md.

## Acceptance tests (Phase 09 gate)
1. **Unit, core** (`packages/core/test/player-opposition.test.ts`; the todo items are already listed there):
   - legal plays apply on the next tick;
   - an illegal card, zone or target is refused with a logged reason;
   - the cap of 6 per tick and the duplicate-active refusal work;
   - `targetId` is honoured, and the RNG draw count is unchanged;
   - no budget is applied;
   - a sandbox run replays exactly (same final and per-tick hashes);
   - a branch at tick N keeps the plays up to N;
   - a config with two player actors is rejected.
2. **Boundary:** the hidden-sentinel test on the projection and the prompt (packages/providers/test).
3. **Server:** the play routes need the token, the Origin and the Host checks. Also test the stale envelope, a non-sandbox run, a completed run, a queue cancel, and the deck endpoint's eligible ids. A sandbox config is refused by `bench create` and kept out of `compare`.
4. **CLI:** `blackwall run --sandbox --plays tools/fixtures/sandbox-plays.json --seed 42 --defender adaptive` is deterministic across two runs (same hash), and `replay` of its record exits 0.
5. **Browser gate** (`tools/phase09-browser.ts`, `npm run test:sandbox`):
   - create a sandbox run;
   - queue a card on a node in 2D and one in 3D;
   - Step, and see the play in the observer timeline and the defender react;
   - check that Defender view hides the play;
   - save, reload and replay;
   - take screenshots (in `exports/phase09/`) and inspect them at 1366×768.
6. **Regression:**
   - vitest is all green (293 or more tests); `npm run build`;
   - the compare 28/25/68 with unchanged hashes, the v1 replay, episodes 41–45 and `fixture`;
   - `test:e2e`, `test:cinematic`, `test:visual`, `test:bench`, `test:research` and `test:release`, with `package:win` and the distribution scan still clean.

## Out of scope
New card types, budgets or energy, new win conditions, multiplayer, any network play, model-written cards.
