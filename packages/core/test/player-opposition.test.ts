// Phase 09 scaffold: sandbox opposition (player-played cards). Design and gate: docs/phase09-plan.md.
// These are acceptance items for the next agent. Replace each it.todo with a real test while implementing.
import { describe, it } from 'vitest';

describe('player opposition (phase 09, not implemented)', () => {
  it.todo('accepts a legal player play and applies it at the next tick boundary');
  it.todo('refuses an unknown card, a zone with no eligible target, and an ineligible targetId with a logged reason');
  it.todo('honours targetId while keeping both RNG draws in resolve()');
  it.todo('applies no budget: an expensive card is never refused as unaffordable');
  it.todo('caps player plays at 6 per tick and refuses a duplicate active (cardId, targetId)');
  it.todo('rejects a config with more than one player actor');
  it.todo('replays a sandbox run exactly (same per-tick and final hashes)');
  it.todo('keeps player plays with tick <= N when branching at tick N');
  it.todo('leaves existing non-sandbox runs and hashes unchanged (compare 28/25/68)');
});
