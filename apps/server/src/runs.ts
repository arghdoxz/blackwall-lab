import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  Run, BranchError, ACTION_EFFECTS, NEEDS_EVIDENCE, DEFENDERS, canonicalJson, harnessSchema, onShiftAt, branchRun, createPolicyDecider, firstContactOrg, replayRecord, resolveOrg,
  type ClockSettings, type Envelope, type GraphNode, type OperatorOperation, type OppositionSummary,
  type Decider, type DefenderKind, type HarnessConfig, type OppositionDecider, type OrgSpec, type OppositionConfig, type DecisionRecord, type DecisionResult, type DefenderProjection, type Metrics, type RunRecord, type SimEvent,
} from '@blackwall/core';
import { compatibleRoute, createHarness, OpenAICompatibleProvider, type ProviderConfig, type ProviderRoute, type ProviderScheduler } from '@blackwall/providers';
import { Mutex } from './mutex';
import { QuotaError, type Store } from './store';

export type { DefenderKind } from '@blackwall/core';
export type Source = 'rules' | 'live' | 'mock' | 'imported';
export type Provenance = 'local' | 'imported';
export const IMPORTED_LABEL = 'imported (unverified telemetry)';
export type Activity = 'idle' | 'step' | 'run' | 'retry' | 'play';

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
  async decide(p: DefenderProjection, signal: AbortSignal, debug?: unknown, options?: { inferenceUnavailable: true }): Promise<DecisionResult> {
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
      return await this.inner.decide(p, signal, debug, options);
    } finally {
      release?.();
      this.active = false;
    }
  }
}

export interface Snapshot {
  tick: number;
  assets: { id: string; deptId: string; label: string; kind: string; integrity: number; availability: number; restricted: boolean; quarantined: boolean; suspended: boolean }[];
  graph: GraphNode[];
  staffOnShift: string[];
  work: { completed: number; blocked: number; dropped: number };
  budgetRemaining: number;
  traffic: Record<string, number>;
  adaptationVerified: boolean;
  /** Observer-only: state hash after this tick completed. Never present in defender snapshots. */
  stateHash?: string;
  opposition?: OppositionSummary;
}

export class RunError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string) {
    super(message ?? code);
  }
}

/** Per-tick snapshots from a run's current state (defender = projection; observer = spectator ground truth). */
export function takeSnapshots(run: Run): { def: Snapshot; obs: Snapshot } {
  const p = run.projection();
  const s = run.spectatorView();
  // The same aggregate result is already available in both live console views.
  const adaptationVerified = s.metrics.adaptation;
  const departments = new Map(run.engine.org.assets.map((asset) => [asset.id, asset.deptId]));
  const staffOnShift = run.engine.org.staff.filter((member) => onShiftAt(member.shift, p.tick)).map((member) => member.id);
  const assetSnapshot = ({ id, label, kind, integrity, availability, restricted, quarantined, suspended }: typeof p.inventory[number]) => ({
    id, label, kind, integrity, availability, restricted, quarantined, suspended, deptId: departments.get(id)!,
  });
  const def: Snapshot = {
    tick: p.tick, adaptationVerified,
    assets: p.inventory.map(assetSnapshot), graph: run.engine.graph('defender'), staffOnShift,
    work: { ...p.work }, budgetRemaining: p.budget.remaining, traffic: { ...p.traffic },
  };
  const h = run.hashAt(s.tick);
  const obs: Snapshot = {
    tick: s.tick, adaptationVerified,
    assets: s.assets.map(assetSnapshot), graph: run.engine.graph('observer'), staffOnShift,
    work: { completed: s.metrics.jobs.completed, blocked: s.metrics.jobs.blocked, dropped: s.metrics.jobs.dropped }, budgetRemaining: p.budget.remaining,
    traffic: { ...s.traffic }, ...(h ? { stateHash: h } : {}), ...(s.hidden.opposition ? { opposition: s.hidden.opposition } : {}),
  };
  return { def, obs };
}

export interface SnapshotSet { def: Map<number, Snapshot>; obs: Map<number, Snapshot> }
export const newSnapshotSet = (): SnapshotSet => ({ def: new Map(), obs: new Map() });
export function collectSnapshots(set: SnapshotSet, run: Run): void {
  const { def, obs } = takeSnapshots(run);
  set.def.set(def.tick, def);
  set.obs.set(obs.tick, obs);
}

const DECISION_EVENT: Record<string, DecisionRecord['status']> = {
  decision_accepted: 'accepted', decision_rejected: 'rejected', missed_decision: 'missed', decision_cancelled: 'cancelled',
};

/** Events a defender may legitimately know about. Everything else (incident_begun, stress_applied, ...) is observer-only. */
const DEFENDER_EVENTS = new Set([
  'tick', 'job_completed', 'job_blocked', 'job_dropped', 'no_decision_requested', 'evidence', 'decision_requested',
  'decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled', 'verification_passed', 'verification_failed',
  'restore_completed', 'restore_failed', 'run_frozen',
  'operator_hint',
]);

export class ManagedRun {
  readonly run: Run;
  readonly tracked: TrackedDecider | null;
  activity: Activity = 'idle';
  error: string | null = null;
  savedAs: string | null = null;
  completedAt: number | null = null;
  private playback: AbortController | null = null;
  private clock: ClockSettings | undefined;
  private defSnaps = new Map<number, Snapshot>();
  private obsSnaps = new Map<number, Snapshot>();
  readonly org: OrgSpec;
  branches = 0;
  /** Manager id of the run this one was branched from, or the save id it was loaded from. */
  readonly parentId: string | null;
  readonly loadedFrom: string | null;
  /** 'imported' when the run (or its prefix) came from an imported record: its telemetry and source were not produced here. */
  readonly provenance: Provenance;

  constructor(
    readonly id: string, readonly seed: number, readonly defender: DefenderKind, readonly source: Source,
    decider: Decider | null, lock: Mutex | null,
    extra: { org?: OrgSpec; opposition?: OppositionConfig | undefined; run?: Run; snaps?: SnapshotSet; parentId?: string; loadedFrom?: string; provenance?: Provenance; harness?: HarnessConfig | undefined; oppositionDecider?: OppositionDecider | undefined; clock?: ClockSettings | undefined } = {},
  ) {
    this.tracked = decider ? new TrackedDecider(decider, lock) : null;
    if (extra.run) {
      this.run = extra.run;
      this.run.handoff(this.tracked, defender);
    } else {
      this.run = new Run({ seed, ...(extra.org ? { org: extra.org } : {}), opposition: extra.opposition, decider: this.tracked, incidentAt: null, defenderKind: defender, harness: extra.harness, oppositionDecider: extra.oppositionDecider });
    }
    this.org = this.run.engine.org;
    this.clock = extra.clock;
    this.run.configureClock(this.clock);
    this.parentId = extra.parentId ?? null;
    this.loadedFrom = extra.loadedFrom ?? null;
    this.provenance = extra.provenance ?? 'local';
    if (extra.snaps) {
      this.defSnaps = extra.snaps.def;
      this.obsSnaps = extra.snaps.obs;
    }
    this.snapshot();
  }

  /** Record per-tick snapshots (defender = from projection; observer = from spectator ground truth). */
  snapshot(): void {
    const { def, obs } = takeSnapshots(this.run);
    this.defSnaps.set(def.tick, def);
    this.obsSnaps.set(obs.tick, obs);
  }

  get busy(): boolean {
    return this.activity !== 'idle';
  }
  get finished(): boolean {
    return this.run.isComplete;
  }

  private async exec(kind: Activity, fn: () => Promise<void>): Promise<void> {
    this.activity = kind;
    this.error = null;
    try {
      await fn();
    } catch (e) {
      this.error = String((e as Error)?.message ?? e).slice(0, 300);
    } finally {
      this.playback = null;
      this.snapshot();
      this.activity = 'idle';
      this.onSettled?.(this);
    }
  }
  onSettled?: (m: ManagedRun) => void;

  startStep(): void {
    void this.exec('step', async () => { await this.run.step(this.clock?.mode === 'real-time' ? this.interval : undefined); });
  }
  startRunToEnd(): void {
    if (this.clock?.mode === 'real-time') { this.startPlayback(); return; }
    const pauseOnMiss = Boolean(this.record().config.harness);
    void this.exec('run', async () => { await this.run.runToEnd(() => this.snapshot(), pauseOnMiss); });
  }
  startRetry(): void {
    void this.exec('retry', async () => { await this.run.retryDecision(); });
  }
  private get interval(): number { return (this.clock?.mode === 'real-time' ? 10000 : 1000) / (this.clock?.speed ?? 1); }

  startPlayback(): void {
    const controller = new AbortController();
    this.playback = controller;
    void this.exec('play', async () => {
      while (!this.finished && !controller.signal.aborted) {
        const interval = this.interval;
        const started = performance.now();
        const result = await this.run.step(this.clock?.mode === 'real-time' ? interval : undefined);
        this.snapshot();
        if (!result.advanced || this.finished || controller.signal.aborted ||
          (this.clock?.mode !== 'real-time' && result.outcome === 'missed')) break;
        try { await delay(Math.max(0, interval - (performance.now() - started)), undefined, { signal: controller.signal }); }
        catch (error) { if (!controller.signal.aborted) throw error; }
      }
    });
  }

  pause(): void { this.playback?.abort(); }

  setSpeed(speed: ClockSettings['speed']): void {
    this.clock = { mode: this.clock?.mode ?? 'turn', speed };
    this.run.configureClock(this.clock);
  }

  applyOperator(env: Envelope, operation: OperatorOperation): void {
    if (this.busy) throw new RunError(409, 'run_busy');
    if (operation.kind === 'hint' && ['none', 'playbook', 'adaptive'].includes(this.defender)) throw new RunError(409, 'no_model_defender');
    const result = this.run.applyOperatorOperation(env, operation);
    if (!result.accepted) throw new RunError(409, result.reason ?? 'operator_refused');
    this.snapshot();
  }

  stop(): void {
    if (this.finished) return;
    this.pause();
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

  /** What the UI may call this run's source: imported runs are never presented as live. */
  get shownSource(): Source {
    return this.provenance === 'imported' ? 'imported' : this.source;
  }
  snapshotTicks(): number[] {
    return [...this.defSnaps.keys()].sort((a, b) => a - b);
  }
  /** One stored snapshot (observer snapshots carry the state hash and exist only in the observer view). */
  snapshotAt(view: 'defender' | 'observer', tick: number): Snapshot | undefined {
    return (view === 'observer' ? this.obsSnaps : this.defSnaps).get(tick);
  }

  originLabel(): string {
    const o = this.tracked?.origin ?? 'rules:none';
    if (this.provenance === 'imported') return `${o} (${IMPORTED_LABEL})`;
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

  /** Organization summary. Never includes the incident binding (that is observer-only and sent separately). */
  orgSummary(view: 'defender' | 'observer') {
    const e = this.run.engine;
    const org = this.org;
    const tick = e.tick;
    const completed = new Set<string>();
    const blocked = new Set<string>();
    for (let i = e.events.length - 1; i >= 0 && e.events[i]!.tick >= tick; i--) {
      const ev = e.events[i]!;
      if (ev.type === 'job_completed') completed.add(String(ev.data.jobId));
      else if (ev.type === 'job_blocked') blocked.add(String(ev.data.jobId));
    }
    // The curated scenario's name and id are hidden from the defender view (they name the scenario).
    const curated = org.kind === 'curated';
    const hideName = view === 'defender' && curated;
    return {
      name: hideName ? 'Curated organization' : org.name,
      kind: org.kind,
      source: hideName ? { kind: 'curated' } : org.source,
      template: hideName ? 'curated' : org.template,
      orgHash: e.orgHash,
      departments: org.departments.map((d) => ({ id: d.id, name: d.name })),
      staff: org.staff.map((st) => ({ id: st.id, name: st.name, role: st.role, deptId: st.deptId, shift: { ...st.shift }, onShift: onShiftAt(st.shift, tick) })),
      jobs: org.jobs.map((j) => ({
        id: j.id, name: j.name, ownerId: j.ownerId, deps: [...j.deps], period: j.period, offset: j.offset, slack: j.slack, weight: j.weight,
        due: tick >= j.offset && (tick - j.offset) % j.period === 0, completed: completed.has(j.id), blocked: blocked.has(j.id),
      })),
      counts: { departments: org.departments.length, staff: org.staff.length, assets: org.assets.length, jobs: org.jobs.length, edges: org.edges.length },
      ...(view === 'observer' ? { maintenance: org.maintenance.map((m) => ({ ...m })) } : {}),
    };
  }

  private latestSnapshots(view: 'defender' | 'observer'): Snapshot[] {
    const ticks = this.snapshotTicks();
    const t = ticks[ticks.length - 1];
    const s = t === undefined ? undefined : this.snapshotAt(view, t);
    return s ? [s] : [];
  }

  view(view: 'defender' | 'observer') {
    const rec = this.record();
    const last = [...rec.decisions].reverse().find((d) => d.status === 'accepted' || d.status === 'rejected' || d.status === 'missed');
    // Defender view: only observable counts. Metrics derived from hidden truth (false positives, compromise, containment timing, state hash) are observer-only.
    const m = rec.metrics;
    const metrics: Partial<Metrics> = view === 'observer' ? m : { jobs: m.jobs, decisions: m.decisions, verification: m.verification, adaptation: m.adaptation, disruptionJobTicks: m.disruptionJobTicks, budgetUsed: m.budgetUsed };
    const latest = this.latestSnapshots(view);
    const operator = view === 'defender' && !this.busy && !this.finished && this.run.tick > (this.run.engine.incidentStartTick ?? Infinity)
      ? this.run.roleProjection() : undefined;
    return {
      id: this.id, seed: this.seed, view,
      status: this.run.status, tick: this.run.tick, episodeLength: rec.config.episodeLength,
      incidentStarted: this.run.incidentStarted,
      defenderKind: this.defender, source: this.shownSource, provenance: this.provenance, origin: this.tracked?.origin ?? 'rules:none', originLabel: this.originLabel(),
      activity: this.activity,
      clock: this.clock ?? { mode: 'turn', speed: 1 }, pausePending: this.playback?.signal.aborted ?? false,
      inferenceUnavailable: this.run.inferenceUnavailable, assisted: this.run.assisted,
      ...(operator ? { operator: {
        envelope: { runId: operator.runId, tick: operator.tick, revision: operator.revision },
        actions: operator.availableActions, targets: operator.legalTargets, evidence: operator.evidence,
        effects: ACTION_EFFECTS, needsEvidence: NEEDS_EVIDENCE,
        minVerifyByTick: operator.minVerifyByTick, assets: operator.inventory.map(({ id, label }) => ({ id, label })),
        canHint: !['none', 'playbook', 'adaptive'].includes(this.defender), pendingHint: this.run.pendingHint,
      } } : {}),
      decisionInFlight: this.run.inferenceStartedAt !== null,
      defenderDecisionInFlight: this.run.defenderDecisionInFlight,
      decisionElapsedMs: this.run.inferenceStartedAt === null ? 0 : Date.now() - this.run.inferenceStartedAt,
      lastLatencyMs: last ? last.latencyMs : null,
      canRetry: this.run.canRetry,
      metrics,
      events: this.timeline(view, rec.decisions),
      decisions: rec.decisions.map((d) => ({
        tick: d.tick, origin: d.origin, status: d.status, reason: d.reason, latencyMs: d.latencyMs, attempts: d.attempts,
        ...(d.candidate ? { candidate: d.candidate } : {}), ...(d.usage ? { usage: d.usage } : {}), ...(d.reportedModel ? { reportedModel: d.reportedModel } : {}),
      })),
      // Only the latest snapshot rides along with every poll; older ones are fetched on demand (GET /api/runs/:id/snapshot).
      snapshots: latest,
      snapshotTicks: this.snapshotTicks(),
      org: this.orgSummary(view),
      graph: this.run.engine.graph(view),
      traffic: this.run.projection().traffic,
      lineage: rec.lineage ?? null, parentId: this.parentId, loadedFrom: this.loadedFrom,
      engineRunId: rec.runId,
      ...(rec.config.harness ? { harness: rec.config.harness } : {}),
      ...(view === 'observer' ? { binding: JSON.parse(JSON.stringify(this.org.binding)) as unknown, spectator: this.run.spectatorView(), opposition: rec.opposition ?? null } : { projection: this.run.projection() }),
      ...(view === 'observer' && rec.sandbox ? { sandbox: true, playerPlays: rec.playerPlays } : {}),
      error: this.error, savedAs: this.savedAs,
      ...(view === 'observer' ? { finalStateHash: rec.finalStateHash } : {}),
    };
  }
}

export interface ManagerOptions {
  runsDir: string;
  lock: Mutex;
  store: Store;
  providerFor: (mock: boolean) => Promise<{ config: ProviderConfig; source: 'live' | 'mock' }>;
  scheduler: ProviderScheduler;
  providers: ReadonlyMap<string, ProviderRoute>;
}

export class RunManager {
  private runs = new Map<string, ManagedRun>();
  private latest = new Map<DefenderKind, ManagedRun>();
  constructor(private opts: ManagerOptions) {}

  get(id: string): ManagedRun | undefined {
    return this.runs.get(id);
  }

  private async makeDecider(defender: DefenderKind, mock: boolean, harness: HarnessConfig | undefined, opposition?: OppositionConfig, prior?: RunRecord, imported = false): Promise<{ decider: Decider; source: Source; lock: Mutex | null; oppositionDecider?: OppositionDecider }> {
    if (harness) {
      const providers = mock ? new Map<string, ProviderRoute>() : new Map(this.opts.providers);
      const needed = defender === 'specialists' || defender === 'multi-provider' ? ['analyst', 'coordinator'] as const : defender === 'model' || defender === 'hybrid' ? ['defender'] as const : [];
      const roles = [...needed, ...(opposition?.actors.some((actor) => actor.policy === 'model') ? ['opposition' as const] : [])];
      if (mock || roles.some((role) => (harness.routes[role] ?? 'basalt') === 'basalt')) {
        const p = await this.opts.providerFor(mock);
        const route = compatibleRoute(p.config, p.source);
        providers.set('basalt', route);
        if (mock) for (const id of Object.values(harness.routes)) if (id) providers.set(id, route);
      }
      for (const role of roles) {
        const route = providers.get(harness.routes[role] ?? 'basalt');
        if (!route) throw new RunError(409, 'route_unavailable', `Configure the ${role} route for this session`);
        if (route.remote && (imported || !route.consent || harness.maxSpendMicros === 0)) throw new RunError(409, 'remote_route_disabled', `The ${role} route requires local provenance, session consent and a positive spend ceiling`);
      }
      const snapshot = harness.snapshot ? this.opts.store.getLesson(harness.snapshot) : undefined;
      if (harness.snapshot && (!snapshot?.passed || this.opts.store.listLessons().active !== harness.snapshot) && !prior) throw new RunError(409, 'snapshot_unavailable', 'Select the active validated lesson snapshot');
      if (harness.snapshot && !snapshot?.passed) throw new RunError(409, 'snapshot_unavailable', 'The pinned lesson snapshot is unavailable');
      try {
        const selected = createHarness({ config: harness, kind: defender, providers, scheduler: this.opts.scheduler,
          ...(snapshot ? { lesson: snapshot.lesson } : {}), ...(prior ? { priorRoles: [...prior.decisions.flatMap((d) => d.roles ?? []), ...(prior.oppositionDecisions ?? []).flatMap((d) => d.audit ? [d.audit] : [])] } : {}),
        });
        const source = roles.length === 0 ? 'rules' : mock ? 'mock' : 'live';
        return { decider: selected.decider, source, lock: null, oppositionDecider: selected.opposition };
      } catch (e) {
        throw new RunError(400, 'harness_config', (e as Error).message);
      }
    }
    if (defender === 'model') {
      const p = await this.opts.providerFor(mock);
      return { decider: new OpenAICompatibleProvider(p.config, { source: p.source }), source: p.source, lock: this.opts.lock };
    }
    if (defender === 'none' || defender === 'playbook' || defender === 'adaptive') return { decider: createPolicyDecider(defender), source: 'rules', lock: null };
    throw new RunError(400, 'harness_config', 'This architecture requires a harness configuration');
  }

  private register(m: ManagedRun): ManagedRun {
    m.onSettled = (r) => this.settled(r);
    this.runs.set(m.id, m);
    this.evict();
    return m;
  }

  async create(seed: number, defender: DefenderKind, mock: boolean, org: OrgSpec = firstContactOrg(), opposition?: OppositionConfig, config?: HarnessConfig, clock?: ClockSettings): Promise<ManagedRun> {
    const id = randomBytes(6).toString('hex');
    const harness = config ?? (['specialists', 'multi-provider', 'hybrid'].includes(defender) || opposition?.actors.some((actor) => actor.policy === 'model') ? harnessSchema.parse({}) : undefined);
    const d = await this.makeDecider(defender, mock, harness, opposition);
    return this.register(new ManagedRun(id, seed, defender, d.source, d.decider, d.lock, { org, opposition, harness, oppositionDecider: d.oppositionDecider, clock }));
  }

  /** Fork a run at `atTick` (0..current tick) under a new defender. The parent is untouched. */
  async branch(parent: ManagedRun, atTick: number, defender: DefenderKind, mock: boolean): Promise<ManagedRun> {
    if (parent.busy) throw new RunError(409, 'run_busy', `run is busy (${parent.activity})`);
    if (atTick < 0 || atTick > parent.run.tick) throw new RunError(400, 'invalid_tick', `atTick must be between 0 and ${parent.run.tick}`);
    const rec = structuredClone(parent.record());
    const harness = rec.config.harness ?? (['specialists', 'multi-provider', 'hybrid'].includes(defender) ? harnessSchema.parse({}) : undefined);
    const prefix = { ...rec, decisions: rec.decisions.filter((decision) => decision.tick <= atTick), ...(rec.oppositionDecisions ? { oppositionDecisions: rec.oppositionDecisions.filter((choice) => choice.tick <= atTick) } : {}) };
    const d = await this.makeDecider(defender, mock, harness, rec.config.opposition, prefix, parent.provenance === 'imported');
    const snaps = newSnapshotSet();
    try {
      // Random branch suffix: engine run ids stay unique across server restarts and repeated branches of the same save.
      const { run } = await branchRun({ ...rec, runId: rec.runId.slice(0, 120) }, atTick, d.decider, { branchId: randomBytes(4).toString('hex'), defenderKind: defender, org: parent.org, onTick: (r) => collectSnapshots(snaps, r) });
      run.configureHarness(harness);
      run.restoreOpposition(prefix.oppositionDecisions ?? [], d.oppositionDecider);
      parent.branches++;
      const id = randomBytes(6).toString('hex');
      return this.register(new ManagedRun(id, parent.seed, defender, d.source, d.decider, d.lock, { run, snaps, parentId: parent.id, provenance: parent.provenance, clock: rec.config.clock }));
    } catch (e) {
      if (e instanceof BranchError) throw new RunError(e.code === 'invalid_tick' ? 400 : 409, `branch_${e.code}`, e.message);
      throw e;
    }
  }

  /** Persist a run's record. Refuses stopped runs (a frozen world cannot be reproduced by replay). */
  save(m: ManagedRun, label?: string): string {
    if (m.busy) throw new RunError(409, 'run_busy', `run is busy (${m.activity})`);
    if (m.run.status === 'stopped') throw new RunError(409, 'run_stopped', 'a stopped run cannot be saved');
    try {
      return this.opts.store.save(m.record(), { ...(label ? { label } : {}), source: m.shownSource, defender: m.defender, ...(m.parentId ? { parentId: m.parentId } : {}), tick: m.run.tick, provenance: m.provenance });
    } catch (e) {
      if (e instanceof QuotaError) throw new RunError(409, 'saves_quota', e.message);
      throw e;
    }
  }

  /** Rebuild a run from a save by replaying to its tick (hash-verified), then hand off to a fresh decider of the original kind. */
  async load(saveId: string): Promise<ManagedRun> {
    const got = this.opts.store.get(saveId);
    if (!got) throw new RunError(404, 'save_not_found');
    const { summary, record } = got;
    const org = resolveOrg(record.config.org);
    if (!org) throw new RunError(409, 'org_unresolvable', 'saved organization cannot be regenerated');
    const snaps = newSnapshotSet();
    const complete = record.status === 'complete';
    // The id is not part of the state hash: every load gets its own engine run id (envelopes never cross loads).
    const loadRunId = `${record.runId.slice(0, 120)}-l${randomBytes(4).toString('hex')}`;
    const res = await replayRecord(record, { ...(complete || record.legacy ? {} : { untilTick: summary.tick }), org, runId: loadRunId, yieldEvery: 5, onTick: (r) => collectSnapshots(snaps, r) });
    if (!res.match) throw new RunError(409, 'load_hash_mismatch', `replay does not reproduce the save: ${res.desync ?? 'state hash differs'}`);
    const kind = DEFENDERS.find((k) => k === record.defender.kind) ?? 'none';
    const imported = summary.provenance === 'imported';
    const mock = summary.source === 'mock';
    const run = res.run;
    run.restoreDecisions(record.decisions); // keep original telemetry (latency, usage, sanitized prompts)
    if (record.lineage) run.setLineage(record.lineage);
    const d = complete ? { decider: null, source: (summary.source as Source), lock: null, oppositionDecider: undefined } : await this.makeDecider(kind, mock, record.config.harness, record.config.opposition, record, imported);
    run.restoreOpposition(record.oppositionDecisions ?? [], d.oppositionDecider);
    const id = randomBytes(6).toString('hex');
    return this.register(new ManagedRun(id, record.seed, kind, d.source, d.decider, d.lock, { run, snaps, loadedFrom: saveId, provenance: imported ? 'imported' : 'local', clock: record.config.clock }));
  }

  private settled(m: ManagedRun): void {
    if (m.run.status === 'complete') {
      m.completedAt = Date.now();
      m.save(this.opts.runsDir);
      const { clock, outageUsed, harness } = m.record().config;
      if (!m.parentId && !m.loadedFrom && !m.run.assisted && !m.run.sandbox && clock?.mode !== 'real-time' && !outageUsed && harness?.visibility !== 'debug' && harness?.memory !== 'learning') this.latest.set(m.defender, m);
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
    const key = (run: ManagedRun) => {
      const { config, orgHash, seed } = run.record();
      return canonicalJson({ seed, orgHash, opposition: config.opposition, actionBudget: config.actionBudget, incidentAtTick: config.incidentAtTick,
        visibility: config.harness?.visibility, memory: config.harness?.memory, snapshot: config.harness?.snapshot,
      });
    };
    const reference = [...this.latest.values()].sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))[0];
    if (!reference) return [];
    const comparisonKey = key(reference);
    return DEFENDERS.flatMap((k) => {
      const m = this.latest.get(k);
      if (!m || key(m) !== comparisonKey) return [];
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
