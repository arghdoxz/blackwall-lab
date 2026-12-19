import { Run, type RunRecord } from './run';
import type { Decider, DecisionResult } from './types';

export interface ReplayResult {
  match: boolean;
  expectedHash: string;
  actualHash: string;
  desync: string | null;
  run: Run;
}

/** Re-run a record consuming its recorded decisions in order. No provider is ever called. */
export async function replayRecord(record: RunRecord): Promise<ReplayResult> {
  const queue = record.decisions.filter((d) => d.status !== 'cancelled');
  let desync: string | null = null;
  const decider: Decider = {
    origin: 'replay',
    source: 'replay',
    decide(p): DecisionResult {
      const next = queue[0];
      if (!next || next.tick !== p.tick) {
        desync = `decision requested at tick ${p.tick} but record has ${next ? `tick ${next.tick}` : 'none left'}`;
        return { ok: false, error: { code: 'replay_desync', message: desync }, latencyMs: 0, attempts: 0 };
      }
      queue.shift();
      if (next.status === 'missed' || !next.candidate) {
        return { ok: false, error: { code: 'recorded_missed', message: next.reason ?? 'missed in original run' }, latencyMs: 0, attempts: 0 };
      }
      return { ok: true, decision: next.candidate, latencyMs: 0, attempts: 0 };
    },
  };
  const hadDefender = record.defender.origin !== 'none';
  const run = new Run({
    seed: record.seed, decider: hadDefender ? decider : null, incidentAt: record.config.incidentAtTick,
    episodeLength: record.config.episodeLength, actionBudget: record.config.actionBudget, defenderKind: 'replay',
  });
  // A manual retry after a missed decision is a second record for the same tick: reproduce it with retryDecision().
  while (!run.isComplete) {
    const r = await run.step();
    let outcome = r.outcome;
    while (outcome === 'missed' && queue[0] && queue[0].tick === run.tick) outcome = await run.retryDecision();
    if (!r.advanced) break;
  }
  const actualHash = run.engine.stateHash();
  return { match: actualHash === record.finalStateHash && !desync, expectedHash: record.finalStateHash, actualHash, desync, run };
}
