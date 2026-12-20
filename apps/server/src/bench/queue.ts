// Crash-safe experiment queue. One runner holds an experiment lease; jobs are claimed in transactions with lease tokens, record files are
// written temp + rename, and results plus counters are committed atomically. Offline fictional numerical game only.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { registryDrift, scoreRecord, sha256Hex, type BaselineCache, type RunRecord, type VersionRegistry } from '@blackwall/core';
import { needsProvider, oppositionFor, orgFor, judge, playArm, setupProvider, usageOf, type ProviderSetup } from './arms';
import { currentRegistry, providerPin, REPO_ROOT } from './pin';
import { resolveExperimentsDir } from '../paths';
import { isModelArm, type BenchSpec } from './spec';
import type { BenchStore } from './store';
import { BASELINE_ARM, BenchError, DIAG_ARM, type BenchJobResult, type Budgets, type ExperimentRow, type ExperimentStatus, type JobRow } from './types';

export const LEASE_STALE_MS = 60_000;
export const HEARTBEAT_MS = 5_000;

export function experimentsDir(): string {
  return resolveExperimentsDir();
}

export type BenchProgress =
  | { type: 'start'; experimentId: string; pending: number; total: number }
  | { type: 'job-start'; split: string; seed: number; arm: string }
  | { type: 'job-done'; split: string; seed: number; arm: string; status: 'done' | 'invalid'; valid: boolean; reason: string | null; score: number | null; wallMs: number; finished: number; total: number }
  | { type: 'job-failed'; split: string; seed: number; arm: string; error: string }
  | { type: 'job-aborted'; split: string; seed: number; arm: string }
  | { type: 'end'; status: ExperimentStatus };

export interface BenchRunOptions {
  /** Process only the first N dev seeds (all arms), then pause. */
  trial?: number;
  signal?: AbortSignal;
  onProgress?: (e: BenchProgress) => void;
  /** Raise budgets on resume. */
  budgets?: Partial<Budgets>;
  retryFailed?: boolean;
}

export interface BenchRunSummary {
  experimentId: string;
  status: ExperimentStatus;
  counts: Record<'pending' | 'running' | 'done' | 'failed' | 'invalid', number>;
  counters: ExperimentRow['counters'];
}

export interface BenchRunnerOptions {
  dir?: string;
  registry?: () => VersionRegistry;
  heartbeatMs?: number;
  staleMs?: number;
  /** Shared provider scheduler (the server's inference lock). */
  scheduler?: import('@blackwall/providers').ProviderScheduler;
}

// The lease token is part of the file name: a runner that lost its lease (suspended past the stale window) can only overwrite or delete its own
// orphan file, never the record another runner committed. Unreferenced files are swept on the next recovery.
const recordRel = (id: string, j: { split: string; seed: number; arm: string }, token: string) => `${id}/records/${j.split}-${j.seed}-${j.arm}-${token}.json`;

/** Error text goes into reports: strip local absolute paths and cap the length. */
export function sanitizeError(message: string): string {
  let m = message;
  for (const root of [REPO_ROOT, homedir()].filter(Boolean)) {
    for (const v of new Set([root, root.replace(/\\/g, '/')])) m = m.split(v).join('<local>');
  }
  return m.replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>').slice(0, 500);
}

export class BenchRunner {
  private readonly dir: string;
  private readonly registry: () => VersionRegistry;
  private readonly heartbeatMs: number;
  private readonly staleMs: number;
  private readonly scheduler: import('@blackwall/providers').ProviderScheduler | undefined;

  constructor(readonly bench: BenchStore, opts: BenchRunnerOptions = {}) {
    this.dir = opts.dir ?? experimentsDir();
    this.registry = opts.registry ?? currentRegistry;
    this.heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
    this.staleMs = opts.staleMs ?? LEASE_STALE_MS;
    this.scheduler = opts.scheduler;
  }

  /** Live = recent heartbeat and, on the same host, an existing process. */
  isLive = (owner: string, heartbeat: string | null): boolean => {
    if (!heartbeat || Date.now() - Date.parse(heartbeat) >= this.staleMs) return false;
    const parts = owner.split(':');
    const pid = Number(parts.at(-2));
    if (parts.slice(0, -2).join(':') === hostname() && Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
    }
    return true;
  };

  /** Ask a running (or about-to-run) experiment to stop at the next safe point. */
  stop(id: string): boolean {
    return this.bench.requestStop(id);
  }

  absolute(rel: string): string {
    return join(this.dir, rel);
  }

  async run(id: string, opts: BenchRunOptions = {}): Promise<BenchRunSummary> {
    const exp0 = this.bench.require(id);
    const drift = registryDrift(exp0.versions.registry, this.registry());
    if (drift.length) throw new BenchError(`version registry drifted since this experiment was created (${drift.map((k) => `${k}: ${(exp0.versions.registry as unknown as Record<string, string>)[k]} -> ${(this.registry() as unknown as Record<string, string>)[k]}`).join(', ')}). Create a new experiment; results from different versions are not comparable.`);
    const pin = providerPin(exp0.spec);
    if (JSON.stringify(pin) !== JSON.stringify(exp0.versions.provider)) throw new BenchError('the configured provider model or parameters changed since this experiment was created. Create a new experiment.');
    const owner = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;
    const lease = this.bench.acquireLease(id, owner, this.isLive);
    if (!lease.ok) throw new BenchError(`experiment ${id} is already running (lease held by ${lease.holder})`);

    const internal = new AbortController();
    let stopFlag = false;
    let activeLease: string | undefined;
    const signals = [internal.signal, ...(opts.signal ? [opts.signal] : [])];
    const signal = AbortSignal.any(signals);
    let setup: ProviderSetup | undefined;
    let leaseLost = false;
    const timer = setInterval(() => {
      try {
        if (!this.bench.heartbeat(id, owner, activeLease)) { leaseLost = true; internal.abort(); return; }
        if (this.bench.get(id)?.stopRequested) { stopFlag = true; internal.abort(); }
      } catch { /* a busy database retries on the next beat */ }
    }, this.heartbeatMs);
    timer.unref();
    let status: ExperimentStatus = 'paused';
    // A throwing progress callback (e.g. a closed pipe) must never turn a committed job into a failed one.
    const notify = (e: BenchProgress) => { try { opts.onProgress?.(e); } catch { /* ignore */ } };
    try {
      this.bench.clearStop(id);
      this.recover(id);
      if (opts.retryFailed) this.bench.requeueFailed(id);
      if (opts.budgets) this.bench.setBudgets(id, { ...exp0.budgets, ...definedOnly(opts.budgets) });
      this.bench.setStatus(id, 'running');
      const spec = exp0.spec;
      if (needsProvider(spec)) setup = await setupProvider(spec);
      const lessonPart = lessonFor(this.bench, spec);
      const cache: BaselineCache = new Map();
      const cutoff = opts.trial === undefined ? undefined : opts.trial * (1 + spec.arms.length);
      const total = this.bench.jobs(id).length;
      opts.onProgress?.({ type: 'start', experimentId: id, pending: this.bench.counts(id).pending, total });
      status = 'paused';
      for (;;) {
        if (leaseLost) break;
        if (signal.aborted) { status = stopFlag || this.bench.get(id)?.stopRequested ? 'stopped' : 'paused'; break; }
        if (this.bench.get(id)?.stopRequested) { status = 'stopped'; break; }
        const next = this.bench.nextPending(id, cutoff);
        if (!next) {
          const c = this.bench.counts(id);
          status = c.pending + c.running > 0 ? 'paused' : c.failed > 0 ? 'failed' : 'complete';
          break;
        }
        const exp = this.bench.require(id);
        if (budgetExhausted(exp, usesProvider(spec, next.arm))) { status = 'budget_exhausted'; break; }
        const key = { experimentId: id, split: next.split, seed: next.seed, arm: next.arm };
        const token = randomBytes(8).toString('hex');
        if (!this.bench.ownsLease(id, owner)) { leaseLost = true; break; }
        const job = this.bench.claim(key, token);
        if (!job) continue;
        activeLease = token;
        opts.onProgress?.({ type: 'job-start', split: job.split, seed: job.seed, arm: job.arm });
        const started = performance.now();
        const rel = recordRel(id, job, token);
        try {
          let baselineRecord: RunRecord | undefined;
          if (job.arm !== BASELINE_ARM && spec.pairing === 'fixed-trace' && spec.scenario) baselineRecord = this.readBaseline(id, job);
          const caps = capsFor(exp, spec);
          const out = await playArm({ spec, org: orgFor(spec), seed: job.seed, arm: job.arm, setup, ...lessonPart, baselineRecord, caps, signal, scheduler: this.scheduler });
          if (out.aborted) {
            this.bench.release(key, token);
            this.discard(rel);
            opts.onProgress?.({ type: 'job-aborted', split: job.split, seed: job.seed, arm: job.arm });
            status = stopFlag || this.bench.get(id)?.stopRequested ? 'stopped' : 'paused';
            activeLease = undefined;
            break;
          }
          const report = await scoreRecord(out.record, { cache });
          const usage = usageOf(out.record);
          const verdict = judge(out.record, job.arm, report);
          const text = JSON.stringify(out.record);
          const hash = sha256Hex(text);
          this.writeRecord(rel, text);
          const wallMs = Math.round(performance.now() - started);
          const result: BenchJobResult = {
            version: 'bench-job/1', experimentId: id, split: job.split, seed: job.seed, arm: job.arm,
            role: job.arm === BASELINE_ARM || job.arm === DIAG_ARM ? 'diagnostic' : 'ranked', pairing: spec.pairing,
            valid: verdict.valid, reason: verdict.reasons.length ? verdict.reasons.join('; ') : null, reasons: verdict.reasons,
            source: out.record.defender.source === 'mock' ? 'mock' : out.record.defender.source === 'live' ? 'live' : 'rules', origin: out.record.defender.origin,
            score: report, metrics: out.record.metrics, finalStateHash: out.record.finalStateHash, usage, wallMs, recordPath: rel, recordHash: hash, orgHash: out.record.orgHash,
            opposition: out.opposition ? { scenario: out.opposition.scenario, difficulty: out.opposition.difficulty, mode: out.opposition.mode, trace: out.opposition.trace !== undefined, tracePlays: out.tracePlays } : null,
            runStatus: out.record.status, outageSimulated: spec.provider.mockOutage && (isModelArm(job.arm) || usesProvider(spec, job.arm)),
            perRunCaps: usesProvider(spec, job.arm) ? caps : null,
          };
          const jobStatus = verdict.valid ? 'done' : 'invalid';
          const ok = this.bench.commit(key, token, { status: jobStatus, result, recordPath: rel, recordHash: hash },
            { wallMs, requests: usage.requests, tokens: usage.totalTokens, spendMicros: usage.spendMicros });
          if (!ok) { this.discard(rel); throw new BenchError('job lease lost before commit'); }
          activeLease = undefined;
          const c = this.bench.counts(id);
          notify({ type: 'job-done', split: job.split, seed: job.seed, arm: job.arm, status: jobStatus, valid: verdict.valid, reason: result.reason, score: report.score, wallMs, finished: c.done + c.invalid + c.failed, total });
        } catch (e) {
          const message = sanitizeError((e as Error).message ?? String(e));
          this.discard(rel);
          this.bench.fail(key, token, { error: message }, { wallMs: Math.round(performance.now() - started), requests: 0, tokens: 0, spendMicros: 0 });
          activeLease = undefined;
          notify({ type: 'job-failed', split: job.split, seed: job.seed, arm: job.arm, error: message });
        }
      }
    } finally {
      clearInterval(timer);
      await setup?.mock?.close();
      // Only the current lease holder may write the experiment status; a runner that lost its lease leaves it to the new owner.
      if (!leaseLost && this.bench.ownsLease(id, owner)) this.bench.setStatus(id, status);
      this.bench.releaseLease(id, owner);
    }
    if (leaseLost) throw new BenchError(`experiment ${id}: lease lost to another runner (heartbeat went stale); this runner stopped without changing the experiment status`);
    opts.onProgress?.({ type: 'end', status });
    return this.summary(id);
  }

  summary(id: string): BenchRunSummary {
    const e = this.bench.require(id);
    return { experimentId: id, status: e.status, counts: this.bench.counts(id), counters: e.counters };
  }

  /** Called with the lease held: nothing else can be running this experiment. */
  private recover(id: string): void {
    this.bench.reclaimRunning(id); // their partial files are unreferenced and removed by the sweep below
    const recDir = join(this.dir, id, 'records');
    if (!existsSync(recDir)) return;
    const keep = new Set(this.bench.jobs(id).filter((j) => (j.status === 'done' || j.status === 'invalid') && j.recordPath).map((j) => j.recordPath!.split('/').at(-1)!));
    for (const f of readdirSync(recDir)) if (!keep.has(f)) rmSync(join(recDir, f), { force: true });
  }

  private discard(rel: string): void {
    rmSync(this.absolute(rel), { force: true });
    rmSync(`${this.absolute(rel)}.tmp`, { force: true });
  }

  private writeRecord(rel: string, text: string): void {
    const file = this.absolute(rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
  }

  private readBaseline(id: string, job: JobRow): RunRecord {
    const base = this.bench.getJob({ experimentId: id, split: job.split, seed: job.seed, arm: BASELINE_ARM });
    if (!base || base.status !== 'done' || !base.recordPath || !base.recordHash) throw new BenchError(`baseline job for ${job.split} seed ${job.seed} is not available (${base?.status ?? 'missing'})`);
    const text = readFileSync(this.absolute(base.recordPath), 'utf8');
    if (sha256Hex(text) !== base.recordHash) throw new BenchError(`baseline record hash mismatch for ${job.split} seed ${job.seed}`);
    return JSON.parse(text) as RunRecord;
  }
}

function lessonFor(bench: BenchStore, spec: BenchSpec): { lesson?: import('@blackwall/core').Lesson } {
  if (!spec.snapshot) return {};
  const snap = bench.store.getLesson(spec.snapshot);
  if (!snap?.passed) throw new BenchError('the pinned lesson snapshot is missing or did not pass validation');
  return { lesson: snap.lesson };
}

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Whether this job calls a provider (model arm, or a model-driven opponent in the baseline/interactive runs). */
export function usesProvider(spec: BenchSpec, arm: string): boolean {
  if (isModelArm(arm)) return true;
  const modelOpp = oppositionFor(spec)?.actors.some((a) => a.policy === 'model') ?? false;
  return modelOpp && (arm === BASELINE_ARM || spec.pairing === 'interactive');
}

function budgetExhausted(exp: ExperimentRow, provider: boolean): boolean {
  const { counters: c, budgets: b } = exp;
  if (c.wallMs >= b.maxWallMs) return true;
  if (c.spendMicros > b.maxSpendMicros) return true;
  if (provider && (c.requests >= b.maxRequests || b.maxTokens - c.tokens < 256)) return true;
  return false;
}

/** Per-run harness caps: the smaller of the per-run cap and what is left of the experiment budget. */
function capsFor(exp: ExperimentRow, spec: BenchSpec): { maxRequests: number; maxTokens: number } {
  return {
    maxRequests: Math.max(1, Math.min(spec.perRun.maxRequests, exp.budgets.maxRequests - exp.counters.requests)),
    maxTokens: Math.max(256, Math.min(spec.perRun.maxTokens, exp.budgets.maxTokens - exp.counters.tokens)),
  };
}
