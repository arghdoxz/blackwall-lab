import { Engine } from './engine';
import { RECORD_SCHEMA, type Decider, type Decision, type DecisionResult, type Envelope, type Metrics, type Origin, type SimEvent, type TokenUsage } from './types';
import { SCENARIO_ID } from './world';
import type { RngStreamInfo } from './rng';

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
  config: { episodeLength: number; actionBudget: number; incidentAtTick: number | null };
  defender: { kind: string; origin: Origin; source: string };
  rngStreams: RngStreamInfo[];
  events: SimEvent[];
  decisions: DecisionRecord[];
  metrics: Metrics;
  status: RunStatus;
  finalStateHash: string;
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
  /** null = no defender at all (no decisions requested). */
  decider: Decider | null;
  /** Tick after which the incident auto-begins; null/undefined = manual via beginIncident(). */
  incidentAt?: number | null;
  episodeLength?: number;
  actionBudget?: number;
  defenderKind?: string;
}

export class Run {
  readonly engine: Engine;
  readonly decider: Decider | null;
  status: RunStatus = 'ready';
  private incidentAt: number | null;
  private decisions: DecisionRecord[] = [];
  private inflight: AbortController | null = null;
  private busy = false;
  private defenderKind: string;
  private retryable: { revision: number } | null = null;

  constructor(opts: RunOptions) {
    this.engine = new Engine({ seed: opts.seed, ...(opts.episodeLength ? { episodeLength: opts.episodeLength } : {}), ...(opts.actionBudget ? { actionBudget: opts.actionBudget } : {}) });
    this.decider = opts.decider;
    this.incidentAt = opts.incidentAt ?? null;
    this.defenderKind = opts.defenderKind ?? opts.decider?.origin ?? 'none';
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
    return this.engine.beginIncident();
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
      if (!this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) this.engine.beginIncident();
      const adv = this.engine.advance();
      let outcome: StepOutcome = 'none';
      if (adv.decisionNeeded) {
        if (this.decider) outcome = await this.requestDecision();
        else this.engine.log('no_decision_requested', { reason: 'no_defender' });
      }
      if (!this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) this.engine.beginIncident();
      if ((this.status as RunStatus) !== 'stopped' && this.engine.complete) this.status = 'complete';
      return {
        tick: this.tick, advanced: adv.advanced, decisionRequested: adv.decisionNeeded && !!this.decider, outcome, reason: adv.reason,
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
    if (this.busy || !this.decider || this.status === 'stopped' || !this.retryable || this.retryable.revision !== this.engine.revision) return 'none';
    this.busy = true;
    try {
      return await this.requestDecision();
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
    const decider = this.decider!;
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
    return {
      schema: RECORD_SCHEMA,
      runId: this.engine.runId,
      seed: this.engine.seed,
      scenarioId: SCENARIO_ID,
      versions: { ...this.engine.versions(), ...(this.decider?.promptVersion ? { promptVersion: this.decider.promptVersion } : {}) },
      config: { episodeLength: this.engine.episodeLength, actionBudget: this.engine.actionBudget, incidentAtTick: this.engine.incidentStartTick },
      defender: { kind: this.defenderKind, origin: this.decider?.origin ?? 'none', source: this.decider?.source ?? 'none' },
      rngStreams: this.engine.rngStreams(),
      events: this.engine.events,
      decisions: this.decisions,
      metrics: this.engine.metrics(),
      status: this.status,
      finalStateHash: this.engine.stateHash(),
    };
  }
}
