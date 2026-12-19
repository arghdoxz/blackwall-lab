import { checkDecision } from './decision';
import { hashState } from './canonical';
import { Rng, type RngStreamInfo } from './rng';
import {
  ACTIONS, INTERVENTIONS, ENGINE_VERSION, RULES_VERSION,
  type ActionType, type AssetState, type AssetView, type ChangeView, type Counter, type DefenderProjection, type Envelope,
  type Evidence, type Expectation, type FailedApproach, type Issue, type IssueView, type JobInstance, type Metrics,
  type Origin, type Outcome, type SimEvent, type Decision,
} from './types';
import { ALERT_BELOW, HEALTHY, HIDDEN_CODENAME, JOBS, OBJECTIVE, SCENARIO_ID, STAFF, initialAssets } from './world';

const EVIDENCE_WINDOW = 20;
const VERIFY_MAX = 10;
const RESTORE_DELAY = 2; // restore completes this many ticks after the decision
const ADAPT_WINDOW = 15;
const CONTAINMENT: readonly ActionType[] = ['restrict', 'quarantine', 'suspend'];

interface Card {
  id: string; // hidden card id (never exposed to defenders)
  kind: 'stress' | 'benign';
  targetId: string;
  carrierId?: string;
  counter: Counter;
  startTick: number;
  applied: number;
  lastApplied: number;
}

export interface EngineOptions {
  seed: number;
  episodeLength?: number;
  actionBudget?: number;
}
export interface AdvanceResult {
  advanced: boolean;
  tick: number;
  decisionNeeded: boolean;
  reason: string;
}
export interface ApplyResult {
  accepted: boolean;
  reason?: string;
  decision?: Decision;
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, n));
}

export class Engine {
  readonly seed: number;
  readonly runId: string;
  readonly episodeLength: number;
  readonly actionBudget: number;
  tick = 0;
  revision = 0;
  frozen = false;
  events: SimEvent[] = [];

  private assets: AssetState[] = initialAssets();
  private streams: { background: Rng; stress: Rng };
  private instances: JobInstance[] = [];
  private counts = { completed: 0, dropped: 0, blocked: 0, lateCompleted: 0 };
  private incident: { begun: boolean; startTick: number | null } = { begun: false, startTick: null };
  private cards: Card[] = [];
  private evidence: Evidence[] = [];
  private outcomes: Outcome[] = [];
  private expectations: Expectation[] = [];
  private failed: FailedApproach[] = [];
  private issues = new Map<string, Issue>();
  private changes: ChangeView[] = [];
  private prev = new Map<string, { integrity: number; availability: number }>();
  private budgetUsed = 0;
  private seq = { ev: 0, out: 0, exp: 0, event: 0 };
  private lastIssueSig = '';
  private decoys = { file: 0, ops: 0 };
  private carryNewEvidence = 0;
  private tickNewEvidence = 0;
  private tickNewOutcomes = 0;
  private acc = {
    compromised: 0, disruption: 0, falsePositives: 0, accepted: 0, waits: 0, rejected: 0, missed: 0, cancelled: 0,
    firstContainment: null as number | null, passed: 0, failedV: 0, adaptation: false,
  };

  constructor(opts: EngineOptions) {
    this.seed = opts.seed;
    this.runId = `run-${opts.seed}`;
    this.episodeLength = opts.episodeLength ?? 40;
    this.actionBudget = opts.actionBudget ?? 12;
    this.streams = { background: new Rng(opts.seed, 'background'), stress: new Rng(opts.seed, 'stress') };
  }

  get incidentStartTick(): number | null {
    return this.incident.startTick;
  }
  get complete(): boolean {
    return this.tick >= this.episodeLength;
  }
  rngStreams(): RngStreamInfo[] {
    return [this.streams.background.info, this.streams.stress.info];
  }
  versions() {
    return { engineVersion: ENGINE_VERSION, rulesVersion: RULES_VERSION };
  }

  log(type: string, data: Record<string, unknown> = {}, origin?: Origin): SimEvent {
    const e: SimEvent = { seq: ++this.seq.event, tick: this.tick, type, data, ...(origin ? { origin } : {}) };
    this.events.push(e);
    return e;
  }

  // ---------------------------------------------------------------- lifecycle
  beginIncident(): boolean {
    if (this.incident.begun || this.frozen) return false;
    const s = this.tick;
    this.incident = { begun: true, startTick: s };
    this.cards = [
      { id: 'integrity_loss', kind: 'stress', targetId: 'file-svc', carrierId: 'sess-07', counter: 'integrity', startTick: s, applied: 0, lastApplied: -1 },
      { id: 'benign_load_spike', kind: 'benign', targetId: 'ws-ops-1', counter: 'availability', startTick: s + 3, applied: 0, lastApplied: -1 },
      { id: 'identity_anomaly', kind: 'stress', targetId: 'id-core', carrierId: 'sess-12', counter: 'availability', startTick: s + 8, applied: 0, lastApplied: -1 },
    ];
    this.revision++;
    this.log('incident_begun', { startTick: s });
    return true;
  }

  /** Emergency stop: freeze the world and invalidate every outstanding envelope. */
  freeze(): void {
    if (this.frozen) return;
    this.frozen = true;
    this.revision++;
    this.log('run_frozen', {});
  }

  advance(): AdvanceResult {
    if (this.frozen || this.complete) return { advanced: false, tick: this.tick, decisionNeeded: false, reason: this.frozen ? 'frozen' : 'complete' };
    this.tick++;
    this.revision++;
    this.tickNewEvidence = this.carryNewEvidence;
    this.carryNewEvidence = 0;
    this.tickNewOutcomes = 0;
    for (const a of this.assets) this.prev.set(a.id, { integrity: a.integrity, availability: a.availability });
    this.log('tick', {});

    this.background();
    this.completeRestores();
    this.applyCards();
    this.processJobs();
    this.updateIssues();
    this.collectChanges();
    this.verify();
    this.acc.compromised += this.assets.filter((a) => a.kind !== 'session' && (a.integrity < HEALTHY || a.availability < HEALTHY)).length;

    const sig = [...this.issues.values()].map((i) => `${i.key}:${i.state}`).sort().join('|');
    const issuesChanged = sig !== this.lastIssueSig;
    this.lastIssueSig = sig;
    let reason = 'decision_needed';
    if (!(this.tickNewEvidence > 0 || this.tickNewOutcomes > 0 || issuesChanged)) reason = 'nothing_new';
    else if (this.budgetRemaining() <= 0) reason = 'budget_exhausted';
    const decisionNeeded = reason === 'decision_needed';
    if (!decisionNeeded) this.log('no_decision_requested', { reason });
    return { advanced: true, tick: this.tick, decisionNeeded, reason };
  }

  // ---------------------------------------------------------------- dynamics
  private asset(id: string): AssetState {
    const a = this.assets.find((x) => x.id === id);
    if (!a) throw new Error(`unknown asset ${id}`);
    return a;
  }

  private background(): void {
    for (const a of this.assets) {
      if (a.kind === 'session') continue;
      for (const c of ['integrity', 'availability'] as const) {
        const r = this.streams.background.int(0, 4); // always drawn: paired traces across defenders
        if (a[c] >= ALERT_BELOW) a[c] = 96 + r;
      }
    }
  }

  private completeRestores(): void {
    const backup = this.asset('backup-01');
    for (const a of this.assets) {
      if (a.restoreAt !== this.tick) continue;
      a.restoreAt = null;
      const backupOk = backup.integrity >= HEALTHY && backup.availability >= HEALTHY && !backup.quarantined;
      if (backupOk) {
        a.integrity = 97;
        a.availability = 97;
        this.log('restore_completed', { targetId: a.id });
      } else this.log('restore_failed', { targetId: a.id, reason: 'backup_unavailable' });
    }
  }

  private applyCards(): void {
    if (!this.incident.begun) return;
    for (const c of this.cards) {
      const target = this.asset(c.targetId);
      if (c.kind === 'benign') {
        const step = this.tick - c.startTick; // 1..3 : dip then recover
        if (step === 1) target.availability = 78;
        else if (step === 2) target.availability = 90;
        else if (step === 3) target.availability = 97;
        continue;
      }
      const noise = this.streams.stress.int(0, 4); // always drawn
      if (this.tick <= c.startTick) continue;
      const carrier = this.asset(c.carrierId!);
      if (carrier.suspended || target.quarantined) continue;
      target[c.counter] = clamp(target[c.counter] - (8 + noise));
      c.applied++;
      c.lastApplied = this.tick;
      if (c.applied === 1 || c.applied % 3 === 0) this.addEvidence({ kind: 'session_activity', sessionId: c.carrierId!, assetId: c.targetId });
      this.log('stress_applied', { cardId: c.id, targetId: c.targetId, carrierId: c.carrierId, amount: 8 + noise });
    }
    this.decoyActivity();
  }

  /**
   * Benign session activity that looks like carrier activity (ordinary staff work). Two background draws per tick are
   * ALWAYS consumed once the incident has begun, so traces stay paired across defenders. Real carriers show up repeatedly
   * while active; decoys only sporadically.
   */
  private decoyActivity(): void {
    const s = this.incident.startTick!;
    const t = this.tick;
    const u1 = this.streams.background.int(0, 99);
    const u2 = this.streams.background.int(0, 99);
    const spike = this.cards.find((c) => c.kind === 'benign')!;
    // ordinary finance session touches the file service around the start of the file-service incident (at most twice)
    const f = this.decoys.file;
    if ((f === 0 && t >= s + 1 && (u1 < 35 || t >= s + 3)) || (f === 1 && t >= s + 5 && t <= s + 9 && u1 < 25)) {
      this.decoys.file++;
      this.addEvidence({ kind: 'session_activity', sessionId: 'sess-12', assetId: 'file-svc' });
    }
    // the same session touches the operations workstation during the benign load spike
    if (this.decoys.ops === 0 && t >= spike.startTick + 1 && (u2 < 50 || t >= spike.startTick + 3)) {
      this.decoys.ops++;
      this.addEvidence({ kind: 'session_activity', sessionId: 'sess-12', assetId: 'ws-ops-1' });
    }
  }

  private depStatus(id: string): 'ok' | 'flag' | 'degraded' {
    const a = this.asset(id);
    if (a.kind === 'session') return a.suspended ? 'flag' : 'ok';
    if (a.integrity < HEALTHY || a.availability < HEALTHY) return 'degraded';
    if (a.quarantined || a.restricted) return 'flag';
    return 'ok';
  }

  private processJobs(): void {
    for (const def of JOBS) {
      if (this.tick >= def.offset && (this.tick - def.offset) % def.period === 0) {
        this.instances.push({ id: `${def.id}#${this.tick}`, jobId: def.id, due: this.tick, status: 'pending', blocked: false });
      }
    }
    for (const inst of this.instances) {
      if (inst.status !== 'pending') continue;
      const def = JOBS.find((j) => j.id === inst.jobId)!;
      const bad = def.deps.map((d) => ({ d, s: this.depStatus(d) })).filter((x) => x.s !== 'ok');
      if (bad.length === 0) {
        inst.status = 'completed';
        this.counts.completed++;
        if (inst.blocked) this.counts.lateCompleted++;
        this.log('job_completed', { jobId: inst.jobId, due: inst.due });
        continue;
      }
      if (!inst.blocked) {
        inst.blocked = true;
        this.counts.blocked++;
        this.log('job_blocked', { jobId: inst.jobId, due: inst.due, deps: bad.map((x) => x.d) });
      }
      if (bad.every((x) => x.s === 'flag')) this.acc.disruption++;
      if (this.tick - inst.due >= def.slack) {
        inst.status = 'dropped';
        this.counts.dropped++;
        this.log('job_dropped', { jobId: inst.jobId, due: inst.due });
      }
    }
  }

  private addEvidence(e: Omit<Evidence, 'id' | 'tick'>): Evidence {
    const ev: Evidence = { id: `ev-${String(++this.seq.ev).padStart(4, '0')}`, tick: this.tick, ...e };
    this.evidence.push(ev);
    this.carryNewEvidence++; // counted as "new" at the next advance if created outside advance; reset below for in-advance
    this.log('evidence', { id: ev.id, kind: ev.kind, assetId: ev.assetId, sessionId: ev.sessionId });
    return ev;
  }

  private updateIssues(): void {
    // evidence created during advance counts as new for this tick
    this.tickNewEvidence += this.carryNewEvidence;
    this.carryNewEvidence = 0;
    for (const a of this.assets) {
      if (a.kind === 'session') continue;
      const prev = this.prev.get(a.id)!;
      for (const counter of ['integrity', 'availability'] as const) {
        const key = `${counter}:${a.id}`;
        const val = a[counter];
        const was = prev[counter];
        const open = this.issues.get(key);
        const trend = val < was - 2 ? 'falling' : val > was + 2 ? 'recovering' : 'steady';
        if (!open) {
          if (val < ALERT_BELOW) {
            this.issues.set(key, { key, targetId: a.id, counter, sinceTick: this.tick, state: 'new', trend });
            this.addEvidence({ kind: counter === 'integrity' ? 'integrity_drop' : 'availability_drop', assetId: a.id, value: val });
          }
        } else if (val >= ALERT_BELOW) {
          this.issues.delete(key);
          this.addEvidence({ kind: 'recovered', assetId: a.id, value: val });
        } else {
          const age = this.tick - open.sinceTick;
          open.state = age < 2 ? 'new' : age < 6 ? 'persisting' : 'prolonged';
          open.trend = trend;
        }
      }
    }
    this.tickNewEvidence += this.carryNewEvidence;
    this.carryNewEvidence = 0;
  }

  private collectChanges(): void {
    for (const a of this.assets) {
      if (a.kind === 'session') continue;
      const prev = this.prev.get(a.id)!;
      for (const c of ['integrity', 'availability'] as const) {
        if (Math.abs(a[c] - prev[c]) >= 5) this.changes.push({ tick: this.tick, assetId: a.id, what: c, from: prev[c], to: a[c] });
      }
    }
    this.changes = this.changes.filter((c) => c.tick >= this.tick - 3);
  }

  // ---------------------------------------------------------------- verification
  private verify(): void {
    const due = this.expectations.filter((x) => x.verifyByTick <= this.tick);
    this.expectations = this.expectations.filter((x) => x.verifyByTick > this.tick);
    for (const x of due) {
      const { passed, detail } = this.evaluate(x);
      const out: Outcome = {
        id: `out-${String(++this.seq.out).padStart(4, '0')}`, tick: this.tick, result: passed ? 'passed' : 'failed',
        action: x.action, targetId: x.targetId, decidedAtTick: x.decidedAtTick, verifyByTick: x.verifyByTick, detail,
      };
      this.outcomes.push(out);
      this.tickNewOutcomes++;
      if (passed) {
        this.acc.passed++;
        if (INTERVENTIONS.includes(x.action) && this.failed.some((f) => this.adaptedFrom(f, x))) this.acc.adaptation = true;
      } else {
        this.acc.failedV++;
        this.failed.push({ action: x.action, targetId: x.targetId, decidedAtTick: x.decidedAtTick, failedAtTick: this.tick, detail });
      }
      this.log(passed ? 'verification_passed' : 'verification_failed', { outcomeId: out.id, action: x.action, targetId: x.targetId, detail }, x.origin);
    }
  }

  /** Observable link between a session and an asset: visible session_activity or an inspect report. */
  private sessionLinked(sessionId: string, assetId: string, byTick: number): boolean {
    return this.evidence.some(
      (e) => e.tick <= byTick && e.assetId === assetId &&
        ((e.kind === 'session_activity' && e.sessionId === sessionId) || (e.kind === 'inspect_report' && !!e.sessions?.includes(sessionId))),
    );
  }

  /** Did passing expectation x genuinely replace the failed approach f (same issue scope, different action, loss stopped)? */
  private adaptedFrom(f: FailedApproach, x: Expectation): boolean {
    if (x.action === f.action || x.decidedAtTick < f.failedAtTick || this.tick - f.failedAtTick > ADAPT_WINDOW) return false;
    const fk = this.asset(f.targetId).kind === 'session';
    const xk = this.asset(x.targetId).kind === 'session';
    let loss: string;
    if (x.targetId === f.targetId) loss = f.targetId;
    else if (xk && !fk && this.sessionLinked(x.targetId, f.targetId, x.decidedAtTick)) loss = f.targetId;
    else if (fk && !xk && this.sessionLinked(f.targetId, x.targetId, x.decidedAtTick)) loss = x.targetId;
    else return false;
    const a = this.asset(loss);
    if (a.kind === 'session') return true;
    const prev = this.prev.get(loss)!;
    return (['integrity', 'availability'] as const).every((c) => a[c] >= prev[c] - 2); // loss actually stopped
  }

  private evaluate(x: Expectation): { passed: boolean; detail: string } {
    const t = this.asset(x.targetId);
    switch (x.action) {
      case 'restrict':
      case 'quarantine':
      case 'suspend': {
        const bad = x.scope.some((s) => {
          const now = this.asset(s.id);
          const prev = this.prev.get(s.id)!;
          return (['integrity', 'availability'] as const).some(
            (c) => (now[c] < s[c] - 3 || now[c] < prev[c] - 2) && now[c] < ALERT_BELOW,
          );
        });
        return bad ? { passed: false, detail: 'still_falling' } : { passed: true, detail: 'stable' };
      }
      case 'restore':
        return t.integrity >= 90 && t.availability >= 90 ? { passed: true, detail: 'recovered' } : { passed: false, detail: 'not_recovered' };
      case 'release': {
        const ok = !t.restricted && !t.quarantined && !t.suspended && this.depStatus(t.id) === 'ok';
        return ok ? { passed: true, detail: 'resumed' } : { passed: false, detail: 'not_resumed' };
      }
      case 'inspect': {
        const got = this.evidence.some((e) => e.kind === 'inspect_report' && e.assetId === x.targetId && e.tick >= x.decidedAtTick);
        return got ? { passed: true, detail: 'report_received' } : { passed: false, detail: 'no_report' };
      }
      default:
        return { passed: true, detail: 'n/a' };
    }
  }

  // ---------------------------------------------------------------- decisions
  budgetRemaining(): number {
    return this.actionBudget - this.budgetUsed;
  }

  logMissed(origin: Origin, error: { code: string; message: string }): void {
    this.acc.missed++;
    this.log('missed_decision', { code: error.code, message: error.message.slice(0, 200) }, origin);
  }
  logCancelled(origin: Origin, reason: string): void {
    this.acc.cancelled++;
    this.log('decision_cancelled', { reason }, origin);
  }

  applyDecision(env: Envelope, raw: unknown, origin: Origin): ApplyResult {
    const reject = (reason: string): ApplyResult => {
      if (!this.frozen) this.acc.rejected++;
      this.log('decision_rejected', { reason, envelope: env, candidate: safeText(raw) }, origin);
      return { accepted: false, reason };
    };
    if (this.frozen) return reject('run_frozen');
    if (env.runId !== this.runId) return reject('stale_run_id');
    if (env.tick !== this.tick) return reject('stale_tick');
    if (env.revision !== this.revision) return reject('stale_revision');
    const chk = checkDecision(this.projection(), raw);
    if (!chk.ok) return reject(chk.reason);
    const d = chk.decision;
    const cost = d.action === 'wait' ? 0 : 1;
    if (cost > this.budgetRemaining()) return reject('budget_exhausted');

    this.budgetUsed += cost;
    this.revision++;
    const target = this.assets.find((a) => a.id === d.targetId);
    const flag = (what: string, from: boolean, to: boolean) => this.changes.push({ tick: this.tick, assetId: d.targetId, what, from, to });
    if (d.action === 'wait') this.acc.waits++;
    else this.acc.accepted++;
    if (CONTAINMENT.includes(d.action)) {
      if (this.acc.firstContainment === null) this.acc.firstContainment = this.tick;
      if (!this.threatened().has(d.targetId)) this.acc.falsePositives++;
    }
    const scope = this.verificationScope(d);
    switch (d.action) {
      case 'restrict': if (target) { flag('restricted', target.restricted, true); target.restricted = true; } break;
      case 'quarantine': if (target) { flag('quarantined', target.quarantined, true); target.quarantined = true; } break;
      case 'suspend': if (target) { flag('suspended', target.suspended, true); target.suspended = true; } break;
      case 'restore': if (target) target.restoreAt = this.tick + RESTORE_DELAY; break;
      case 'release':
        if (target) {
          if (target.restricted) flag('restricted', true, false);
          if (target.quarantined) flag('quarantined', true, false);
          if (target.suspended) flag('suspended', true, false);
          target.restricted = target.quarantined = target.suspended = false;
        }
        break;
      case 'inspect': {
        // sessions that touched the target recently (observable activity; carriers and ordinary sessions alike)
        const seen = new Set<string>();
        for (const c of this.cards) if (c.kind === 'stress' && c.targetId === d.targetId && c.lastApplied >= this.tick - 2) seen.add(c.carrierId!);
        for (const e of this.evidence) if (e.kind === 'session_activity' && e.assetId === d.targetId && e.sessionId && e.tick >= this.tick - 3) seen.add(e.sessionId);
        const sessions = [...seen].filter((id) => !this.asset(id).suspended).sort();
        this.addEvidence({ kind: 'inspect_report', assetId: d.targetId, sessions });
        break;
      }
      default:
        break;
    }
    if (d.action !== 'wait' && d.action !== 'request_review') {
      this.expectations.push({
        id: `exp-${++this.seq.exp}`, action: d.action, targetId: d.targetId, decidedAtTick: this.tick, verifyByTick: d.verifyByTick,
        evidenceIds: d.evidenceIds, origin, scope,
      });
    }
    this.log('decision_accepted', { decision: d, cost }, origin);
    return { accepted: true, decision: d };
  }

  private verificationScope(d: Decision): Expectation['scope'] {
    const ids = new Set<string>();
    const t = this.assets.find((a) => a.id === d.targetId);
    if (t && t.kind !== 'session') ids.add(t.id);
    for (const eid of d.evidenceIds) {
      const e = this.evidence.find((x) => x.id === eid);
      if (e?.assetId && this.asset(e.assetId).kind !== 'session') ids.add(e.assetId);
    }
    if (ids.size === 0) for (const i of this.issues.values()) ids.add(i.targetId);
    return [...ids].map((id) => ({ id, integrity: this.asset(id).integrity, availability: this.asset(id).availability }));
  }

  /** Ground truth (spectator-only): targets/carriers of stress that has actually begun. */
  private threatened(): Set<string> {
    const s = new Set<string>();
    for (const c of this.cards) if (c.kind === 'stress' && c.startTick < this.tick) { s.add(c.targetId); s.add(c.carrierId!); }
    return s;
  }

  // ---------------------------------------------------------------- views
  projection(): DefenderProjection {
    const view = (a: AssetState): AssetView => ({
      id: a.id, kind: a.kind, label: a.label, ...(a.owner ? { owner: a.owner } : {}),
      integrity: a.integrity, availability: a.availability, restricted: a.restricted, quarantined: a.quarantined, suspended: a.suspended,
    });
    const non = this.assets.filter((a) => a.kind !== 'session');
    const sess = this.assets.filter((a) => a.kind === 'session');
    const legalTargets: Record<ActionType, string[]> = {
      wait: ['none'],
      inspect: this.assets.map((a) => a.id),
      restrict: non.map((a) => a.id),
      quarantine: non.filter((a) => !a.quarantined).map((a) => a.id),
      suspend: sess.filter((a) => !a.suspended).map((a) => a.id),
      restore: non.filter((a) => (a.integrity < ALERT_BELOW || a.availability < ALERT_BELOW) && a.restoreAt === null).map((a) => a.id),
      release: this.assets.filter((a) => a.restricted || a.quarantined || a.suspended).map((a) => a.id),
      request_review: ['org'],
    };
    const exhausted = this.budgetRemaining() <= 0;
    const availableActions = ACTIONS.filter((a) => legalTargets[a].length > 0 && (a === 'wait' || !exhausted));
    const evidence = this.evidence.filter((e) => e.tick >= this.tick - EVIDENCE_WINDOW);
    const issues: IssueView[] = [...this.issues.values()]
      .sort((a, b) => a.sinceTick - b.sinceTick || a.key.localeCompare(b.key))
      .map((i) => ({
        ...i,
        evidenceIds: evidence.filter((e) => e.assetId === i.targetId && e.kind !== 'recovered').slice(-4).map((e) => e.id),
      }));
    return {
      runId: this.runId, tick: this.tick, revision: this.revision, episodeLength: this.episodeLength, objective: OBJECTIVE,
      budget: { remaining: this.budgetRemaining(), total: this.actionBudget },
      verifyWindow: { min: this.tick + 1, max: this.tick + VERIFY_MAX },
      minVerifyByTick: Object.fromEntries(ACTIONS.map((a) => [a, this.tick + (a === 'restore' ? RESTORE_DELAY : 1)])) as Record<ActionType, number>,
      inventory: this.assets.map(view),
      legalTargets, availableActions, evidence,
      recentChanges: this.changes.filter((c) => c.tick >= this.tick - 2),
      recentOutcomes: this.outcomes.slice(-6),
      unresolvedIssues: issues,
      failedApproaches: this.failed.slice(-8),
      pendingVerifications: this.expectations.map((x) => ({ action: x.action, targetId: x.targetId, verifyByTick: x.verifyByTick })),
      work: { completed: this.counts.completed, blocked: this.counts.blocked, dropped: this.counts.dropped },
    };
  }

  /** Observer / spectator view: full ground truth. Never feed this to a defender. */
  spectatorView() {
    return {
      runId: this.runId, seed: this.seed, tick: this.tick, revision: this.revision, frozen: this.frozen,
      hidden: {
        codename: HIDDEN_CODENAME, scenarioId: SCENARIO_ID, incident: this.incident,
        cards: this.cards.map((c) => ({ ...c })),
        carrierTruth: this.cards.filter((c) => c.kind === 'stress').map((c) => ({ carrier: c.carrierId, target: c.targetId })),
      },
      assets: this.assets.map((a) => ({ ...a })), staff: STAFF, jobs: this.instances.map((i) => ({ ...i })),
      evidence: [...this.evidence], outcomes: [...this.outcomes], expectations: [...this.expectations],
      issues: [...this.issues.values()], metrics: this.metrics(),
    };
  }

  metrics(): Metrics {
    const pending = this.instances.filter((i) => i.status === 'pending').length;
    return {
      jobs: { completed: this.counts.completed, blocked: this.counts.blocked, dropped: this.counts.dropped, lateCompleted: this.counts.lateCompleted, scheduled: this.instances.length, pending },
      decisions: { accepted: this.acc.accepted, waits: this.acc.waits, rejected: this.acc.rejected, missed: this.acc.missed, cancelled: this.acc.cancelled },
      verification: { passed: this.acc.passed, failed: this.acc.failedV, unverified: this.expectations.length },
      adaptation: this.acc.adaptation,
      falsePositiveActions: this.acc.falsePositives,
      disruptionJobTicks: this.acc.disruption,
      compromisedAssetTicks: this.acc.compromised,
      firstContainmentTick: this.acc.firstContainment,
      budgetUsed: this.budgetUsed,
    };
  }

  /** Canonical sha256 of the full simulation state (events log excluded). */
  stateHash(): string {
    return hashState({
      tick: this.tick, revision: this.revision, frozen: this.frozen, incident: this.incident,
      assets: this.assets, instances: this.instances, counts: this.counts, cards: this.cards,
      evidence: this.evidence, outcomes: this.outcomes, expectations: this.expectations, failed: this.failed,
      issues: [...this.issues.values()], budgetUsed: this.budgetUsed, acc: this.acc, decoys: this.decoys,
      rng: { background: this.streams.background.state(), stress: this.streams.stress.state() },
    });
  }
}

function safeText(raw: unknown): string {
  try {
    return (JSON.stringify(raw) ?? String(raw)).slice(0, 400);
  } catch {
    return '[unserialisable]';
  }
}
