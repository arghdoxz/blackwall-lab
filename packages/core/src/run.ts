import { Engine } from './engine';
import { RECORD_SCHEMA, type Decider, type Decision, type DecisionResult, type Envelope, type Metrics, type Origin, type SimEvent, type TokenUsage } from './types';
import { SCENARIO_ID } from './world';
import type { OrgSource, OrgSpec } from './org/types';
import type { RngStreamInfo } from './rng';
import type { OppositionConfig, OppositionSummary } from './opposition/types';

export interface DecisionRecord {
  tick: number;
  revision: number;
  origin: Origin;
  status: 'accepted' | 'rejected' | 'missed' | 'cancelled';
  candidate?: Decision;
  reason?: string;
  latencyMs: number;
  attempts: number;
  usage?: TokenUsage;
  estimatedPromptTokens?: number;
  sanitizedRequest?: unknown;
  sanitizedResponse?: unknown;
  reportedModel?: string;
}

export interface RunRecord {
  schema: typeof RECORD_SCHEMA;
  runId: string;
  seed: number;
  scenarioId: string;
  versions: { engineVersion: string; rulesVersion: string; promptVersion?: string };
  config: { episodeLength: number; actionBudget: number; incidentAtTick: number | null; org: OrgSource; opposition?: OppositionConfig };
  /** Hash of the canonical org spec the run was played on. */
  orgHash: string;
  /** Set on records migrated from an older schema (replayed by event/metrics match, not state hash). */
  legacy?: boolean;
  defender: { kind: string; origin: Origin; source: string };
  /** Tick at which the (first) decider took over; absent = derived from defender.origin (0, or no decider). */
  deciderFromTick?: number;
  rngStreams: RngStreamInfo[];
  events: SimEvent[];
  decisions: DecisionRecord[];
  metrics: Metrics;
  status: RunStatus;
  finalStateHash: string;
  /** stateHash after each step completes (incl. any decision/retry/incident start at that tick); tick 0 = initial. Absent on legacy records. */
  tickHashes?: Record<number, string>;
  /** Present on branches: where the run diverged from its parent. */
  lineage?: RunLineage;
  /** Opposition outcome summary (observer-only); absent on the legacy First Contact path. */
  opposition?: OppositionSummary;
}

export interface RunLineage {
  parentRunId: string;
  parentRecordHash?: string;
  branchTick: number;
  parentHashAtTick: string;
}

export type RunStatus = 'ready' | 'running' | 'complete' | 'stopped';
export type StepOutcome = 'none' | 'accepted' | 'rejected' | 'missed' | 'cancelled';
export interface StepResult {
  tick: number;
  advanced: boolean;
  decisionRequested: boolean;
  outcome: StepOutcome;
  reason?: string;
  complete: boolean;
  newEvents: SimEvent[];
}

export interface RunOptions {
  seed: number;
  /** Organization to simulate; default First Contact. */
  org?: OrgSpec;
  runId?: string;
  /** null = no defender at all (no decisions requested). */
  decider: Decider | null;
  /** Tick after which the incident auto-begins; null/undefined = manual via beginIncident(). */
  incidentAt?: number | null;
  episodeLength?: number;
  actionBudget?: number;
  defenderKind?: string;
  /** Replay/branch only: the end-of-step incident auto-begin is left to the caller (so recorded retries are applied first). */
  deferIncident?: boolean;
  /** Autonomous opposition config; absent = legacy First Contact path. */
  opposition?: OppositionConfig | undefined;
}

export class Run {
  readonly engine: Engine;
  private _decider: Decider | null;
  private tickHashes: Record<number, string> = {};
  private lineage: RunLineage | undefined;
  status: RunStatus = 'ready';
  private incidentAt: number | null;
  private decisions: DecisionRecord[] = [];
  private inflight: AbortController | null = null;
  private busy = false;
  private defenderKind: string;
  private retryable: { revision: number } | null = null;
  private deferIncident: boolean;
  private deciderFromTick: number | null;

  constructor(opts: RunOptions) {
    this.engine = new Engine({ seed: opts.seed, ...(opts.org ? { org: opts.org } : {}), ...(opts.runId ? { runId: opts.runId } : {}), ...(opts.episodeLength ? { episodeLength: opts.episodeLength } : {}), ...(opts.actionBudget ? { actionBudget: opts.actionBudget } : {}), ...(opts.opposition ? { opposition: opts.opposition } : {}) });
    this._decider = opts.decider;
    this.deferIncident = opts.deferIncident === true;
    this.deciderFromTick = opts.decider ? 0 : null;
    this.incidentAt = opts.incidentAt ?? null;
    this.defenderKind = opts.defenderKind ?? opts.decider?.origin ?? 'none';
    this.markTick();
  }

  get decider(): Decider | null {
    return this._decider;
  }
  get isBusy(): boolean {
    return this.busy;
  }
  /** True when a missed decision at the current revision can be re-requested. */
  get canRetry(): boolean {
    return !this.busy && !!this._decider && this.status !== 'stopped' && !!this.retryable && this.retryable.revision === this.engine.revision;
  }
  /** Finish a step's deferred incident auto-begin (replay/branch only). */
  beginScheduledIncident(): void {
    if (!this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) this.beginIncident();
  }

  /** Record the state hash for the current tick (overwrites: later changes at the same tick, e.g. retry or incident start, win). */
  private markTick(): void {
    this.tickHashes[this.engine.tick] = this.engine.stateHash();
  }

  /** Swap the decider between steps (used when a branch or a loaded save hands control to a new defender). */
  handoff(decider: Decider | null, defenderKind?: string): void {
    if (this.busy) throw new Error('cannot hand off while a decision is in flight');
    this._decider = decider;
    if (decider && this.deciderFromTick === null) this.deciderFromTick = this.engine.tick;
    this.defenderKind = defenderKind ?? decider?.origin ?? 'none';
    // A miss at the current revision stays retryable (the revision check drops it once the world has moved on).
    if (this.retryable && (!decider || this.retryable.revision !== this.engine.revision)) this.retryable = null;
  }

  /** Internal: install the original decision list (branches keep the parent's prefix decisions with original origins). */
  restoreDecisions(list: DecisionRecord[]): void {
    this.decisions = list.map((d) => ({ ...d }));
  }
  setLineage(l: RunLineage): void {
    this.lineage = l;
  }
  hashAt(tick: number): string | undefined {
    return this.tickHashes[tick];
  }

  get tick(): number {
    return this.engine.tick;
  }
  get isComplete(): boolean {
    return this.status === 'complete' || this.status === 'stopped';
  }
  get incidentStarted(): boolean {
    return this.engine.incidentStartTick !== null;
  }

  projection() {
    return this.engine.projection();
  }
  spectatorView() {
    return this.engine.spectatorView();
  }
  get events(): SimEvent[] {
    return this.engine.events;
  }

  /** Begin the incident (between steps only). */
  beginIncident(): boolean {
    if (this.busy) throw new Error('cannot begin incident while a decision is in flight');
    const began = this.engine.beginIncident();
    this.markTick();
    return began;
  }

  /** Advance one tick; if a decision point arises, await the decider. */
  async step(): Promise<StepResult> {
    if (this.busy) throw new Error('step already in progress');
    const from = this.engine.events.length;
    if (this.status === 'stopped' || this.engine.complete) {
      if (this.status !== 'stopped') this.status = 'complete';
      return { tick: this.tick, advanced: false, decisionRequested: false, outcome: 'none', complete: true, newEvents: [] };
    }
    this.busy = true;
    try {
      this.status = 'running';
      // An incident scheduled for the current tick (incl. tick 0, i.e. begun before the first step) starts before advancing.
      if (!this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) {
        this.engine.beginIncident();
        this.markTick(); // tick-0 hash reflects the incident whether it was begun manually or by schedule
      }
      const adv = this.engine.advance();
      let outcome: StepOutcome = 'none';
      if (adv.decisionNeeded) {
        if (this._decider) outcome = await this.requestDecision();
        else this.engine.log('no_decision_requested', { reason: 'no_defender' });
      }
      if (!this.deferIncident && !this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) this.engine.beginIncident();
      if ((this.status as RunStatus) !== 'stopped' && this.engine.complete) this.status = 'complete';
      this.markTick();
      return {
        tick: this.tick, advanced: adv.advanced, decisionRequested: adv.decisionNeeded && !!this._decider, outcome, reason: adv.reason,
        complete: this.isComplete, newEvents: this.engine.events.slice(from),
      };
    } finally {
      this.busy = false;
    }
  }

  async runToEnd(onStep?: (r: StepResult) => void): Promise<void> {
    while (!this.isComplete) {
      const r = await this.step();
      onStep?.(r);
      if (!r.advanced) break;
    }
  }

  /** Re-request a decision after a missed one (same tick/revision only). */
  async retryDecision(): Promise<StepOutcome> {
    if (this.busy || !this._decider || this.status === 'stopped' || !this.retryable || this.retryable.revision !== this.engine.revision) return 'none';
    this.busy = true;
    try {
      const out = await this.requestDecision();
      this.markTick();
      return out;
    } finally {
      this.busy = false;
    }
  }

  /** Emergency stop: cancel in-flight decision, invalidate late results, freeze the world. */
  stop(): void {
    if (this.status === 'stopped') return;
    this.status = 'stopped';
    this.engine.freeze();
    this.inflight?.abort();
  }

  private async requestDecision(): Promise<StepOutcome> {
    const decider = this._decider!;
    const projection = this.engine.projection();
    const env: Envelope = { runId: projection.runId, tick: projection.tick, revision: projection.revision };
    this.engine.log('decision_requested', { revision: env.revision }, 'harness');
    const ac = new AbortController();
    this.inflight = ac;
    const aborted = new Promise<'aborted'>((res) => ac.signal.addEventListener('abort', () => res('aborted'), { once: true }));
    const pending: Promise<DecisionResult> = (async () => decider.decide(projection, ac.signal))().catch(
      (e: unknown): DecisionResult => ({ ok: false, error: { code: 'decider_exception', message: String((e as Error)?.message ?? e) }, latencyMs: 0, attempts: 0 }),
    );
    const first = await Promise.race([pending, aborted]);
    this.inflight = null;
    const base = { tick: env.tick, revision: env.revision, origin: decider.origin };
    if (first === 'aborted' || (this.status as RunStatus) === 'stopped') {
      this.engine.logCancelled(decider.origin, 'stopped');
      this.decisions.push({ ...base, status: 'cancelled', latencyMs: 0, attempts: 0 });
      // A late result is routed through the envelope check: the frozen engine rejects it, world untouched.
      void pending.then((late) => {
        if (late.ok) this.engine.applyDecision(env, late.decision, decider.origin);
      });
      return 'cancelled';
    }
    const result = first;
    const meta = {
      latencyMs: result.latencyMs, attempts: result.attempts,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.estimatedPromptTokens !== undefined ? { estimatedPromptTokens: result.estimatedPromptTokens } : {}),
      ...(result.sanitizedRequest !== undefined ? { sanitizedRequest: result.sanitizedRequest } : {}),
      ...(result.sanitizedResponse !== undefined ? { sanitizedResponse: result.sanitizedResponse } : {}),
      ...(result.reportedModel ? { reportedModel: result.reportedModel } : {}),
    };
    if (!result.ok || !result.decision) {
      const error = result.error ?? { code: 'no_decision', message: 'decider returned no decision' };
      this.engine.logMissed(decider.origin, error);
      this.decisions.push({ ...base, status: 'missed', reason: `${error.code}: ${error.message}`.slice(0, 300), ...meta });
      this.retryable = { revision: this.engine.revision };
      return 'missed';
    }
    this.retryable = null;
    const applied = this.engine.applyDecision(env, result.decision, decider.origin);
    this.decisions.push({ ...base, status: applied.accepted ? 'accepted' : 'rejected', candidate: result.decision, ...(applied.reason ? { reason: applied.reason } : {}), ...meta });
    return applied.accepted ? 'accepted' : 'rejected';
  }

  record(): RunRecord {
    const oppCfg = this.engine.oppositionConfig;
    const oppSum = this.engine.oppositionSummary();
    return {
      schema: RECORD_SCHEMA,
      runId: this.engine.runId,
      seed: this.engine.seed,
      scenarioId: oppCfg?.scenario ?? SCENARIO_ID,
      versions: { ...this.engine.versions(), ...(this._decider?.promptVersion ? { promptVersion: this._decider.promptVersion } : {}) },
      config: { episodeLength: this.engine.episodeLength, actionBudget: this.engine.actionBudget, incidentAtTick: this.engine.incidentStartTick, org: this.engine.org.source, ...(oppCfg ? { opposition: oppCfg } : {}) },
      orgHash: this.engine.orgHash,
      defender: { kind: this.defenderKind, origin: this._decider?.origin ?? 'none', source: this._decider?.source ?? 'none' },
      ...(this.deciderFromTick !== null ? { deciderFromTick: this.deciderFromTick } : {}),
      rngStreams: this.engine.rngStreams(),
      events: this.engine.events,
      decisions: this.decisions,
      metrics: this.engine.metrics(),
      status: this.status,
      finalStateHash: this.engine.stateHash(),
      tickHashes: { ...this.tickHashes },
      ...(this.lineage ? { lineage: this.lineage } : {}),
      ...(oppSum ? { opposition: oppSum } : {}),
    };
  }
}
