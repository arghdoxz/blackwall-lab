import { hashState } from './canonical';
import { firstContactOrg } from './org/curated';
import { resolveOrg } from './org';
import { orgHash, type OrgSpec } from './org/types';
import { Run, type RunRecord } from './run';
import { RECORD_SCHEMA, type Decider, type DecisionResult, type Origin } from './types';

export type ReplayMode = 'state-hash' | 'legacy-event-match';

export interface ReplayResult {
  match: boolean;
  expectedHash: string;
  actualHash: string;
  desync: string | null;
  mode: ReplayMode;
  run: Run;
  /** Recorded (non-cancelled) decisions that the replay never consumed. For a full replay this must be 0. */
  leftover: number;
}

export const LEGACY_SCHEMA = 'blackwall.run/1';

/**
 * Digest used to compare legacy (v1) records: the full events array plus the metrics. Only the per-event `origin` label is
 * dropped, because a replay always labels re-applied decisions 'replay' instead of the original decider.
 */
export function legacyDigest(events: { origin?: string }[], metrics: unknown): string {
  return hashState({ events: events.map(({ origin: _origin, ...rest }) => rest), metrics });
}

/** Upgrade a stored record to the current schema. v1 records become First Contact v2 records flagged `legacy: true`. */
export function migrateRecord(raw: unknown): RunRecord {
  if (!raw || typeof raw !== 'object') throw new Error('record is not an object');
  const r = raw as Record<string, unknown>;
  if (r.schema === RECORD_SCHEMA) return raw as RunRecord;
  if (r.schema !== LEGACY_SCHEMA) throw new Error(`unsupported record schema: ${String(r.schema)}`);
  const config = (r.config ?? {}) as Record<string, unknown>;
  return {
    ...(r as object),
    schema: RECORD_SCHEMA,
    config: { ...config, org: { kind: 'curated', id: 'first-contact' } },
    orgHash: orgHash(firstContactOrg()),
    legacy: true,
  } as RunRecord;
}

export interface ReplayOptions {
  /** Supply the org spec directly (imported orgs that cannot be regenerated from their source config). */
  org?: OrgSpec;
  /** Stop once the run reaches this tick (after the decisions at that tick). The tick hash is compared when recorded. */
  untilTick?: number;
  /** Called with the replaying Run at tick 0 and after every completed step (used to rebuild per-tick snapshots on load). */
  onTick?: (run: Run) => void;
  /** Give the event loop a turn every N steps (imports of untrusted records). */
  yieldEvery?: number;
  /** Override the engine run id (loaded saves get a fresh id; the id is not part of the state hash). */
  runId?: string;
}

/** Re-run a record consuming its recorded decisions in order. No provider is ever called. */
export async function replayRecord(input: RunRecord, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const record = migrateRecord(input);
  const legacy = record.legacy === true;
  const mode: ReplayMode = legacy ? 'legacy-event-match' : 'state-hash';
  const org = opts.org ?? resolveOrg(record.config.org);
  const queue = record.decisions.filter((d) => d.status !== 'cancelled');
  const oppositionQueue = [...(record.oppositionDecisions ?? [])];
  let desync: string | null = null;
  // The replay decider reports the ORIGINAL origin of the decision it re-applies: pending expectations carry the origin and are part of the state hash.
  let currentOrigin: Origin = 'replay';
  const decider: Decider = {
    get origin(): Origin {
      return currentOrigin;
    },
    source: 'replay',
    decide(p): DecisionResult {
      const next = queue[0];
      if (next) currentOrigin = next.origin;
      if (!next || next.tick !== p.tick) {
        desync = `decision requested at tick ${p.tick} but record has ${next ? `tick ${next.tick}` : 'none left'}`;
        return { ok: false, error: { code: 'replay_desync', message: desync }, latencyMs: 0, attempts: 0 };
      }
      queue.shift();
      if (next.status === 'missed' || !next.candidate) {
        // Reproduce the original error (reason = "code: message") so the replayed event log and decision list match the record.
        const at = next.reason?.indexOf(': ') ?? -1;
        const error = next.reason && at > 0 ? { code: next.reason.slice(0, at), message: next.reason.slice(at + 2) } : { code: 'recorded_missed', message: next.reason ?? 'missed in original run' };
        return { ok: false, error, latencyMs: 0, attempts: 0 };
      }
      return { ok: true, decision: next.candidate, latencyMs: 0, attempts: 0 };
    },
  };
  // The decider may have taken over mid-run (null -> decider handoff): replay installs it at the same tick.
  const fromTick = record.deciderFromTick !== undefined ? record.deciderFromTick : record.defender.origin !== 'none' ? 0 : null;
  if (!org) {
    desync = `org not resolvable from record config: ${JSON.stringify(record.config.org)}`;
    const run = new Run({ seed: record.seed, decider: null, incidentAt: record.config.incidentAtTick, episodeLength: record.config.episodeLength, actionBudget: record.config.actionBudget, defenderKind: 'replay', opposition: record.config.opposition });
    return { match: false, expectedHash: record.finalStateHash, actualHash: '', desync, mode, run, leftover: queue.length };
  }
  const run = new Run({
    seed: record.seed, org, runId: opts.runId ?? record.runId, decider: fromTick === 0 ? decider : null, incidentAt: record.config.incidentAtTick,
    episodeLength: record.config.episodeLength, actionBudget: record.config.actionBudget, defenderKind: 'replay', deferIncident: true, opposition: record.config.opposition, harness: record.config.harness,
    oppositionDecider: {
      async choose(actorId, _observation, envelope) {
        const next = oppositionQueue.shift();
        if (next?.tick !== envelope.tick || next.actorId !== actorId) {
          desync = `opposition decision missing for ${actorId} on tick ${envelope.tick}`;
          return { result: { status: 'missed' } };
        }
        return { result: next.result };
      },
    },
  });
  if (!legacy && run.engine.orgHash !== record.orgHash) {
    desync = `org hash mismatch: record ${record.orgHash} vs regenerated ${run.engine.orgHash}`;
    return { match: false, expectedHash: record.orgHash, actualHash: run.engine.orgHash, desync, mode, run, leftover: queue.length };
  }
  run.configureClock(record.config.clock);
  if (record.config.outageUsed) run.restoreOutageMetadata();
  const operatorEntries = record.operatorEntries ?? [];
  let operationIndex = 0;
  const until = opts.untilTick;
  // Rebuild tick 0 as settled, even when a full replay continues beyond it.
  if (record.config.incidentAtTick === 0) run.beginIncident();
  // A manual retry after a missed decision is a second record for the same tick: reproduce it with retryDecision().
  opts.onTick?.(run);
  let installed = fromTick === 0;
  let steps = 0;
  while (!run.isComplete && (until === undefined || run.tick < until)) {
    if (!installed && fromTick !== null && run.tick >= fromTick) {
      run.handoff(decider, 'replay');
      installed = true;
    }
    const r = await run.step();
    let outcome = r.outcome;
    while (outcome === 'missed' && queue[0] && queue[0].tick === run.tick) outcome = await run.retryDecision();
    // The incident auto-begin is deferred past the retries: a manual Begin Incident after a miss+retry reproduces.
    run.beginScheduledIncident();
    while (operatorEntries[operationIndex]?.tick === run.tick) {
      const { runId, tick, revision } = run.projection();
      const result = run.applyOperatorOperation({ runId, tick, revision }, operatorEntries[operationIndex++]!.operation);
      if (!result.accepted) desync ??= `operator entry at tick ${tick} failed: ${result.reason}`;
    }
    opts.onTick?.(run);
    if (opts.yieldEvery && ++steps % opts.yieldEvery === 0) await new Promise<void>((res) => setImmediate(res));
    if (!r.advanced) break;
  }
  const leftover = queue.length + oppositionQueue.length + operatorEntries.length - operationIndex;
  if (operatorEntries[operationIndex] && (until === undefined || operatorEntries[operationIndex]!.tick <= until)) desync ??= 'operator entry out of order or outside the playable episode';
  if (until === undefined && leftover > 0) desync ??= `${leftover} recorded decision(s) were not consumed by the replay`;
  if (until !== undefined) {
    const expected = record.tickHashes?.[until];
    const actualHash = run.engine.stateHash();
    if (run.tick !== until) desync ??= `record ended before tick ${until} (stopped at ${run.tick})`;
    if (expected === undefined) {
      return { match: false, expectedHash: '', actualHash, desync: desync ?? `no recorded hash for tick ${until}`, mode, run, leftover };
    }
    if (actualHash !== expected) desync ??= `tick ${until} hash mismatch`;
    return { match: actualHash === expected && !desync, expectedHash: expected, actualHash, desync, mode, run, leftover };
  }
  if (legacy) {
    const expectedHash = legacyDigest(record.events, record.metrics);
    const actualHash = legacyDigest(run.engine.events, run.engine.metrics());
    return { match: actualHash === expectedHash && !desync, expectedHash, actualHash, desync, mode, run, leftover };
  }
  const actualHash = run.engine.stateHash();
  return { match: actualHash === record.finalStateHash && !desync, expectedHash: record.finalStateHash, actualHash, desync, mode, run, leftover };
}
