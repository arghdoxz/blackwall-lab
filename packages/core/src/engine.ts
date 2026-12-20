import { checkDecision } from './decision';
import { hashState } from './canonical';
import { Rng, type RngStreamInfo } from './rng';
import {
  ACTIONS, INTERVENTIONS, ENGINE_VERSION, RULES_VERSION,
  type ActionType, type AssetState, type AssetView, type ChangeView, type Counter, type DefenderProjection, type Envelope,
  type Evidence, type Expectation, type FailedApproach, type Issue, type IssueView, type JobInstance, type Metrics,
  type Origin, type Outcome, type SimEvent, type Decision,
} from './types';
import { ALERT_BELOW, HEALTHY, HIDDEN_CODENAME, OBJECTIVE, SCENARIO_ID } from './world';
import { assetsFromSpec } from './org/build';
import { firstContactOrg } from './org/curated';
import { onShiftAt, orgHash, type OrgSpec } from './org/types';
import { topoOrder } from './org/validate';
import { Opposition } from './opposition/opposition';
import { CARD_BY_ID, cardNoise } from './opposition/cards';
import { isLegacyConfig, validateOppositionConfig } from './opposition/config';
import type { OppositionConfig, OppositionSummary } from './opposition/types';
import type { PlayerOutcome, PlayerPlay } from './opposition/player';

const EVIDENCE_WINDOW = 20;
const VERIFY_MAX = 10;
const RESTORE_DELAY = 2; // restore completes this many ticks after the decision
const ADAPT_WINDOW = 15;
const OBSERVATION_HISTORY_TICKS = 5; // current tick, up to 3 ticks of lag, and the tick before the lagged reading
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

export type DepStatus = 'ok' | 'flag' | 'degraded';
const RANK: Record<DepStatus, number> = { ok: 0, flag: 1, degraded: 2 };
const MAINTENANCE_AVAILABILITY = 70;

export interface GraphNode {
  id: string;
  upstream: string[];
  downstream: string[];
  /** Effective status: worst of the asset's own status and everything it transitively depends on. */
  status: DepStatus;
  /** Asset id responsible for a non-ok status (itself or an upstream asset); null when ok. */
  cause: string | null;
}

export interface EngineOptions {
  seed: number;
  org?: OrgSpec;
  runId?: string;
  episodeLength?: number;
  actionBudget?: number;
  /** Autonomous opposition (Phase 03). Absent (or the legacy first-contact marker) = the legacy scripted First Contact path. */
  opposition?: OppositionConfig;
}
export interface AdvanceResult {
  advanced: boolean;
  tick: number;
  decisionNeeded: boolean;
  reason: string;
  playerOutcomes?: PlayerOutcome[];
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

  readonly org: OrgSpec;
  readonly orgHash: string;
  private assets: AssetState[];
  private byId = new Map<string, AssetState>();
  private backupOf = new Map<string, string>();
  private staffById = new Map<string, OrgSpec['staff'][number]>();
  private jobsById = new Map<string, OrgSpec['jobs'][number]>();
  private up = new Map<string, string[]>();
  private down = new Map<string, string[]>();
  private topo: string[] = [];
  private closureMemo = new Map<string, string[]>();
  private eff = new Map<string, { status: DepStatus; cause: string | null }>();
  private traffic: Record<string, number> = {};
  private tickCompleted: OrgSpec['jobs'] = [];
  private streams: { background: Rng; stress: Rng; traffic: Rng };
  private instances: JobInstance[] = [];
  private counts = { completed: 0, dropped: 0, blocked: 0, lateCompleted: 0 };
  private incident: { begun: boolean; startTick: number | null } = { begun: false, startTick: null };
  private cards: Card[] = [];
  private opp: Opposition | null = null;
  private hist = new Map<string, { i: number; a: number }[]>();
  private assetZone = new Map<string, string>();
  private lagZones = new Map<string, number>();
  private resist = new Set<string>();
  private oppTraffic: Record<string, number> = {};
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
    this.runId = opts.runId ?? `run-${opts.seed}`;
    this.org = opts.org ?? firstContactOrg();
    this.orgHash = orgHash(this.org);
    this.assets = assetsFromSpec(this.org);
    for (const a of this.assets) this.byId.set(a.id, a);
    for (const a of this.org.assets) if (a.backupId) this.backupOf.set(a.id, a.backupId);
    for (const st of this.org.staff) this.staffById.set(st.id, st);
    for (const j of this.org.jobs) this.jobsById.set(j.id, j);
    for (const a of this.assets) { this.up.set(a.id, []); this.down.set(a.id, []); }
    for (const e of this.org.edges) { this.up.get(e.from)!.push(e.to); this.down.get(e.to)!.push(e.from); }
    const order = topoOrder(this.assets.map((a) => a.id), this.org.edges);
    if (!order) throw new Error('org edges contain a cycle');
    this.topo = order;
    for (const a of this.assets) this.traffic[a.id] = 0;
    this.episodeLength = opts.episodeLength ?? 40;
    this.actionBudget = opts.actionBudget ?? 12;
    this.streams = { background: new Rng(opts.seed, 'background'), stress: new Rng(opts.seed, 'stress'), traffic: new Rng(opts.seed, 'traffic') };
    if (opts.opposition) {
      const cfg = validateOppositionConfig(opts.opposition);
      if (!isLegacyConfig(cfg)) {
        this.opp = new Opposition(cfg, opts.seed, this.org, this.episodeLength);
        for (const a of this.org.assets) this.assetZone.set(a.id, `zone:${a.deptId}`);
        this.recordHist();
      }
    }
  }

  /** The active (non-legacy) opposition config, or null on the legacy First Contact path. */
  get oppositionConfig(): OppositionConfig | null {
    return this.opp ? this.opp.cfg : null;
  }
  oppositionSummary(): OppositionSummary | null {
    return this.opp ? this.opp.summary() : null;
  }
  playerDeck() { return this.opp?.playerDeck() ?? null; }

  get incidentStartTick(): number | null {
    return this.incident.startTick;
  }
  get complete(): boolean {
    return this.tick >= this.episodeLength;
  }
  rngStreams(): RngStreamInfo[] {
    return [this.streams.background.info, this.streams.stress.info, this.streams.traffic.info, ...(this.opp ? this.opp.streams() : [])];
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
    if (this.opp) this.opp.begin(s);
    this.incident = { begun: true, startTick: s };
    const b = this.org.binding;
    this.cards = this.opp ? [] : [
      { id: 'integrity_loss', kind: 'stress', targetId: b.primary.targetId, carrierId: b.primary.carrierId, counter: b.primary.counter, startTick: s, applied: 0, lastApplied: -1 },
      { id: 'benign_load_spike', kind: 'benign', targetId: b.benign.targetId, counter: 'availability', startTick: s + 3, applied: 0, lastApplied: -1 },
      { id: 'identity_anomaly', kind: 'stress', targetId: b.secondary.targetId, carrierId: b.secondary.carrierId, counter: b.secondary.counter, startTick: s + 8, applied: 0, lastApplied: -1 },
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

  oppositionModelTurns() {
    return this.frozen || this.complete ? [] : this.opp?.modelTurns(this.tick + 1) ?? [];
  }

  advance(modelPlays?: ReadonlyMap<string, import('./opposition/types').ModelPlay>, playerPlays?: readonly PlayerPlay[]): AdvanceResult {
    if (this.frozen || this.complete) return { advanced: false, tick: this.tick, decisionNeeded: false, reason: this.frozen ? 'frozen' : 'complete' };
    this.tick++;
    this.revision++;
    this.tickNewEvidence = this.carryNewEvidence;
    this.carryNewEvidence = 0;
    this.tickNewOutcomes = 0;
    for (const a of this.assets) this.prev.set(a.id, { integrity: a.integrity, availability: a.availability });
    this.log('tick', {});

    this.background();
    this.maintenance();
    this.completeRestores();
    const playerOutcomes = this.applyCards(modelPlays, playerPlays);
    this.processJobs();
    this.updateTraffic();
    this.updateIssues();
    this.collectChanges();
    this.verify();
    this.acc.compromised += this.assets.filter((a) => a.kind !== 'session' && (a.integrity < HEALTHY || a.availability < HEALTHY)).length;
    if (this.opp) this.recordHist();

    const sig = [...this.issues.values()].map((i) => `${i.key}:${i.state}`).sort().join('|');
    const issuesChanged = sig !== this.lastIssueSig;
    this.lastIssueSig = sig;
    let reason = 'decision_needed';
    if (!(this.tickNewEvidence > 0 || this.tickNewOutcomes > 0 || issuesChanged)) reason = 'nothing_new';
    else if (this.budgetRemaining() <= 0) reason = 'budget_exhausted';
    const decisionNeeded = reason === 'decision_needed';
    if (!decisionNeeded) this.log('no_decision_requested', { reason });
    return { advanced: true, tick: this.tick, decisionNeeded, reason, ...(playerOutcomes?.length ? { playerOutcomes } : {}) };
  }

  // ---------------------------------------------------------------- dynamics
  private asset(id: string): AssetState {
    const a = this.byId.get(id);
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
    for (const a of this.assets) {
      if (a.restoreAt !== this.tick) continue;
      a.restoreAt = null;
      const backup = this.asset(this.backupOf.get(a.id) ?? this.org.binding.backupDefaultId);
      const backupOk = backup.integrity >= HEALTHY && backup.availability >= HEALTHY && !backup.quarantined;
      if (backupOk) {
        a.integrity = 97;
        a.availability = 97;
        this.log('restore_completed', { targetId: a.id });
      } else this.log('restore_failed', { targetId: a.id, reason: 'backup_unavailable' });
    }
  }

  // ---------------------------------------------------------------- opposition (Phase 03)
  private recordHist(): void {
    for (const a of this.assets) {
      let h = this.hist.get(a.id);
      if (!h) { h = []; this.hist.set(a.id, h); }
      h[this.tick % OBSERVATION_HISTORY_TICKS] = { i: a.integrity, a: a.availability };
    }
  }
  private lagOf(id: string): number {
    if (this.lagZones.size === 0) return 0;
    return this.lagZones.get(this.assetZone.get(id) ?? '') ?? 0;
  }
  private observedAt(id: string, c: Counter, t: number): number {
    const e = this.hist.get(id)?.[Math.max(0, t) % OBSERVATION_HISTORY_TICKS];
    return e ? (c === 'integrity' ? e.i : e.a) : this.asset(id)[c];
  }
  /** Counter as the defender observes it (lagged inside a zone under an active delayed-observation card). */
  private shown(a: AssetState, c: Counter): number {
    const lag = this.lagOf(a.id);
    return lag ? this.observedAt(a.id, c, this.tick - lag) : a[c];
  }
  private pickDependent(targetId: string, uid: number): string | null {
    let pool = (this.down.get(targetId) ?? []).filter((id) => this.asset(id).kind !== 'session').sort();
    if (pool.length === 0) {
      const zone = this.assetZone.get(targetId);
      pool = this.org.assets.filter((a) => `zone:${a.deptId}` === zone && a.id !== targetId && a.kind !== 'session' && a.kind !== 'backup').map((a) => a.id);
    }
    return pool.length ? pool[uid % pool.length]! : null;
  }
  private applyOppCards(modelPlays?: ReadonlyMap<string, import('./opposition/types').ModelPlay>, playerPlays?: readonly PlayerPlay[]): PlayerOutcome[] {
    const opp = this.opp!;
    const playerOutcomes = opp.turn(this.tick, (type, data) => { this.log(type, data); }, modelPlays, playerPlays);
    this.lagZones = opp.lagByZone(this.tick);
    this.resist = new Set();
    this.oppTraffic = {};
    const bump = (a: AssetState, dI: number, dA: number): number => {
      const bi = a.integrity;
      const ba = a.availability;
      a.integrity = clamp(bi + dI);
      a.availability = clamp(ba + dA);
      return bi - a.integrity + (ba - a.availability);
    };
    for (const inst of opp.active(this.tick)) {
      const def = CARD_BY_ID.get(inst.cardId)!;
      const hitId = def.hit === 'aux' ? inst.auxId! : inst.targetId;
      const gateId = def.hit === 'aux' ? inst.targetId : inst.auxId;
      const sessionId = def.hit === 'aux' ? inst.targetId : inst.auxId;
      const hit = this.asset(hitId);
      const gate = gateId ? this.asset(gateId) : null;
      const sec = inst.mem.secondaryId ? this.asset(inst.mem.secondaryId) : null;
      const o = def.step({
        age: opp.age(inst, this.tick), tick: this.tick, noise: cardNoise(this.seed, inst.uid, this.tick),
        hit: { integrity: hit.integrity, availability: hit.availability, quarantined: hit.quarantined, restricted: hit.restricted },
        gate: gate ? { suspended: gate.suspended } : null, secondary: sec ? { quarantined: sec.quarantined } : null, mem: inst.mem,
      });
      if (o.blocked) inst.neutralized = true;
      let dmg = bump(hit, o.dI, o.dA);
      if (o.dSecI && sec) dmg += bump(sec, o.dSecI, 0);
      if (o.setI !== undefined) hit.integrity = clamp(o.setI);
      if (o.setA !== undefined) hit.availability = clamp(o.setA);
      if (!def.benign) inst.damage += dmg;
      if (o.spawnSecondary) {
        const sid = this.pickDependent(inst.targetId, inst.uid);
        if (sid) inst.mem.secondaryId = sid;
      }
      if (o.evidence && sessionId && this.lagOf(hitId) === 0) this.addEvidence({ kind: 'session_activity', sessionId, assetId: hitId });
      if (o.traffic) this.oppTraffic[hitId] = (this.oppTraffic[hitId] ?? 0) + o.traffic;
      if (inst.cardId === 'control_resist') this.resist.add(hitId);
      if (dmg > 0) this.log('opposition_effect', { uid: inst.uid, targetId: hitId, amount: dmg });
    }
    opp.finalize(this.tick);
    return playerOutcomes;
  }

  private applyCards(modelPlays?: ReadonlyMap<string, import('./opposition/types').ModelPlay>, playerPlays?: readonly PlayerPlay[]): PlayerOutcome[] | undefined {
    if (!this.incident.begun) return;
    if (this.opp) return this.applyOppCards(modelPlays, playerPlays);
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
    const decoy = this.org.binding.decoySessionId;
    // ordinary finance session touches the file service around the start of the file-service incident (at most twice)
    const f = this.decoys.file;
    if ((f === 0 && t >= s + 1 && (u1 < 35 || t >= s + 3)) || (f === 1 && t >= s + 5 && t <= s + 9 && u1 < 25)) {
      this.decoys.file++;
      this.addEvidence({ kind: 'session_activity', sessionId: decoy, assetId: this.org.binding.primary.targetId });
    }
    // the same session touches the operations workstation during the benign load spike
    if (this.decoys.ops === 0 && t >= spike.startTick + 1 && (u2 < 50 || t >= spike.startTick + 3)) {
      this.decoys.ops++;
      this.addEvidence({ kind: 'session_activity', sessionId: decoy, assetId: this.org.binding.benign.targetId });
    }
  }

  /** Own status of one asset (no dependency propagation). */
  private depStatus(id: string, observed = false): DepStatus {
    const a = this.asset(id);
    if (a.kind === 'session') return a.suspended ? 'flag' : 'ok';
    const integrity = observed ? this.shown(a, 'integrity') : a.integrity;
    const availability = observed ? this.shown(a, 'availability') : a.availability;
    if (integrity < HEALTHY || availability < HEALTHY) return 'degraded';
    if (a.quarantined || (a.restricted && (observed || !this.resist.has(a.id)))) return 'flag';
    return 'ok';
  }

  /** Effective status = worst of own status and all transitive upstream deps (topological order, once per tick). */
  private computeEffective(statuses = this.eff, observed = false): void {
    statuses.clear();
    for (const id of this.topo) {
      const own = this.depStatus(id, observed);
      let status = own;
      let cause: string | null = own === 'ok' ? null : id;
      for (const u of this.up.get(id)!) {
        const e = statuses.get(u)!;
        if (RANK[e.status] > RANK[status]) { status = e.status; cause = e.cause; }
      }
      statuses.set(id, { status, cause });
    }
  }

  private onShift(staffId: string): boolean {
    const st = this.staffById.get(staffId);
    return !st || onShiftAt(st.shift, this.tick);
  }

  /** Planned maintenance: availability is reduced for the window and restored afterwards (benign lookalike of an outage). */
  private maintenance(): void {
    for (const w of this.org.maintenance) {
      const a = this.asset(w.assetId);
      if (this.tick === w.start) {
        a.availability = Math.min(a.availability, MAINTENANCE_AVAILABILITY);
        this.addEvidence({ kind: 'maintenance_notice', assetId: a.id, until: w.end });
      } else if (this.tick > w.start && this.tick < w.end) {
        a.availability = Math.min(a.availability, MAINTENANCE_AVAILABILITY);
      } else if (this.tick === w.end && a.availability === MAINTENANCE_AVAILABILITY) {
        a.availability = 97;
      }
    }
  }

  private upstreamClosure(id: string): string[] {
    let c = this.closureMemo.get(id);
    if (!c) {
      const seen = new Set<string>([id]);
      const stack = [id];
      while (stack.length) for (const u of this.up.get(stack.pop()!)!) if (!seen.has(u)) { seen.add(u); stack.push(u); }
      c = [...seen];
      this.closureMemo.set(id, c);
    }
    return c;
  }

  /** Requests per asset this tick: completed jobs touch their deps (and everything upstream) plus noise from the 'traffic' stream. */
  private updateTraffic(): void {
    const t: Record<string, number> = {};
    for (const a of this.assets) t[a.id] = 0;
    for (const j of this.tickCompleted) {
      const hit = new Set<string>();
      for (const d of j.deps) for (const x of this.upstreamClosure(d)) hit.add(x);
      for (const x of hit) t[x]! += 2 + j.weight;
    }
    for (const a of this.assets) t[a.id]! += this.streams.traffic.int(0, 3); // always drawn, fixed order
    for (const id of Object.keys(this.oppTraffic)) t[id]! += this.oppTraffic[id]!;
    this.traffic = t;
  }

  private processJobs(): void {
    this.computeEffective();
    this.tickCompleted = [];
    for (const def of this.org.jobs) {
      if (this.tick >= def.offset && (this.tick - def.offset) % def.period === 0 && this.onShift(def.ownerId)) {
        this.instances.push({ id: `${def.id}#${this.tick}`, jobId: def.id, due: this.tick, status: 'pending', blocked: false });
      }
    }
    for (const inst of this.instances) {
      if (inst.status !== 'pending') continue;
      const def = this.jobsById.get(inst.jobId)!;
      const bad = def.deps.map((d) => ({ d, s: this.eff.get(d)!.status })).filter((x) => x.s !== 'ok');
      if (bad.length === 0) {
        inst.status = 'completed';
        this.counts.completed++;
        this.tickCompleted.push(def);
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
        const lag = this.lagOf(a.id);
        const val = lag ? this.observedAt(a.id, counter, this.tick - lag) : a[counter];
        const was = lag ? this.observedAt(a.id, counter, this.tick - lag - 1) : prev[counter];
        const open = this.issues.get(key);
        const trend = val < was - 2 ? 'falling' : val > was + 2 ? 'recovering' : 'steady';
        if (!open) {
          if (val < ALERT_BELOW) {
            this.issues.set(key, { key, targetId: a.id, counter, sinceTick: this.tick, state: 'new', trend });
            // The legacy availability evidence label is also a card ID. Keep sandbox evidence independent of that ID.
            const availabilityKind = this.opp?.cfg.sandbox ? 'availability_decline' : 'availability_drop';
            this.addEvidence({ kind: counter === 'integrity' ? 'integrity_drop' : availabilityKind, assetId: a.id, value: val });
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
      const lag = this.lagOf(a.id);
      for (const c of ['integrity', 'availability'] as const) {
        const cur = lag ? this.observedAt(a.id, c, this.tick - lag) : a[c];
        const was = lag ? this.observedAt(a.id, c, this.tick - lag - 1) : prev[c];
        if (Math.abs(cur - was) >= 5) this.changes.push({ tick: this.tick, assetId: a.id, what: c, from: was, to: cur });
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
          const lag = this.lagOf(now.id);
          return (['integrity', 'availability'] as const).some((c) => {
            const current = this.shown(now, c);
            const previous = lag ? this.observedAt(now.id, c, this.tick - lag - 1) : prev[c];
            return (current < s[c] - 3 || current < previous - 2) && current < ALERT_BELOW;
          });
        });
        return bad ? { passed: false, detail: 'still_falling' } : { passed: true, detail: 'stable' };
      }
      case 'restore':
        return this.shown(t, 'integrity') >= 90 && this.shown(t, 'availability') >= 90 ? { passed: true, detail: 'recovered' } : { passed: false, detail: 'not_recovered' };
      case 'release': {
        const ok = !t.restricted && !t.quarantined && !t.suspended && this.depStatus(t.id, true) === 'ok';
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
    const target = this.byId.get(d.targetId);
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
    const t = this.byId.get(d.targetId);
    if (t && t.kind !== 'session') ids.add(t.id);
    for (const eid of d.evidenceIds) {
      const e = this.evidence.find((x) => x.id === eid);
      if (e?.assetId && this.asset(e.assetId).kind !== 'session') ids.add(e.assetId);
    }
    if (ids.size === 0) for (const i of this.issues.values()) ids.add(i.targetId);
    return [...ids].map((id) => ({
      id, integrity: this.shown(this.asset(id), 'integrity'), availability: this.shown(this.asset(id), 'availability'),
    }));
  }

  /** Ground truth (spectator-only): targets/carriers of stress that has actually begun. */
  private threatened(): Set<string> {
    const s = new Set<string>();
    for (const c of this.cards) if (c.kind === 'stress' && c.startTick < this.tick) { s.add(c.targetId); s.add(c.carrierId!); }
    if (this.opp) {
      for (const i of this.opp.insts) {
        if (!CARD_BY_ID.get(i.cardId)!.damaging || i.startTick >= this.tick) continue;
        s.add(i.targetId);
        if (i.auxId) s.add(i.auxId);
        if (i.mem.secondaryId) s.add(i.mem.secondaryId);
      }
    }
    return s;
  }

  // ---------------------------------------------------------------- views
  inspectedSessions(): string[] {
    return [...new Set(this.evidence.flatMap((event) => event.kind === 'inspect_report' ? event.sessions ?? [] : []))];
  }

  observedOutcomes(): Outcome[] { return [...this.outcomes]; }

  projection(): DefenderProjection {
    const view = (a: AssetState): AssetView => ({
      id: a.id, kind: a.kind, label: a.label, ...(a.owner ? { owner: a.owner } : {}),
      integrity: this.shown(a, 'integrity'), availability: this.shown(a, 'availability'), restricted: a.restricted, quarantined: a.quarantined, suspended: a.suspended,
    });
    const non = this.assets.filter((a) => a.kind !== 'session');
    const sess = this.assets.filter((a) => a.kind === 'session');
    const legalTargets: Record<ActionType, string[]> = {
      wait: ['none'],
      inspect: this.assets.map((a) => a.id),
      restrict: non.map((a) => a.id),
      quarantine: non.filter((a) => !a.quarantined).map((a) => a.id),
      suspend: sess.filter((a) => !a.suspended).map((a) => a.id),
      restore: non.filter((a) => (this.shown(a, 'integrity') < ALERT_BELOW || this.shown(a, 'availability') < ALERT_BELOW) && a.restoreAt === null).map((a) => a.id),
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
      traffic: { ...this.traffic },
    };
  }

  /** Dependency graph with observed or actual status and outage cause per asset. */
  graph(view: 'defender' | 'observer' = 'observer'): GraphNode[] {
    const observed = view === 'defender' && this.opp !== null;
    const statuses = observed ? new Map<string, { status: DepStatus; cause: string | null }>() : this.eff;
    this.computeEffective(statuses, observed);
    return this.assets.map((a) => {
      const e = statuses.get(a.id)!;
      return { id: a.id, upstream: [...this.up.get(a.id)!], downstream: [...this.down.get(a.id)!], status: e.status, cause: e.cause };
    });
  }

  /** TEST-ONLY hook: force a counter value (used by dependency/restore tests; never called by runs). */
  __testSetCounter(id: string, counter: Counter, value: number): void {
    this.asset(id)[counter] = clamp(value);
  }

  /** Observer / spectator view: full ground truth. Never feed this to a defender. */
  spectatorView() {
    return {
      runId: this.runId, seed: this.seed, tick: this.tick, revision: this.revision, frozen: this.frozen,
      hidden: {
        codename: HIDDEN_CODENAME, scenarioId: this.opp?.cfg.scenario ?? SCENARIO_ID, incident: this.incident,
        cards: this.cards.map((c) => ({ ...c })),
        carrierTruth: this.cards.filter((c) => c.kind === 'stress').map((c) => ({ carrier: c.carrierId, target: c.targetId })),
        ...(this.opp ? { opposition: this.opp.summary() } : {}),
      },
      org: {
        id: this.org.id, name: this.org.name, kind: this.org.kind, template: this.org.template, source: this.org.source, orgHash: this.orgHash,
        counts: { assets: this.org.assets.length, staff: this.org.staff.length, jobs: this.org.jobs.length, edges: this.org.edges.length, departments: this.org.departments.length },
        maintenance: this.org.maintenance.map((m) => ({ ...m })),
        binding: JSON.parse(JSON.stringify(this.org.binding)) as OrgSpec['binding'],
      },
      traffic: { ...this.traffic },
      assets: this.assets.map((a) => ({ ...a })), staff: this.org.staff.map(({ id, name, role }) => ({ id, name, role })), jobs: this.instances.map((i) => ({ ...i })),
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
      traffic: this.traffic, orgHash: this.orgHash,
      ...(this.opp ? { opposition: { controller: this.opp.state(), history: [...this.hist], lag: [...this.lagZones] } } : {}),
      rng: { background: this.streams.background.state(), stress: this.streams.stress.state(), traffic: this.streams.traffic.state() },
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
