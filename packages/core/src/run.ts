import { Engine } from './engine';
import { RECORD_SCHEMA, type Decider, type Decision, type DecisionResult, type Envelope, type Metrics, type Origin, type SimEvent, type TokenUsage } from './types';
import { SCENARIO_ID } from './world';
import type { OrgSource, OrgSpec } from './org/types';
import type { RngStreamInfo } from './rng';
import type { OppositionConfig, OppositionSummary } from './opposition/types';
import { MAX_PLAYER_PLAYS, PLAYER_OPPOSITION_VERSION, playerPlaySchema, type PlayerPlay, type PlayerPlayRecord } from './opposition/player';
import { checkHarnessDecision, HARNESS_VERSION, scopedProjection, type HarnessConfig, type OppositionDecider, type OppositionDecisionRecord, type RoleAudit } from './harness';
import type { ClockSettings, OperatorEntry, OperatorHint, OperatorOperation } from './operations';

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
  roles?: RoleAudit[];
}

export interface RunRecord {
  schema: typeof RECORD_SCHEMA;
  runId: string;
  seed: number;
  scenarioId: string;
  versions: { engineVersion: string; rulesVersion: string; promptVersion?: string; harnessVersion?: string; oppositionVersion?: typeof PLAYER_OPPOSITION_VERSION };
  config: { episodeLength: number; actionBudget: number; incidentAtTick: number | null; org: OrgSource; opposition?: OppositionConfig; harness?: HarnessConfig; clock?: ClockSettings; outageUsed?: true };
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
  oppositionDecisions?: OppositionDecisionRecord[];
  operatorEntries?: OperatorEntry[];
  sandbox?: true;
  playerPlays?: PlayerPlayRecord[];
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
  harness?: HarnessConfig | undefined;
  oppositionDecider?: OppositionDecider | undefined;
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
  private requestStartedAt: number | null = null;
  private defenderRequest = false;
  private busy = false;
  private defenderKind: string;
  private retryable: { revision: number } | null = null;
  private deferIncident: boolean;
  private deciderFromTick: number | null;
  private modelOpposition: boolean;
  private oppositionDecisions: OppositionDecisionRecord[] = [];
  private oppositionDecider: OppositionDecider | undefined;
  private harness: HarnessConfig | undefined;
  private clock: ClockSettings | undefined;
  private operatorEntries: OperatorEntry[] = [];
  private playerQueue = new Map<number, PlayerPlay>();
  private nextPlayIndex = 0;
  private playerPlays: PlayerPlayRecord[] = [];
  private operatorHint: OperatorHint | undefined;
  private deadline: number | undefined;
  private deadlineExpired = false;
  private outage = false;
  private outageUsed = false;

  constructor(opts: RunOptions) {
    this.engine = new Engine({ seed: opts.seed, ...(opts.org ? { org: opts.org } : {}), ...(opts.runId ? { runId: opts.runId } : {}), ...(opts.episodeLength ? { episodeLength: opts.episodeLength } : {}), ...(opts.actionBudget ? { actionBudget: opts.actionBudget } : {}), ...(opts.opposition ? { opposition: opts.opposition } : {}) });
    this._decider = opts.decider;
    this.modelOpposition = opts.opposition?.actors.some((actor) => actor.policy === 'model') ?? false;
    this.oppositionDecider = opts.oppositionDecider;
    this.harness = opts.harness;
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
  get inferenceStartedAt(): number | null { return this.status === 'stopped' ? null : this.requestStartedAt; }
  get defenderDecisionInFlight(): boolean { return this.defenderRequest && this.inferenceStartedAt !== null; }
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
  restoreOpposition(list: OppositionDecisionRecord[], decider?: OppositionDecider): void {
    this.oppositionDecisions = list.map((entry) => ({ ...entry }));
    this.oppositionDecider = decider;
  }

  configureHarness(config: HarnessConfig | undefined): void {
    this.harness = config;
  }
  configureClock(clock: ClockSettings | undefined): void {
    this.clock = clock;
  }
  get inferenceUnavailable(): boolean { return this.outage; }
  setInferenceUnavailable(unavailable: boolean): void {
    this.outage = unavailable;
    if (unavailable) this.outageUsed = true;
  }
  restoreOutageMetadata(): void { this.outageUsed = true; }
  get assisted(): boolean { return this.operatorEntries.length > 0; }
  get sandbox(): boolean { return this.engine.oppositionConfig?.sandbox === true; }
  get settledPlayerPlays(): readonly PlayerPlayRecord[] { return this.playerPlays; }

  private playEnvelope(): Envelope {
    const { runId, tick, revision } = this.engine;
    return { runId, tick, revision };
  }

  private playerQueueError(env: Envelope) {
    if (!this.sandbox) return 'not_sandbox';
    if (this.isComplete) return 'run_complete';
    const current = this.playEnvelope();
    if (env.runId !== current.runId || env.tick !== current.tick || env.revision !== current.revision) return 'stale_state';
    if (this.busy) return 'run_busy';
    if (!this.incidentStarted) return 'incident_not_started';
  }

  playerDeck() {
    const deck = this.engine.playerDeck();
    if (!deck) return null;
    const envelope = this.playEnvelope();
    return { ...deck, envelope, available: this.playerQueueError(envelope) === undefined,
      queued: Array.from(this.playerQueue, ([index, play]) => ({ index, play: { ...play } })) };
  }

  queuePlayerPlay(env: Envelope, play: unknown): { accepted: true; index: number } | { accepted: false; reason: string } {
    const reason = this.playerQueueError(env);
    if (reason) return { accepted: false, reason };
    const parsed = playerPlaySchema.safeParse(play);
    if (!parsed.success) return { accepted: false, reason: 'illegal_play' };
    if (this.playerQueue.size >= MAX_PLAYER_PLAYS) return { accepted: false, reason: 'queue_full' };
    const index = this.nextPlayIndex++;
    this.playerQueue.set(index, parsed.data);
    return { accepted: true, index };
  }

  cancelPlayerPlay(env: Envelope, index: number): { accepted: true } | { accepted: false; reason: string } {
    const reason = this.playerQueueError(env);
    if (reason) return { accepted: false, reason };
    return this.playerQueue.delete(index) ? { accepted: true } : { accepted: false, reason: 'play_not_found' };
  }

  get pendingHint(): OperatorHint | undefined { return this.operatorHint; }

  /** Operator entries happen at a settled incident tick, after any defender attempts. */
  applyOperatorOperation(env: Envelope, operation: OperatorOperation): { accepted: boolean; reason?: string } {
    if (this.busy || this.isComplete || !this.incidentStarted || this.tick <= this.engine.incidentStartTick!) return { accepted: false, reason: 'not_settled_incident_tick' };
    const p = this.roleProjection();
    if (env.runId !== p.runId || env.tick !== p.tick || env.revision !== p.revision) return { accepted: false, reason: 'stale_operator_state' };
    if (this.operatorEntries.some((entry) => entry.tick === this.tick && entry.operation.kind === operation.kind)) return { accepted: false, reason: 'already_submitted_this_tick' };
    if (operation.kind === 'action') {
      const checked = checkHarnessDecision(p, operation.decision);
      if (!checked.ok) return { accepted: false, reason: checked.reason };
      const applied = this.engine.applyDecision(env, checked.decision, 'operator');
      if (!applied.accepted) return applied;
      operation = { kind: 'action', decision: checked.decision };
    } else {
      const { hint } = operation;
      if (!p.inventory.some((asset) => asset.id === hint.targetId)) return { accepted: false, reason: 'hint_target_not_visible' };
      this.operatorHint = hint;
      this.engine.log('operator_hint', hint, 'operator');
    }
    this.operatorEntries.push({ tick: this.tick, operation });
    this.retryable = null;
    this.markTick();
    return { accepted: true };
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
  roleProjection() {
    const raw = this.projection();
    if (!this.harness) return raw;
    const view = scopedProjection(raw, this.harness, this.events, this.harness.visibility === 'investigation' ? this.engine.inspectedSessions() : []);
    if (this.harness.visibility === 'current' || this.harness.memory === 'ablation') return view;
    const visible = new Set(view.inventory.map((asset) => asset.id));
    return {
      ...view,
      organizationGraph: this.engine.graph('defender').filter((node) => visible.has(node.id)).map((node) => ({ assetId: node.id, upstream: node.upstream.filter((id) => visible.has(id)) })),
      episodeHistory: this.engine.observedOutcomes().filter((outcome) => visible.has(outcome.targetId)).slice(-12)
        .map(({ tick, result, action, targetId }) => ({ tick, result, action, targetId })),
    };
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
  async step(deadlineMs?: number): Promise<StepResult> {
    if (this.busy) throw new Error('step already in progress');
    const from = this.engine.events.length;
    if (this.status === 'stopped' || this.engine.complete) {
      if (this.status !== 'stopped') this.status = 'complete';
      return { tick: this.tick, advanced: false, decisionRequested: false, outcome: 'none', complete: true, newEvents: [] };
    }
    this.busy = true;
    this.deadline = deadlineMs === undefined ? undefined : performance.now() + deadlineMs;
    const timeout = deadlineMs === undefined ? undefined : setTimeout(() => {
      this.deadlineExpired = true;
      this.inflight?.abort();
    }, deadlineMs);
    try {
      this.status = 'running';
      // An incident scheduled for the current tick (incl. tick 0, i.e. begun before the first step) starts before advancing.
      if (!this.engine.frozen && this.incidentAt !== null && this.engine.tick === this.incidentAt && !this.incidentStarted) {
        this.engine.beginIncident();
        this.markTick(); // tick-0 hash reflects the incident whether it was begun manually or by schedule
      }
      const modelTurns = this.engine.oppositionModelTurns();
      const revision = this.engine.revision;
      const nextTick = this.tick + 1;
      const choices = modelTurns.length ? await this.chooseOpposition(modelTurns) : undefined;
      if (this.engine.frozen) {
        if (modelTurns.length) this.engine.log('opposition_cancelled', { scheduledTick: nextTick }, 'harness');
        return { tick: this.tick, advanced: false, decisionRequested: false, outcome: 'cancelled', complete: true, newEvents: this.engine.events.slice(from) };
      }
      if (choices && (revision !== this.engine.revision || nextTick !== this.tick + 1)) {
        return { tick: this.tick, advanced: false, decisionRequested: false, outcome: 'cancelled', reason: 'stale_opposition_turn', complete: false, newEvents: this.engine.events.slice(from) };
      }
      const plays = this.playerQueue.size ? [...this.playerQueue.values()] : undefined;
      const adv = this.engine.advance(choices && new Map(choices.map(({ actorId, result }) => [actorId, result])), plays);
      if (adv.advanced && plays) {
        this.playerQueue.clear();
        for (const [index, outcome] of (adv.playerOutcomes ?? []).entries()) {
          const { cardId, zoneId, targetId } = plays[index]!;
          this.playerPlays.push({ tick: this.tick, cardId, zoneId, targetId: targetId ?? null, outcome });
        }
      }
      if (choices) this.oppositionDecisions.push(...choices);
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
      clearTimeout(timeout);
      this.deadline = undefined;
      this.deadlineExpired = false;
      this.busy = false;
    }
  }

  async runToEnd(onStep?: (r: StepResult) => void, pauseOnMiss = false): Promise<void> {
    while (!this.isComplete) {
      const r = await this.step();
      onStep?.(r);
      if (!r.advanced || (pauseOnMiss && r.outcome === 'missed')) break;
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
    this.playerQueue.clear();
    this.engine.freeze();
    this.inflight?.abort();
  }

  private get deadlinePassed(): boolean { return this.deadlineExpired || (this.deadline !== undefined && performance.now() >= this.deadline); }

  private async chooseOpposition(turns: ReturnType<Engine['oppositionModelTurns']>): Promise<OppositionDecisionRecord[]> {
    const ac = new AbortController();
    this.inflight = ac;
    this.requestStartedAt = Date.now();
    const tick = this.tick + 1;
    const envelope: Envelope = { runId: this.engine.runId, tick, revision: this.engine.revision };
    const choices: OppositionDecisionRecord[] = [];
    let onAbort!: () => void;
    const aborted = new Promise<null>((resolve) => { onAbort = () => resolve(null); ac.signal.addEventListener('abort', onAbort, { once: true }); });
    try {
      for (const { actorId, observation } of turns) {
        if (ac.signal.aborted) break;
        if (this.deadlinePassed || this.inferenceUnavailable) break;
        const result = await Promise.race([
          Promise.resolve().then(() => this.oppositionDecider?.choose(actorId, observation, envelope, ac.signal)).catch(() => undefined), aborted,
        ]);
        if (ac.signal.aborted || this.deadlinePassed) break;
        choices.push({ tick, actorId, ...(result ?? { result: { status: 'missed' } }) });
      }
      if (!this.engine.frozen) {
        for (const { actorId } of turns.slice(choices.length)) choices.push({ tick, actorId, result: { status: 'missed' } });
      }
      return choices;
    } finally {
      ac.signal.removeEventListener('abort', onAbort);
      this.inflight = null;
      this.requestStartedAt = null;
    }
  }

  private async requestDecision(): Promise<StepOutcome> {
    const decider = this._decider!;
    const raw = this.engine.projection();
    const harness = decider.source === 'replay' ? undefined : this.harness;
    const scopedProjection = harness ? this.roleProjection() : raw;
    const hint = this.operatorHint;
    this.operatorHint = undefined;
    const model = decider.source !== 'rules' && decider.source !== 'replay';
    const visibleHint = hint && (decider.source === 'replay' ? this.roleProjection() : scopedProjection).inventory.some((asset) => asset.id === hint.targetId);
    const projection = model && hint && visibleHint
      ? { ...scopedProjection, operatorHint: hint } : scopedProjection;
    const env: Envelope = { runId: projection.runId, tick: projection.tick, revision: projection.revision };
    this.engine.log('decision_requested', { revision: env.revision }, 'harness');
    const ac = new AbortController();
    this.inflight = ac;
    this.requestStartedAt = decider.source === 'rules' || decider.source === 'replay' ? null : Date.now();
    this.defenderRequest = this.requestStartedAt !== null;
    const aborted = new Promise<'aborted'>((res) => ac.signal.addEventListener('abort', () => res('aborted'), { once: true }));
    const started = performance.now();
    const unavailable = model && this.inferenceUnavailable;
    const pending: Promise<DecisionResult> = (async () => {
      if (unavailable && this.defenderKind !== 'hybrid') return { ok: false, error: { code: 'simulated_outage', message: 'Inference is disabled for this run' }, latencyMs: 0, attempts: 0 };
      if (model && this.deadlinePassed) return { ok: false, latencyMs: 0, attempts: 0 };
      return decider.decide(projection, ac.signal, harness?.visibility === 'debug' && !this.sandbox ? this.spectatorView() : undefined, unavailable ? { inferenceUnavailable: true } : undefined);
    })().catch(
      (e: unknown): DecisionResult => ({ ok: false, error: { code: 'decider_exception', message: String((e as Error)?.message ?? e) }, latencyMs: 0, attempts: 0 }),
    );
    const first = await Promise.race([pending, aborted]);
    this.inflight = null;
    this.requestStartedAt = null;
    this.defenderRequest = false;
    const base = { tick: env.tick, revision: env.revision, origin: first === 'aborted' ? decider.origin : first.origin ?? decider.origin };
    if ((this.status as RunStatus) === 'stopped') {
      this.engine.logCancelled(decider.origin, 'stopped');
      this.decisions.push({ ...base, status: 'cancelled', latencyMs: 0, attempts: 0 });
      // A late result is routed through the envelope check: the frozen engine rejects it, world untouched.
      void pending.then((late) => {
        if (late.ok && !harness) this.engine.applyDecision(env, late.decision, decider.origin);
      });
      return 'cancelled';
    }
    const result: DecisionResult = first === 'aborted' || (model && this.deadlinePassed)
      ? { ok: false, error: { code: 'deadline_miss', message: 'Simulation tick deadline elapsed' }, latencyMs: Math.round(performance.now() - started), attempts: 0 }
      : first;
    if (hint && (!visibleHint || base.origin.startsWith('rules:') || result.error?.code === 'simulated_outage')) this.operatorHint = hint;
    const meta = {
      latencyMs: result.latencyMs, attempts: result.attempts,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.estimatedPromptTokens !== undefined ? { estimatedPromptTokens: result.estimatedPromptTokens } : {}),
      ...(result.sanitizedRequest !== undefined ? { sanitizedRequest: result.sanitizedRequest } : {}),
      ...(result.sanitizedResponse !== undefined ? { sanitizedResponse: result.sanitizedResponse } : {}),
      ...(result.reportedModel ? { reportedModel: result.reportedModel } : {}),
      ...(result.roles ? { roles: result.roles } : {}),
    };
    const scoped = harness && result.decision ? checkHarnessDecision(projection, result.decision) : undefined;
    if (!result.ok || !result.decision || scoped?.ok === false) {
      const error = scoped?.ok === false ? { code: 'invalid_decision', message: scoped.reason } : result.error ?? { code: 'no_decision', message: 'decider returned no decision' };
      this.engine.logMissed(base.origin, error);
      this.decisions.push({ ...base, status: 'missed', reason: `${error.code}: ${error.message}`.slice(0, 300), ...meta });
      this.retryable = { revision: this.engine.revision };
      return 'missed';
    }
    this.retryable = null;
    const applied = this.engine.applyDecision(env, result.decision, base.origin);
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
      versions: { ...this.engine.versions(), ...(this._decider?.promptVersion ? { promptVersion: this._decider.promptVersion } : {}), ...(this.harness || this.modelOpposition ? { harnessVersion: HARNESS_VERSION } : {}), ...(this.sandbox ? { oppositionVersion: PLAYER_OPPOSITION_VERSION } : {}) },
      config: { episodeLength: this.engine.episodeLength, actionBudget: this.engine.actionBudget, incidentAtTick: this.engine.incidentStartTick, org: this.engine.org.source, ...(oppCfg ? { opposition: oppCfg } : {}), ...(this.harness ? { harness: this.harness } : {}), ...(this.clock ? { clock: this.clock } : {}), ...(this.outageUsed ? { outageUsed: true } : {}) },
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
      ...(this.modelOpposition ? { oppositionDecisions: this.oppositionDecisions } : {}),
      ...(this.operatorEntries.length ? { operatorEntries: this.operatorEntries } : {}),
      ...(this.sandbox ? { sandbox: true, playerPlays: [...this.playerPlays] } : {}),
    };
  }
}
