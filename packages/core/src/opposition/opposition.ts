// Opposition controller: turns, budgets ledger, difficulty, target resolution and rewards. World-only and numeric.
import { Rng, type RngStreamInfo } from '../rng';
import type { OrgSpec } from '../org/types';
import { CARD_BY_ID, CARDS, DEFAULT_FAMILIES, type CardDef, type CardMem } from './cards';
import { adaptiveChoose, makeFixedTrace, makeScripted, parsePlay, randomChoose, type ActorImpl } from './actors';
import { MAX_PLAYER_PLAYS, PLAYER_ACTOR_ID, playerPlaySchema, type PlayerOutcome } from './player';
import { SCENARIOS, scriptFor } from './scenarios';
import { buildWorld, eligibleIn, isResolvable, type OppWorld } from './zones';
import type { Difficulty, HistoryEntry, LegalPlay, OpponentObservation, OppositionConfig, OppositionSummary } from './types';

export interface DifficultyPreset {
  /** Base ticks between turns (progressive ramps from 8 down to 3). */
  cadence: number;
  budgetScale: number;
  noiseRate: number;
  obsDelay: number;
  /** Multiplier applied to scripted offsets (slower on easy, faster on hard). */
  scriptScale: number;
}
export const DIFFICULTY_PRESETS: Record<Difficulty, DifficultyPreset> = {
  easy: { cadence: 8, budgetScale: 0.6, noiseRate: 0.02, obsDelay: 1, scriptScale: 1.6 },
  normal: { cadence: 5, budgetScale: 1, noiseRate: 0.05, obsDelay: 2, scriptScale: 1 },
  hard: { cadence: 3, budgetScale: 1.4, noiseRate: 0.1, obsDelay: 3, scriptScale: 0.6 },
  progressive: { cadence: 8, budgetScale: 1.2, noiseRate: 0.03, obsDelay: 1, scriptScale: 1 },
};

export const AMBIENT = 'ambient';

export interface CardInst {
  uid: number;
  actorId: string;
  cardId: string;
  zoneId: string;
  targetId: string;
  auxId: string | null;
  startTick: number;
  duration: number;
  cost: number;
  damage: number;
  neutralized: boolean;
  finalized: boolean;
  lag: number;
  mem: CardMem;
  playIdx: number;
}
interface PlayRec { tick: number; actorId: string; cardId: string; family: string; zoneId: string; targetId: string; cost: number; reward: number | null; uid: number }
interface Ledger { budget: number; spent: number; plays: number }
export type OppLog = (type: string, data: Record<string, unknown>) => void;

export class Opposition {
  readonly rng: Rng;
  private readonly actorRng = new Map<string, Rng>();
  private readonly impl = new Map<string, ActorImpl>();
  private readonly ledger = new Map<string, Ledger>();
  private readonly nextTurn = new Map<string, number>();
  private readonly legalCache = new Map<string, LegalPlay[]>();
  private readonly world: OppWorld;
  private readonly preset: DifficultyPreset;
  private readonly team: { budget: number; spent: number } | null;
  private start: number | null = null;
  readonly insts: CardInst[] = [];
  private plays: PlayRec[] = [];
  private refused = 0;

  constructor(readonly cfg: OppositionConfig, private readonly seed: number, org: OrgSpec, private readonly episodeLength: number) {
    this.world = buildWorld(org);
    this.preset = DIFFICULTY_PRESETS[cfg.difficulty];
    this.rng = new Rng(seed, 'opposition');
    for (const a of cfg.actors) {
      this.actorRng.set(a.id, new Rng(seed, `opp:${a.id}`));
      this.ledger.set(a.id, { budget: a.policy === 'player' ? 0 : Math.round(a.budget * this.preset.budgetScale), spent: 0, plays: 0 });
    }
    this.team = cfg.mode === 'coordinated' ? { budget: Math.round((cfg.teamBudget ?? 0) * this.preset.budgetScale), spent: 0 } : null;
    const turns = new Set<string>();
    const zones = new Set<string>();
    for (const play of cfg.trace?.plays ?? []) {
      const actor = cfg.actors.find((a) => a.id === play.actorId);
      if (!actor || actor.policy !== 'fixed-trace') throw new Error(`trace tick ${play.tick}: unknown fixed-trace actor ${play.actorId}`);
      if (play.tick < 1 || play.tick > episodeLength) throw new Error(`trace tick ${play.tick}: outside episode`);
      const turn = `${play.tick}:${actor.id}`;
      const zone = `${play.tick}:${play.zoneId}`;
      if (turns.has(turn)) throw new Error(`trace tick ${play.tick}: duplicate turn for ${actor.id}`);
      if (this.team && zones.has(zone)) throw new Error(`trace tick ${play.tick}: duplicate coordinated zone ${play.zoneId}`);
      if (!this.legalFor(actor.id).some((p) => p.cardId === play.cardId && p.zoneId === play.zoneId)) {
        throw new Error(`trace tick ${play.tick}: illegal card or zone for ${actor.id}`);
      }
      turns.add(turn);
      zones.add(zone);
    }
  }

  streams(): RngStreamInfo[] {
    return [this.rng.info, ...this.cfg.actors.map((a) => this.actorRng.get(a.id)!.info)];
  }

  begin(startTick: number): void {
    this.validateTraceSchedule(startTick);
    this.start = startTick;
    const t0 = startTick + 1;
    for (const a of this.cfg.actors) {
      this.nextTurn.set(a.id, t0);
      this.impl.set(
        a.id,
        a.policy === 'scripted' ? makeScripted(scriptFor(this.cfg.scenario, a.id), t0, this.preset.scriptScale)
          : a.policy === 'fixed-trace' ? makeFixedTrace(a.id, this.cfg.trace)
            : { scheduled: false, choose: a.policy === 'adaptive' ? adaptiveChoose : randomChoose, state: () => null },
      );
    }
  }

  private validateTraceSchedule(startTick: number): void {
    if (!this.cfg.trace) return;
    const used = new Map<string, number>();
    const plays = [...this.cfg.trace.plays].sort((a, b) => a.tick - b.tick);
    for (const play of plays) {
      if (play.tick <= startTick) throw new Error(`trace tick ${play.tick}: occurs before the first opposition turn`);
      const pool = this.team ?? this.ledger.get(play.actorId)!;
      const poolId = this.team ? 'team' : play.actorId;
      const spent = (used.get(poolId) ?? 0) + CARD_BY_ID.get(play.cardId)!.cost;
      if (spent > this.cap(pool.budget, play.tick, startTick)) throw new Error(`trace tick ${play.tick}: ${poolId} budget exceeded`);
      used.set(poolId, spent);
    }
  }

  // ---------------------------------------------------------------- difficulty helpers
  private ramp(tick: number, start = this.start): number {
    if (this.cfg.difficulty !== 'progressive' || start === null) return 1;
    const span = Math.max(1, 0.6 * (this.episodeLength - start));
    return Math.max(0, Math.min(1, (tick - start) / span));
  }
  private cadence(tick: number): number {
    if (this.cfg.difficulty !== 'progressive' || this.start === null) return this.preset.cadence;
    return Math.max(3, 8 - Math.floor((tick - this.start) / 6));
  }
  private noiseRate(tick: number): number {
    return this.cfg.difficulty === 'progressive' ? 0.03 + 0.07 * this.ramp(tick) : this.preset.noiseRate;
  }
  private lagAt(tick: number): number {
    return this.cfg.difficulty === 'progressive' ? 1 + Math.round(2 * this.ramp(tick)) : this.preset.obsDelay;
  }
  private cap(total: number, tick: number, start = this.start): number {
    return this.cfg.difficulty === 'progressive' ? Math.floor(total * (0.35 + 0.65 * this.ramp(tick, start))) : total;
  }
  private remaining(actorId: string, tick: number): number {
    const pool = this.team ?? this.ledger.get(actorId)!;
    return Math.max(0, this.cap(pool.budget, tick) - pool.spent);
  }

  // ---------------------------------------------------------------- legality / observation
  private legalFor(actorId: string): LegalPlay[] {
    let list = this.legalCache.get(actorId);
    if (!list) {
      const actor = this.cfg.actors.find((a) => a.id === actorId)!;
      const fam = new Set<string>(actor.families ?? DEFAULT_FAMILIES);
      list = [];
      for (const def of CARDS) {
        if (actor.policy === 'player' ? def.benign : !fam.has(def.family)) continue;
        for (const z of this.world.zoneIds) if (isResolvable(def, this.world, z)) list.push({ cardId: def.id, zoneId: z, cost: def.cost });
      }
      this.legalCache.set(actorId, list);
    }
    return list;
  }

  playerDeck() {
    if (!this.cfg.sandbox) return null;
    const legal = this.legalFor(PLAYER_ACTOR_ID);
    const eligible: Record<string, Record<string, string[]>> = Object.create(null);
    const cards = CARDS.filter((card) => !card.benign).map(({ id, label, family, duration, damaging, needsCarrier }) => ({ id, label, family, duration, damaging, needsCarrier }));
    for (const card of cards) eligible[card.id] = Object.create(null);
    for (const { cardId, zoneId } of legal) eligible[cardId]![zoneId] = eligibleIn(CARD_BY_ID.get(cardId)!, this.world, zoneId).map((asset) => asset.id);
    return { cards, zones: this.world.zoneIds.map((id) => ({ id })), eligible };
  }

  private observe(actorId: string, tick: number): OpponentObservation {
    const history: HistoryEntry[] = [];
    for (const p of this.plays) {
      if (p.reward === null || p.actorId !== actorId) continue;
      history.push({ tick: p.tick, cardId: p.cardId, zoneId: p.zoneId, cost: p.cost, reward: p.reward, neutralized: this.insts[p.uid]!.neutralized });
    }
    return { tick, episodeLength: this.episodeLength, budgetRemaining: this.remaining(actorId, tick), zoneIds: [...this.world.zoneIds], legalPlays: this.legalFor(actorId).map((p) => ({ ...p })), history };
  }

  /** Public observation an actor would get now (used by tests and the observer UI). */
  observationFor(actorId: string, tick: number): OpponentObservation {
    return this.observe(actorId, tick);
  }

  // ---------------------------------------------------------------- turns
  private resolve(def: CardDef, zoneId: string, explicitTarget?: string): { targetId: string; auxId: string | null } {
    const elig = eligibleIn(def, this.world, zoneId);
    const ti = this.rng.int(0, Math.max(0, elig.length - 1)); // always two draws per resolution
    const ai = this.rng.int(0, 1_000_000);
    const targetId = explicitTarget ?? elig[ti]!.id;
    let auxId: string | null = null;
    if (def.id === 'session_risk') {
      const inZone = (this.world.byZone.get(zoneId) ?? []).filter((a) => a.kind !== 'session');
      const pool = inZone.length ? inZone : this.world.nonSession;
      auxId = pool[ai % pool.length]!.id;
    } else if (def.needsCarrier) {
      const inZone = this.world.sessions.filter((s) => this.world.assetZone.get(s.id) === zoneId);
      const pool = inZone.length ? inZone : this.world.sessions;
      auxId = pool[ai % pool.length]!.id;
    }
    return { targetId, auxId };
  }

  private spawn(actorId: string, def: CardDef, zoneId: string, tick: number, log: OppLog, resolved = this.resolve(def, zoneId)): CardInst {
    const { targetId, auxId } = resolved;
    const uid = this.insts.length;
    const playIdx = this.plays.length;
    const inst: CardInst = {
      uid, actorId, cardId: def.id, zoneId, targetId, auxId, startTick: tick, duration: def.duration, cost: def.cost, damage: 0,
      neutralized: false, finalized: actorId === AMBIENT, lag: def.id === 'sensor_lag' ? this.lagAt(tick) : 0, mem: {}, playIdx,
    };
    this.insts.push(inst);
    this.plays.push({ tick, actorId, cardId: def.id, family: def.family, zoneId, targetId, cost: def.cost, reward: null, uid });
    log('opposition_play', { actorId, cardId: def.id, zoneId, targetId, cost: def.cost });
    return inst;
  }

  private playerTurn(raw: unknown, index: number, tick: number, log: OppLog): PlayerOutcome {
    const refuse = (reason: Exclude<PlayerOutcome, 'played'>, cardId?: string) => {
      this.refuse(log, PLAYER_ACTOR_ID, reason, cardId);
      return reason;
    };
    const play = playerPlaySchema.safeParse(raw);
    if (index >= MAX_PLAYER_PLAYS) return refuse('player_cap', play.data?.cardId);
    if (!play.success) return refuse('illegal_play');
    const { cardId, zoneId, targetId } = play.data;
    if (!parsePlay({ cardId, zoneId }, this.legalFor(PLAYER_ACTOR_ID)).ok) return refuse('illegal_play', cardId);
    const def = CARD_BY_ID.get(cardId)!;
    if (targetId !== undefined && !eligibleIn(def, this.world, zoneId).some((asset) => asset.id === targetId)) return refuse('bad_target', cardId);
    const resolved = this.resolve(def, zoneId, targetId);
    if (this.active(tick).some((instance) => instance.actorId === PLAYER_ACTOR_ID && instance.cardId === cardId && instance.targetId === resolved.targetId)) {
      return refuse('player_duplicate_active', cardId);
    }
    const ledger = this.ledger.get(PLAYER_ACTOR_ID)!;
    ledger.spent += def.cost;
    ledger.plays++;
    this.spawn(PLAYER_ACTOR_ID, def, zoneId, tick, log, resolved);
    return 'played';
  }

  private refuse(log: OppLog, actorId: string, reason: string, cardId?: unknown): void {
    this.refused++;
    log('opposition_refused', { actorId, reason, ...(typeof cardId === 'string' && /^[a-z_]{1,32}$/.test(cardId) ? { cardId } : {}) });
  }

  private zoneSlot(cardId: string, slot: number): string | null {
    const def = CARD_BY_ID.get(cardId);
    if (!def) return null;
    const zones = this.world.zoneIds;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[(slot + i) % zones.length]!;
      if (isResolvable(def, this.world, z)) return z;
    }
    return null;
  }

  private ambient(tick: number, log: OppLog): void {
    const u = this.rng.int(0, 99);
    const zi = this.rng.int(0, 1_000_000);
    if (u < Math.round(this.noiseRate(tick) * 100)) {
      const zone = this.zoneSlot('noise_burst', zi);
      if (zone) this.spawn(AMBIENT, CARD_BY_ID.get('noise_burst')!, zone, tick, log);
    }
    const t0 = this.start! + 1;
    for (const inj of SCENARIOS[this.cfg.scenario].injections) {
      if (t0 + Math.round(inj.at * this.preset.scriptScale) !== tick) continue;
      const zone = this.zoneSlot(inj.card, inj.zone);
      const def = CARD_BY_ID.get(inj.card);
      if (zone && def) this.spawn(AMBIENT, def, zone, tick, log);
    }
  }

  /** One controller step at `tick` (called after the incident has begun, before card effects). */
  modelTurns(tick: number): { actorId: string; observation: OpponentObservation }[] {
    if (this.start === null) return [];
    return this.cfg.actors.filter((actor) => actor.policy === 'model' && tick >= (this.nextTurn.get(actor.id) ?? 0))
      .map((actor) => ({ actorId: actor.id, observation: this.observe(actor.id, tick) }));
  }

  turn(tick: number, log: OppLog, modelPlays?: ReadonlyMap<string, import('./types').ModelPlay>, playerPlays: readonly unknown[] = []): PlayerOutcome[] {
    if (this.start === null) return [];
    this.ambient(tick, log);
    const usedZones = new Set<string>();
    let playerOutcomes: PlayerOutcome[] = [];
    for (const actor of this.cfg.actors) {
      if (actor.policy === 'player') {
        playerOutcomes = playerPlays.map((play, index) => this.playerTurn(play, index, tick, log));
        continue;
      }
      const impl = this.impl.get(actor.id)!;
      if (!impl.scheduled) {
        if (tick < (this.nextTurn.get(actor.id) ?? 0)) continue;
        this.nextTurn.set(actor.id, tick + this.cadence(tick));
      }
      const obs = this.observe(actor.id, tick);
      let raw: unknown = null;
      try {
        if (actor.policy === 'model') {
          const result = modelPlays?.get(actor.id);
          if (result?.status === 'pass') continue;
          if (result?.status !== 'choice') {
            this.refuse(log, actor.id, result?.status === 'invalid' ? 'invalid_model_play' : 'missed_model_play');
            continue;
          }
          raw = result.play;
        } else {
          raw = impl.choose(obs, this.actorRng.get(actor.id)!);
        }
      } catch {
        this.refuse(log, actor.id, 'actor_error');
        continue;
      }
      if (raw === null || raw === undefined) continue;
      const parsed = parsePlay(raw, obs.legalPlays);
      if (!parsed.ok) { this.refuse(log, actor.id, parsed.reason, (raw as { cardId?: unknown })?.cardId); continue; }
      const def = CARD_BY_ID.get(parsed.play.cardId)!;
      if (def.cost > obs.budgetRemaining) { this.refuse(log, actor.id, 'unaffordable', def.id); continue; }
      if (this.team && usedZones.has(parsed.play.zoneId)) { this.refuse(log, actor.id, 'duplicate_zone', def.id); continue; }
      usedZones.add(parsed.play.zoneId);
      const l = this.ledger.get(actor.id)!;
      l.spent += def.cost;
      l.plays++;
      if (this.team) this.team.spent += def.cost;
      this.spawn(actor.id, def, parsed.play.zoneId, tick, log);
    }
    return playerOutcomes;
  }

  // ---------------------------------------------------------------- effects support
  age(i: CardInst, tick: number): number {
    return tick - i.startTick + 1;
  }
  active(tick: number): CardInst[] {
    return this.insts.filter((i) => tick >= i.startTick && tick <= i.startTick + i.duration - 1);
  }
  /** Reward = damage actually applied by the card within its window minus its cost, known once the window closes. */
  finalize(tick: number): void {
    for (const i of this.insts) {
      if (i.finalized || (tick < this.episodeLength && tick < i.startTick + i.duration - 1)) continue;
      i.finalized = true;
      this.plays[i.playIdx]!.reward = i.damage - i.cost;
    }
  }
  /** Zone-wide observation lag from active sensor_lag cards (max lag per zone). */
  lagByZone(tick: number): Map<string, number> {
    const m = new Map<string, number>();
    for (const i of this.active(tick)) if (i.cardId === 'sensor_lag') m.set(i.zoneId, Math.max(m.get(i.zoneId) ?? 0, i.lag));
    return m;
  }

  summary(): OppositionSummary {
    const harmBy = new Map<string, { harm: number; neut: number }>();
    for (const i of this.insts) {
      const h = harmBy.get(i.actorId) ?? { harm: 0, neut: 0 };
      h.harm += i.damage;
      if (i.neutralized) h.neut++;
      harmBy.set(i.actorId, h);
    }
    const teamCap = this.team ? this.team.budget : 0;
    return {
      scenario: this.cfg.scenario, difficulty: this.cfg.difficulty, mode: this.cfg.mode, label: SCENARIOS[this.cfg.scenario].label,
      actors: this.cfg.actors.map((a) => {
        const l = this.ledger.get(a.id)!;
        const h = harmBy.get(a.id) ?? { harm: 0, neut: 0 };
        return { id: a.id, policy: a.policy, budget: this.team && a.policy !== 'player' ? teamCap : l.budget, spent: l.spent, plays: l.plays, harmDealt: h.harm, neutralized: h.neut };
      }),
      ...(this.team ? { team: { ...this.team } } : {}),
      plays: this.plays.map((p) => ({ tick: p.tick, actorId: p.actorId, cardId: p.cardId, family: p.family, zoneId: p.zoneId, targetId: p.targetId, cost: p.cost, reward: p.reward, neutralized: this.insts[p.uid]!.neutralized })),
      refused: this.refused,
      harmDealt: [...harmBy.values()].reduce((s, h) => s + h.harm, 0),
    };
  }

  /** Full controller state for the canonical state hash. */
  state(): unknown {
    return {
      config: this.cfg, start: this.start, refused: this.refused, ledger: [...this.ledger], team: this.team, insts: this.insts, plays: this.plays,
      nextTurn: [...this.nextTurn], rng: { opposition: this.rng.state(), actors: [...this.actorRng].map(([id, r]) => [id, r.state()]) },
      impl: [...this.impl].map(([id, i]) => [id, i.state()]),
    };
  }
}
