import { hashState } from './canonical';
import { replayRecord, migrateRecord } from './replay';
import type { Run, RunRecord } from './run';
import type { Decider } from './types';
import type { OrgSpec } from './org/types';

export type BranchErrorCode = 'invalid_tick' | 'no_tick_hash' | 'prefix_mismatch' | 'legacy_record' | 'stopped_parent' | 'null_decider';

export class BranchError extends Error {
  constructor(readonly code: BranchErrorCode, message: string) {
    super(message);
    this.name = 'BranchError';
  }
}

export interface BranchOptions {
  /** Distinguishes sibling branches; the branch run id is `${parentRunId}-b${branchId}`. */
  branchId: string | number;
  defenderKind: string;
  /** Supply the org spec directly when it cannot be regenerated from the record's config. */
  org?: OrgSpec;
  /** Called with the replaying Run at tick 0 and after each prefix step. */
  onTick?: (run: Run) => void;
}

export function lastRecordedTick(record: RunRecord): number {
  const ticks = Object.keys(record.tickHashes ?? {}).map(Number);
  return ticks.length ? Math.max(...ticks) : 0;
}

/**
 * Fork a run: replay the parent's prefix (its recorded decisions with tick <= atTick), verify the state hash against
 * the parent's tickHashes[atTick], then hand control to `decider`.
 * - The branch has its own runId, so any envelope issued by the parent is rejected as stale_run_id.
 * - The prefix decisions are kept (original origins/statuses) so replayRecord(branch.record()) reproduces the branch.
 * - Incident: if the parent began it at S <= atTick the branch has it too (config.incidentAtTick = S). If S > atTick
 *   (or never) the branch does NOT auto-begin it: incidentAtTick is null and the caller begins it manually.
 */
export async function branchRun(parentInput: RunRecord, atTick: number, decider: Decider, opts: BranchOptions): Promise<{ run: Run; prefixHash: string }> {
  // A branch with no decider would request no decisions after the prefix and could not be replayed (the record would still show a decider).
  if (!decider) throw new BranchError('null_decider', 'a branch needs a decider (use the "none" policy for no defender actions)');
  const parent = migrateRecord(parentInput);
  if (parent.legacy) throw new BranchError('legacy_record', 'legacy (v1) records have no tick hashes and cannot be branched');
  const last = lastRecordedTick(parent);
  if (!Number.isInteger(atTick) || atTick < 0 || atTick > last) throw new BranchError('invalid_tick', `atTick must be an integer in 0..${last}`);
  const expected = parent.tickHashes?.[atTick];
  if (!expected) throw new BranchError('no_tick_hash', `parent has no recorded hash for tick ${atTick}`);
  if (parent.status === 'stopped' && atTick >= last) throw new BranchError('stopped_parent', 'cannot branch at the frozen tick of a stopped run');
  const s = parent.config.incidentAtTick;
  const runId = `${parent.runId}-b${opts.branchId}`;
  const prefixDecisions = parent.decisions.filter((d) => d.tick <= atTick);
  const prefix: RunRecord = {
    ...parent,
    runId,
    config: { ...parent.config, incidentAtTick: s !== null && s <= atTick ? s : null },
    decisions: prefixDecisions,
    ...(parent.oppositionDecisions ? { oppositionDecisions: parent.oppositionDecisions.filter((decision) => decision.tick <= atTick) } : {}),
    ...(parent.operatorEntries ? { operatorEntries: parent.operatorEntries.filter((entry) => entry.tick <= atTick) } : {}),
    ...(parent.playerPlays ? { playerPlays: parent.playerPlays.filter((play) => play.tick <= atTick) } : {}),
  };
  const res = await replayRecord(prefix, { untilTick: atTick, ...(opts.org ? { org: opts.org } : {}), ...(opts.onTick ? { onTick: opts.onTick } : {}) });
  if (!res.match) throw new BranchError('prefix_mismatch', `prefix replay does not match parent at tick ${atTick}: ${res.desync ?? 'hash differs'}`);
  const run = res.run;
  run.restoreDecisions(prefixDecisions);
  run.restoreOpposition(prefix.oppositionDecisions ?? []);
  run.setLineage({ parentRunId: parent.runId, parentRecordHash: hashState({ runId: parent.runId, final: parent.finalStateHash }), branchTick: atTick, parentHashAtTick: expected });
  run.handoff(decider, opts.defenderKind);
  return { run, prefixHash: res.actualHash };
}
