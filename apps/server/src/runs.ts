import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Run, createPolicyDecider,
  type Decider, type DecisionRecord, type DecisionResult, type DefenderProjection, type Metrics, type RunRecord, type SimEvent,
} from '@blackwall/core';
import { OpenAICompatibleProvider, type ProviderConfig } from '@blackwall/providers';
import { Mutex } from './mutex';

export type DefenderKind = 'none' | 'playbook' | 'adaptive' | 'model';
export type Source = 'rules' | 'live' | 'mock';
export type Activity = 'idle' | 'step' | 'run' | 'retry';

/** Wraps a decider: tracks "in flight" state and (optionally) serializes inference through a global mutex. */
class TrackedDecider implements Decider {
  readonly origin: string;
  readonly source: string;
  readonly promptVersion?: string;
  active = false;
  startedAt = 0;
  constructor(private inner: Decider, private lock: Mutex | null) {
    this.origin = inner.origin;
    this.source = inner.source;
    if (inner.promptVersion) this.promptVersion = inner.promptVersion;
  }
  async decide(p: DefenderProjection, signal: AbortSignal): Promise<DecisionResult> {
    this.active = true;
    this.startedAt = Date.now();
    let release: (() => void) | null = null;
    try {
      if (this.lock) {
        try {
          release = await this.lock.acquire(signal);
        } catch {
          return { ok: false, error: { code: 'aborted', message: 'cancelled while queued' }, latencyMs: 0, attempts: 0 };
        }
      }
      return await this.inner.decide(p, signal);
    } finally {
      release?.();
      this.active = false;
    }
  }
}

export interface Snapshot {
  tick: number;
  assets: { id: string; label: string; kind: string; integrity: number; availability: number; restricted: boolean; quarantined: boolean; suspended: boolean }[];
  work: { completed: number; blocked: number; dropped: number };
  budgetRemaining: number;
}

const DECISION_EVENT: Record<string, DecisionRecord['status']> = {
  decision_accepted: 'accepted', decision_rejected: 'rejected', missed_decision: 'missed', decision_cancelled: 'cancelled',
};

/** Events a defender may legitimately know about. Everything else (incident_begun, stress_applied, ...) is observer-only. */
const DEFENDER_EVENTS = new Set([
  'tick', 'job_completed', 'job_blocked', 'job_dropped', 'no_decision_requested', 'evidence', 'decision_requested',
  'decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled', 'verification_passed', 'verification_failed',
  'restore_completed', 'restore_failed', 'run_frozen',
]);

export class ManagedRun {
  readonly run: Run;
  readonly tracked: TrackedDecider | null;
  activity: Activity = 'idle';
  error: string | null = null;
  savedAs: string | null = null;
  completedAt: number | null = null;
  private defSnaps = new Map<number, Snapshot>();
  private obsSnaps = new Map<number, Snapshot>();

  constructor(
    readonly id: string, readonly seed: number, readonly defender: DefenderKind, readonly source: Source,
    decider: Decider | null, lock: Mutex | null,
  ) {
    this.tracked = decider ? new TrackedDecider(decider, lock) : null;
    this.run = new Run({ seed, decider: this.tracked, incidentAt: null, defenderKind: defender });
    this.snapshot();
  }

  /** Record per-tick snapshots (defender = from projection; observer = from spectator ground truth). */
  snapshot(): void {
    const p = this.run.projection();
    this.defSnaps.set(p.tick, {
      tick: p.tick,
      assets: p.inventory.map((a) => ({ id: a.id, label: a.label, kind: a.kind, integrity: a.integrity, availability: a.availability, restricted: a.restricted, quarantined: a.quarantined, suspended: a.suspended })),
      work: { ...p.work }, budgetRemaining: p.budget.remaining,
    });
    const s = this.run.spectatorView();
    this.obsSnaps.set(s.tick, {
      tick: s.tick,
      assets: s.assets.map((a) => ({ id: a.id, label: a.label, kind: a.kind, integrity: a.integrity, availability: a.availability, restricted: a.restricted, quarantined: a.quarantined, suspended: a.suspended })),
      work: { completed: s.metrics.jobs.completed, blocked: s.metrics.jobs.blocked, dropped: s.metrics.jobs.dropped }, budgetRemaining: p.budget.remaining,
    });
  }

  get busy(): boolean {
    return this.activity !== 'idle';
  }
  get finished(): boolean {
    return this.run.isComplete;
  }

  private async exec(kind: Activity, fn: () => Promise<void>): Promise<void> {
    this.activity = kind;
    try {
      await fn();
    } catch (e) {
      this.error = String((e as Error)?.message ?? e).slice(0, 300);
    } finally {
      this.snapshot();
      this.activity = 'idle';
      this.onSettled?.(this);
    }
  }
  onSettled?: (m: ManagedRun) => void;

  startStep(): void {
    void this.exec('step', async () => { await this.run.step(); });
  }
  startRunToEnd(): void {
    void this.exec('run', async () => { await this.run.runToEnd(() => this.snapshot()); });
  }
  startRetry(): void {
    void this.exec('retry', async () => { await this.run.retryDecision(); });
  }
  stop(): void {
    this.run.stop();
    this.snapshot();
  }

  save(runsDir: string): void {
    if (this.savedAs) return;
    try {
      mkdirSync(runsDir, { recursive: true });
      const name = `run-seed${this.seed}-${this.defender}${this.source === 'mock' ? '-mock' : ''}-${this.id}.json`;
      writeFileSync(join(runsDir, name), JSON.stringify(this.record(), null, 2));
      this.savedAs = `runs/${name}`;
    } catch (e) {
      this.error = `could not save record: ${String((e as Error).message).slice(0, 200)}`;
    }
  }

  record(): RunRecord {
    return this.run.record();
  }

  originLabel(): string {
    const o = this.tracked?.origin ?? 'rules:none';
    return this.source === 'mock' ? `${o} (MOCK)` : this.source === 'live' ? `${o} (live)` : o;
  }

  /** Timeline events annotated with latency/attempts from the decision records. Hidden events are dropped for the defender view. */
  timeline(view: 'defender' | 'observer', decisions: DecisionRecord[]): (SimEvent & { latencyMs?: number; attempts?: number })[] {
    let di = 0;
    const out: (SimEvent & { latencyMs?: number; attempts?: number })[] = [];
    for (const e of this.run.events) {
      let extra: { latencyMs?: number; attempts?: number } = {};
      const want = DECISION_EVENT[e.type];
      if (want) {
        const d = decisions[di];
        if (d && d.status === want && d.tick === e.tick) {
          extra = { latencyMs: d.latencyMs, attempts: d.attempts };
          di++;
        }
      }
      if (view === 'observer' || DEFENDER_EVENTS.has(e.type)) out.push({ ...e, ...extra });
    }
    return out;
  }

  view(view: 'defender' | 'observer') {
    const rec = this.record();
    const last = [...rec.decisions].reverse().find((d) => d.status === 'accepted' || d.status === 'rejected' || d.status === 'missed');
    const lastMissed = rec.decisions[rec.decisions.length - 1]?.status === 'missed';
    // Defender view: only observable counts. Metrics derived from hidden truth (false positives, compromise, containment timing, state hash) are observer-only.
    const m = rec.metrics;
    const metrics: Partial<Metrics> = view === 'observer' ? m : { jobs: m.jobs, decisions: m.decisions, verification: m.verification, adaptation: m.adaptation, disruptionJobTicks: m.disruptionJobTicks, budgetUsed: m.budgetUsed };
    return {
      id: this.id, seed: this.seed, view,
      status: this.run.status, tick: this.run.tick, episodeLength: rec.config.episodeLength,
      incidentStarted: this.run.incidentStarted,
      defenderKind: this.defender, source: this.source, origin: this.tracked?.origin ?? 'rules:none', originLabel: this.originLabel(),
      activity: this.activity,
      decisionInFlight: (this.tracked?.active ?? false) && this.run.status !== 'stopped',
      decisionElapsedMs: this.tracked?.active && this.run.status !== 'stopped' ? Date.now() - this.tracked.startedAt : 0,
      lastLatencyMs: last ? last.latencyMs : null,
      canRetry: lastMissed && !this.busy && this.run.status !== 'stopped',
      metrics,
      events: this.timeline(view, rec.decisions),
      decisions: rec.decisions.map((d) => ({
        tick: d.tick, origin: d.origin, status: d.status, reason: d.reason, latencyMs: d.latencyMs, attempts: d.attempts,
        ...(d.candidate ? { candidate: d.candidate } : {}), ...(d.usage ? { usage: d.usage } : {}), ...(d.reportedModel ? { reportedModel: d.reportedModel } : {}),
      })),
      snapshots: [...(view === 'observer' ? this.obsSnaps : this.defSnaps).values()],
      ...(view === 'observer' ? { spectator: this.run.spectatorView() } : { projection: this.run.projection() }),
      error: this.error, savedAs: this.savedAs,
      ...(view === 'observer' ? { finalStateHash: rec.finalStateHash } : {}),
    };
  }
}

export interface ManagerOptions {
  runsDir: string;
  lock: Mutex;
  providerFor: (mock: boolean) => Promise<{ config: ProviderConfig; source: 'live' | 'mock' }>;
}

export class RunManager {
  private runs = new Map<string, ManagedRun>();
  private latest = new Map<DefenderKind, ManagedRun>();
  constructor(private opts: ManagerOptions) {}

  get(id: string): ManagedRun | undefined {
    return this.runs.get(id);
  }

  async create(seed: number, defender: DefenderKind, mock: boolean): Promise<ManagedRun> {
    const id = randomBytes(6).toString('hex');
    let decider: Decider;
    let source: Source = 'rules';
    let lock: Mutex | null = null;
    if (defender === 'model') {
      const p = await this.opts.providerFor(mock);
      decider = new OpenAICompatibleProvider(p.config, { source: p.source });
      source = p.source;
      lock = this.opts.lock;
    } else {
      decider = createPolicyDecider(defender);
    }
    const m = new ManagedRun(id, seed, defender, source, decider, lock);
    m.onSettled = (r) => this.settled(r);
    this.runs.set(id, m);
    this.evict();
    return m;
  }

  private settled(m: ManagedRun): void {
    if (m.run.status === 'complete') {
      m.completedAt = Date.now();
      m.save(this.opts.runsDir);
      this.latest.set(m.defender, m);
    }
  }

  private evict(): void {
    if (this.runs.size <= 40) return;
    const keep = new Set([...this.latest.values()].map((m) => m.id));
    for (const [id, m] of this.runs) {
      if (this.runs.size <= 40) break;
      if (!keep.has(id) && !m.busy) this.runs.delete(id);
    }
  }

  compare() {
    return (['none', 'playbook', 'adaptive', 'model'] as DefenderKind[]).flatMap((k) => {
      const m = this.latest.get(k);
      if (!m) return [];
      const rec = m.record();
      return [{
        defender: k, runId: m.id, seed: m.seed, source: m.source, label: m.source === 'mock' ? 'MOCK' : m.source === 'live' ? 'live' : 'rules',
        origin: m.originLabel(), metrics: rec.metrics, finalStateHash: rec.finalStateHash, savedAs: m.savedAs, completedAt: m.completedAt,
      }];
    });
  }

  stopAll(): void {
    for (const m of this.runs.values()) if (!m.finished) m.stop();
  }
}
