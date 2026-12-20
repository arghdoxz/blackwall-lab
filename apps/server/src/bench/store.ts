// Bench data access over the shared sqlite file (migration 4). All multi-row state changes are single transactions.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from '../store';
import { planJobs, type BenchSpec } from './spec';
import { BenchError, type BenchJobFailure, type BenchJobResult, type Budgets, type Counters, type ExperimentRow, type ExperimentStatus, type JobRow, type JobStatus, type PinnedVersions, type Split } from './types';

interface ExpRow {
  id: string; name: string; preset: string; spec_json: string; versions_json: string; status: string; created_at: string; updated_at: string;
  wall_ms: number; requests: number; tokens: number; spend_micros: number; budgets_json: string; stop_requested: number; lease_owner: string | null; lease_heartbeat: string | null;
}
interface RawJob {
  experiment_id: string; split: string; seed: number; arm: string; ord: number; status: string; attempt: number; lease: string | null; lease_heartbeat: string | null;
  result_json: string | null; record_path: string | null; record_hash: string | null; wall_ms: number | null; started_at: string | null; finished_at: string | null;
}

const now = () => new Date().toISOString();
export const EXPERIMENT_ID = /^[a-z0-9][a-z0-9-]{2,39}$/;

export interface JobKey { experimentId: string; split: Split; seed: number; arm: string }

export class BenchStore {
  private readonly db: DatabaseSync;
  constructor(readonly store: Store) {
    this.db = store.rawDb();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw e;
    }
  }

  create(input: { name: string; spec: BenchSpec; versions: PinnedVersions; id?: string }): ExperimentRow {
    const id = input.id ?? `exp-${randomBytes(5).toString('hex')}`;
    if (!EXPERIMENT_ID.test(id)) throw new BenchError(`invalid experiment id ${id}`);
    const t = now();
    this.tx(() => {
      this.db.prepare(`INSERT INTO experiments (id, name, preset, spec_json, versions_json, status, created_at, updated_at, budgets_json) VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?)`)
        .run(id, input.name, input.spec.preset, JSON.stringify(input.spec), JSON.stringify(input.versions), t, t, JSON.stringify(input.spec.budgets));
      const ins = this.db.prepare(`INSERT INTO bench_jobs (experiment_id, split, seed, arm, ord, status) VALUES (?, ?, ?, ?, ?, 'pending')`);
      for (const j of planJobs(input.spec)) ins.run(id, j.split, j.seed, j.arm, j.ord);
    });
    return this.get(id)!;
  }

  get(id: string): ExperimentRow | null {
    const r = this.db.prepare('SELECT * FROM experiments WHERE id = ?').get(id) as unknown as ExpRow | undefined;
    return r ? toExperiment(r) : null;
  }

  require(id: string): ExperimentRow {
    const e = this.get(id);
    if (!e) throw new BenchError(`no such experiment: ${id}`);
    return e;
  }

  list(limit = 200): ExperimentRow[] {
    return (this.db.prepare('SELECT * FROM experiments ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as unknown as ExpRow[]).map(toExperiment);
  }

  jobs(id: string, filter: { status?: JobStatus; split?: Split } = {}): JobRow[] {
    const rows = this.db.prepare('SELECT * FROM bench_jobs WHERE experiment_id = ? ORDER BY ord').all(id) as unknown as RawJob[];
    return rows.map(toJob).filter((j) => (!filter.status || j.status === filter.status) && (!filter.split || j.split === filter.split));
  }

  getJob(k: JobKey): JobRow | null {
    const r = this.db.prepare('SELECT * FROM bench_jobs WHERE experiment_id = ? AND split = ? AND seed = ? AND arm = ?').get(k.experimentId, k.split, k.seed, k.arm) as unknown as RawJob | undefined;
    return r ? toJob(r) : null;
  }

  counts(id: string): Record<JobStatus, number> {
    const out: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, failed: 0, invalid: 0 };
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS n FROM bench_jobs WHERE experiment_id = ? GROUP BY status').all(id) as unknown as { status: JobStatus; n: number }[]) out[r.status] = r.n;
    return out;
  }

  setStatus(id: string, status: ExperimentStatus): void {
    this.db.prepare('UPDATE experiments SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
  }

  setBudgets(id: string, budgets: Budgets): void {
    this.db.prepare('UPDATE experiments SET budgets_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(budgets), now(), id);
  }

  requestStop(id: string): boolean {
    return this.db.prepare('UPDATE experiments SET stop_requested = 1, updated_at = ? WHERE id = ?').run(now(), id).changes > 0;
  }

  clearStop(id: string): void {
    this.db.prepare('UPDATE experiments SET stop_requested = 0 WHERE id = ?').run(id);
  }

  /** Takes the experiment lease unless another live owner holds it. `isLive` decides liveness of the current holder. */
  acquireLease(id: string, owner: string, isLive: (owner: string, heartbeat: string | null) => boolean): { ok: true; previous: string | null } | { ok: false; holder: string } {
    return this.tx(() => {
      const e = this.require(id);
      if (e.leaseOwner && e.leaseOwner !== owner && isLive(e.leaseOwner, e.leaseHeartbeat)) return { ok: false as const, holder: e.leaseOwner };
      this.db.prepare('UPDATE experiments SET lease_owner = ?, lease_heartbeat = ?, updated_at = ? WHERE id = ?').run(owner, now(), now(), id);
      return { ok: true as const, previous: e.leaseOwner };
    });
  }

  /** Returns false when the experiment lease is no longer ours. */
  heartbeat(id: string, owner: string, jobLease?: string): boolean {
    const t = now();
    if (this.db.prepare('UPDATE experiments SET lease_heartbeat = ? WHERE id = ? AND lease_owner = ?').run(t, id, owner).changes === 0) return false;
    if (jobLease) this.db.prepare(`UPDATE bench_jobs SET lease_heartbeat = ? WHERE experiment_id = ? AND lease = ? AND status = 'running'`).run(t, id, jobLease);
    return true;
  }

  ownsLease(id: string, owner: string): boolean {
    return this.get(id)?.leaseOwner === owner;
  }

  releaseLease(id: string, owner: string): void {
    this.db.prepare('UPDATE experiments SET lease_owner = NULL, lease_heartbeat = NULL WHERE id = ? AND lease_owner = ?').run(id, owner);
  }

  /** Running jobs (necessarily orphaned once the experiment lease is ours) go back to pending. Returns them. */
  reclaimRunning(id: string): JobRow[] {
    return this.tx(() => {
      const stale = this.jobs(id, { status: 'running' });
      this.db.prepare(`UPDATE bench_jobs SET status = 'pending', lease = NULL, lease_heartbeat = NULL, started_at = NULL WHERE experiment_id = ? AND status = 'running'`).run(id);
      return stale;
    });
  }

  requeueFailed(id: string): number {
    return Number(this.db.prepare(`UPDATE bench_jobs SET status = 'pending', result_json = NULL WHERE experiment_id = ? AND status = 'failed'`).run(id).changes);
  }

  /** Lowest-ord pending job, optionally below an ord cutoff. */
  nextPending(id: string, beforeOrd?: number): JobRow | null {
    const r = (beforeOrd === undefined
      ? this.db.prepare(`SELECT * FROM bench_jobs WHERE experiment_id = ? AND status = 'pending' ORDER BY ord LIMIT 1`).get(id)
      : this.db.prepare(`SELECT * FROM bench_jobs WHERE experiment_id = ? AND status = 'pending' AND ord < ? ORDER BY ord LIMIT 1`).get(id, beforeOrd)) as unknown as RawJob | undefined;
    return r ? toJob(r) : null;
  }

  /** Claims a pending job in a transaction (status running, lease token, attempt + 1). Null if someone else got it. */
  claim(k: JobKey, lease: string): JobRow | null {
    return this.tx(() => {
      const res = this.db.prepare(`UPDATE bench_jobs SET status = 'running', lease = ?, lease_heartbeat = ?, attempt = attempt + 1, started_at = ? WHERE experiment_id = ? AND split = ? AND seed = ? AND arm = ? AND status = 'pending'`)
        .run(lease, now(), now(), k.experimentId, k.split, k.seed, k.arm);
      return res.changes === 1 ? this.getJob(k) : null;
    });
  }

  /** Commits a finished job and adds its counters to the experiment in one transaction. False if the lease was lost. */
  commit(k: JobKey, lease: string, done: { status: 'done' | 'invalid'; result: BenchJobResult; recordPath: string; recordHash: string }, add: Counters): boolean {
    return this.tx(() => {
      const res = this.db.prepare(`UPDATE bench_jobs SET status = ?, result_json = ?, record_path = ?, record_hash = ?, wall_ms = ?, finished_at = ?, lease = NULL
        WHERE experiment_id = ? AND split = ? AND seed = ? AND arm = ? AND lease = ? AND status = 'running'`)
        .run(done.status, JSON.stringify(done.result), done.recordPath, done.recordHash, add.wallMs, now(), k.experimentId, k.split, k.seed, k.arm, lease);
      if (res.changes !== 1) return false;
      this.addCounters(k.experimentId, add);
      return true;
    });
  }

  fail(k: JobKey, lease: string, failure: BenchJobFailure, add: Counters): boolean {
    return this.tx(() => {
      const res = this.db.prepare(`UPDATE bench_jobs SET status = 'failed', result_json = ?, wall_ms = ?, finished_at = ?, lease = NULL
        WHERE experiment_id = ? AND split = ? AND seed = ? AND arm = ? AND lease = ? AND status = 'running'`)
        .run(JSON.stringify(failure), add.wallMs, now(), k.experimentId, k.split, k.seed, k.arm, lease);
      if (res.changes !== 1) return false;
      this.addCounters(k.experimentId, add);
      return true;
    });
  }

  /** Aborted in flight: back to pending, no counters. */
  release(k: JobKey, lease: string): void {
    this.db.prepare(`UPDATE bench_jobs SET status = 'pending', lease = NULL, lease_heartbeat = NULL, started_at = NULL WHERE experiment_id = ? AND split = ? AND seed = ? AND arm = ? AND lease = ? AND status = 'running'`)
      .run(k.experimentId, k.split, k.seed, k.arm, lease);
  }

  private addCounters(id: string, c: Counters): void {
    this.db.prepare('UPDATE experiments SET wall_ms = wall_ms + ?, requests = requests + ?, tokens = tokens + ?, spend_micros = spend_micros + ?, updated_at = ? WHERE id = ?')
      .run(c.wallMs, c.requests, c.tokens, c.spendMicros, now(), id);
  }
}

function toExperiment(r: ExpRow): ExperimentRow {
  return {
    id: r.id, name: r.name, preset: r.preset, spec: JSON.parse(r.spec_json) as BenchSpec, versions: JSON.parse(r.versions_json) as PinnedVersions, status: r.status as ExperimentStatus,
    createdAt: r.created_at, updatedAt: r.updated_at, counters: { wallMs: r.wall_ms, requests: r.requests, tokens: r.tokens, spendMicros: r.spend_micros },
    budgets: JSON.parse(r.budgets_json) as Budgets, stopRequested: r.stop_requested === 1, leaseOwner: r.lease_owner, leaseHeartbeat: r.lease_heartbeat,
  };
}
function toJob(r: RawJob): JobRow {
  return {
    experimentId: r.experiment_id, split: r.split as Split, seed: r.seed, arm: r.arm, ord: r.ord, status: r.status as JobStatus, attempt: r.attempt, lease: r.lease, leaseHeartbeat: r.lease_heartbeat,
    result: r.result_json ? (JSON.parse(r.result_json) as BenchJobResult | BenchJobFailure) : null, recordPath: r.record_path, recordHash: r.record_hash, wallMs: r.wall_ms, startedAt: r.started_at, finishedAt: r.finished_at,
  };
}
