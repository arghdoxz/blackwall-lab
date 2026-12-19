import type { TimelineEvent } from '../api';
import { defenderSceneEvents } from './projection';

/**
 * Guardian reactions are a pure function of the scoped (defender-visible) event delta at a tick, so replay and
 * scrubbing reproduce them exactly. Observer-only events never produce a reaction, in either view.
 */
export type Emote = '!' | '?' | '✓' | '✗' | '↻' | '…' | '♥' | 'zz' | '';
export type ReactionKind =
  | 'startle' | 'flinch' | 'wince' | 'investigate' | 'think' | 'impatient' | 'execute' | 'reject' | 'verified' | 'verifyFailed'
  | 'adapt' | 'restore' | 'concern' | 'fuzz' | 'frozen' | 'idle' | 'glance' | 'wave';

export interface Reaction {
  kind: ReactionKind;
  priority: number;
  /** Seconds of presentation. */
  duration: number;
  emote: Emote;
  text: string;
  target: string | null;
  /** Recorded event that caused it, or null for state-derived and UI-feedback reactions. */
  seq: number | null;
  /** Decorative reactions are idle life or UI feedback and never narrate a security action. */
  decorative?: boolean;
}

interface Spec { priority: number; duration: number; cooldown: number; emote: Emote }
export const REACTION_SPECS: Record<ReactionKind, Spec> = {
  startle: { priority: 60, duration: 1.6, cooldown: 1.2, emote: '!' },
  flinch: { priority: 55, duration: 1.3, cooldown: 2.4, emote: '!' },
  wince: { priority: 40, duration: 1.2, cooldown: 3, emote: '' },
  investigate: { priority: 45, duration: 1.8, cooldown: 1.2, emote: '?' },
  think: { priority: 20, duration: 2, cooldown: 0, emote: '…' },
  impatient: { priority: 22, duration: 2, cooldown: 0, emote: '…' },
  execute: { priority: 70, duration: 2.2, cooldown: 0.6, emote: '' },
  reject: { priority: 65, duration: 1.8, cooldown: 1, emote: '✗' },
  verified: { priority: 75, duration: 2.2, cooldown: 0.6, emote: '✓' },
  verifyFailed: { priority: 80, duration: 2.4, cooldown: 0.6, emote: '✗' },
  adapt: { priority: 85, duration: 2.4, cooldown: 0.6, emote: '↻' },
  restore: { priority: 90, duration: 2.6, cooldown: 0.6, emote: '♥' },
  concern: { priority: 30, duration: 3, cooldown: 0, emote: '' },
  fuzz: { priority: 35, duration: 3, cooldown: 0, emote: '' },
  frozen: { priority: 100, duration: 4, cooldown: 0, emote: '' },
  idle: { priority: 5, duration: 3.2, cooldown: 0, emote: 'zz' },
  glance: { priority: 8, duration: 1.1, cooldown: 0.3, emote: '' },
  wave: { priority: 9, duration: 1.4, cooldown: 0.3, emote: '' },
};

export interface AssetLite { id: string; label: string; integrity: number; availability: number }
export interface ReactionContext {
  tick: number;
  /** Full run event list; observer-only events are filtered here regardless of view. */
  events: readonly TimelineEvent[];
  assets: ReadonlyMap<string, AssetLite>;
  /** Assets at tick - 1, when the previous snapshot is available. */
  before?: ReadonlyMap<string, AssetLite> | undefined;
  workDropped?: number | undefined;
  beforeWorkDropped?: number | undefined;
  adaptationNow?: boolean | undefined;
}

const actionOf = (event: TimelineEvent) => (event.data.decision as { action?: string } | undefined)?.action ?? event.data.action;
const targetOf = (event: TimelineEvent) => {
  const decision = event.data.decision as { targetId?: unknown } | undefined;
  return decision?.targetId ?? event.data.targetId ?? event.data.assetId;
};
const disruptive = (action: unknown) => ['restrict', 'quarantine', 'suspend', 'restore', 'release'].includes(String(action));
/**
 * "Adaptation selected": a recorded, accepted, non-passive decision made after an earlier check or restore failed and
 * before anything passed. Same rule the Results page and Intelligence panel use for their Adaptation label.
 */
export function isAdaptationDecision(events: readonly TimelineEvent[], decision: TimelineEvent): boolean {
  if (decision.type !== 'decision_accepted') return false;
  const action = actionOf(decision);
  if (action === 'wait' || action === 'inspect') return false;
  let failedBefore = false;
  for (const event of events) {
    if (event.seq >= decision.seq) break;
    if (event.type === 'verification_failed' || event.type === 'restore_failed') failedBefore = true;
    else if (event.type === 'verification_passed' || event.type === 'restore_completed') failedBefore = false;
  }
  return failedBefore;
}
export const isDefenderVisible =(event: TimelineEvent) => defenderSceneEvents.has(event.type);

/** Events the guardian could legitimately know about at this tick. */
export function scopedEventsAt(events: readonly TimelineEvent[], tick: number, assets: ReadonlyMap<string, unknown>) {
  const visible = (id: unknown): id is string => typeof id === 'string' && assets.has(id);
  const current = events.filter((event) => event.tick === tick && isDefenderVisible(event));
  return { current, visible, targetOf: (event: TimelineEvent) => { const id = targetOf(event); return visible(id) ? id : null; } };
}

function make(kind: ReactionKind, text: string, target: string | null, seq: number | null, decorative = false): Reaction {
  const spec = REACTION_SPECS[kind];
  return { kind, priority: spec.priority, duration: spec.duration, emote: spec.emote, text, target, seq, ...(decorative ? { decorative } : {}) };
}

export function reactionsForTick(ctx: ReactionContext): Reaction[] {
  const { current, targetOf: target } = scopedEventsAt(ctx.events, ctx.tick, ctx.assets);
  const name = (id: string | null) => (id && ctx.assets.get(id)?.label) || 'the organization';
  const out: Reaction[] = [];
  const seen = (types: string[]) => current.filter((event) => types.includes(event.type));
  const watched = new Set<string>();
  for (const event of ctx.events) {
    if (event.tick > ctx.tick || !isDefenderVisible(event)) continue;
    if (['evidence', 'decision_requested', 'decision_accepted', 'decision_rejected'].includes(event.type)) {
      const id = target(event);
      if (id) watched.add(id);
    }
  }
  for (const event of seen(['evidence'])) {
    const id = target(event);
    out.push(make('startle', `Something looks unusual at ${name(id)}`, id, event.seq));
  }
  if (ctx.before) {
    for (const id of watched) {
      const now = ctx.assets.get(id);
      const old = ctx.before.get(id);
      if (!now || !old) continue;
      if (old.integrity - now.integrity >= 5 || old.availability - now.availability >= 5) {
        out.push(make('flinch', `${name(id)} is getting worse`, id, null));
      }
    }
  }
  if ((ctx.workDropped ?? 0) > (ctx.beforeWorkDropped ?? ctx.workDropped ?? 0)) out.push(make('wince', 'Some work was dropped', null, null));
  const adapted: TimelineEvent[] = [];
  for (const event of seen(['decision_accepted'])) {
    const id = target(event);
    if (actionOf(event) === 'inspect') out.push(make('investigate', `Inspecting ${name(id)}`, id, event.seq));
    else if (isAdaptationDecision(ctx.events, event)) adapted.push(event);
    else if (disruptive(actionOf(event))) out.push(make('execute', `Applying ${String(actionOf(event))} to ${name(id)}`, id, event.seq));
  }
  for (const event of seen(['decision_rejected'])) {
    out.push(make('reject', 'That action is not permitted', target(event), event.seq));
  }
  for (const event of seen(['missed_decision'])) {
    if (!['provider_unavailable', 'unreachable', 'simulated_outage'].includes(String(event.data.code))) out.push(make('wince', 'A decision was missed', target(event), event.seq));
  }
  for (const event of seen(['verification_passed'])) {
    const id = target(event);
    out.push(make('verified', `The response at ${name(id)} was verified`, id, event.seq));
  }
  for (const event of seen(['verification_failed'])) {
    const id = target(event);
    out.push(make('verifyFailed', `The response at ${name(id)} did not hold`, id, event.seq));
  }
  for (const event of adapted) {
    const id = target(event);
    out.push(make('adapt', `Trying a different response: ${String(actionOf(event))} ${name(id)}`, id, event.seq));
  }
  if (ctx.adaptationNow && !adapted.length) out.push(make('adapt', 'Trying a different response', null, null));
  for (const event of seen(['restore_completed'])) {
    const id = target(event);
    out.push(make('restore', `${name(id)} restoration recorded`, id, event.seq));
  }
  for (const event of seen(['restore_failed'])) {
    const id = target(event);
    out.push(make('verifyFailed', `Restoring ${name(id)} failed`, id, event.seq));
  }
  if (seen(['run_frozen']).length) out.push(make('frozen', 'Run frozen', null, current.find((event) => event.type === 'run_frozen')?.seq ?? null));
  // Best first, then stable by recorded order so replay is identical.
  const sorted = out.map((reaction, index) => ({ reaction, index }))
    .sort((a, b) => b.reaction.priority - a.reaction.priority || a.index - b.index).map(({ reaction }) => reaction);
  // Story order: an adaptation is the answer to a failure, so it plays right after the failure it follows.
  const lastFail = sorted.reduce((at, r, i) => (r.kind === 'verifyFailed' ? i : at), -1);
  const firstAdapt = sorted.findIndex((r) => r.kind === 'adapt');
  if (lastFail > firstAdapt && firstAdapt >= 0) {
    const adaptations = sorted.filter((r) => r.kind === 'adapt');
    const rest = sorted.filter((r) => r.kind !== 'adapt');
    const at = rest.reduce((i, r, n) => (r.kind === 'verifyFailed' ? n : i), -1) + 1;
    rest.splice(at, 0, ...adaptations);
    return rest;
  }
  return sorted;
}

export interface AmbientContext {
  waiting: boolean;
  waitingMs: number;
  unavailable: boolean;
  frozen: boolean;
  complete: boolean;
  /** Assets whose integrity or availability is below baseline. */
  damagedTarget: string | null;
  damagedLabel?: string | undefined;
  idleSeconds: number;
}
export const IMPATIENT_AFTER_MS = 6000;
export const IDLE_AFTER_SECONDS = 20;

/** State-derived reaction, shown while no event reaction is playing. Returns null when the guardian is simply monitoring. */
export function ambientReaction(ctx: AmbientContext): Reaction | null {
  if (ctx.frozen) return make('frozen', 'Run frozen', null, null);
  if (ctx.unavailable) return make('fuzz', 'The defender model is unavailable', null, null);
  if (ctx.waiting) {
    return ctx.waitingMs >= IMPATIENT_AFTER_MS
      ? make('impatient', `Still waiting for the defender model (${Math.round(ctx.waitingMs / 1000)} s)`, null, null)
      : make('think', 'Waiting for the defender model', null, null);
  }
  if (ctx.complete && ctx.damagedTarget) return make('concern', `Damage remains at ${ctx.damagedLabel ?? 'the organization'}`, ctx.damagedTarget, null);
  if (ctx.idleSeconds >= IDLE_AFTER_SECONDS) return make('idle', 'Idle (decorative)', null, null, true);
  return null;
}

export const uiReaction = (kind: 'glance' | 'wave', target: string | null, label?: string): Reaction =>
  make(kind, kind === 'wave' ? 'Hello (interface feedback)' : `Looking at ${label ?? 'the selected asset'} (interface feedback)`, target, null, true);

/** Seconds the lead beat of a multi-beat tick plays before the next one starts. */
export const SEQUENCE_LEAD = 1.2;

export interface ActiveReaction{ reaction: Reaction; start: number; end: number; phase: number }

/** Priority queue on a caller-supplied clock (seconds). The clock makes identical inputs give identical output. */
export class ReactionQueue {
  private active: { reaction: Reaction; start: number; end: number } | null = null;
  private waiting: { reaction: Reaction; expires: number; sequenced?: boolean }[] = [];
  private lastStart = new Map<ReactionKind, number>();
  readonly maxWaiting = 4;
  readonly patience = 3;

  push(reaction: Reaction, now: number): boolean {
    const last = this.lastStart.get(reaction.kind);
    if (last !== undefined && now - last < REACTION_SPECS[reaction.kind].cooldown) return false;
    this.settle(now);
    if (!this.active) { this.begin(reaction, now); return true; }
    if (reaction.priority > this.active.reaction.priority) { this.begin(reaction, now); return true; }
    if (this.waiting.some((item) => item.reaction.kind === reaction.kind && item.reaction.target === reaction.target)) return false;
    this.waiting.push({ reaction, expires: now + this.patience });
    // A tick's story sequence keeps its order ahead of ad-hoc items.
    const sequenced = this.waiting.filter((item) => item.sequenced);
    this.waiting = [...sequenced, ...this.waiting.filter((item) => !item.sequenced).sort((a, b) => b.reaction.priority - a.reaction.priority)];
    this.waiting.length = Math.min(this.waiting.length, this.maxWaiting);
    return true;
  }

  /**
   * One tick's reactions, already in story order. They play in that order: the first supersedes whatever an earlier tick
   * left running (unless the run is frozen) and the rest follow it, so a higher-priority beat never drops a later one.
   */
  pushAll(reactions: readonly Reaction[], now: number) {
    this.settle(now);
    if (this.active?.reaction.kind === 'frozen') { for (const reaction of reactions) this.push(reaction, now); return; }
    const list = reactions.filter((reaction) => {
      const last = this.lastStart.get(reaction.kind);
      return last === undefined || now - last >= REACTION_SPECS[reaction.kind].cooldown;
    });
    const [head, ...tail] = list;
    if (!head) return;
    // Leave room for the follow-ups within roughly a tick at 1x.
    this.begin(tail.length ? { ...head, duration: Math.min(head.duration, SEQUENCE_LEAD) } : head, now);
    let offset = this.active?.reaction.duration ?? 0;
    this.waiting = tail.slice(0, this.maxWaiting).map((reaction) => {
      const item = { reaction, expires: now + offset + this.patience, sequenced: true };
      offset += reaction.duration;
      return item;
    });
  }

  private begin(reaction: Reaction, now: number) {
    this.active = { reaction, start: now, end: now + reaction.duration };
    this.lastStart.set(reaction.kind, now);
  }

  private settle(now: number) {
    while (this.active && now >= this.active.end) {
      const end = this.active.end;
      this.active = null;
      this.waiting = this.waiting.filter((item) => item.expires > end);
      const next = this.waiting.shift();
      if (next) this.begin(next.reaction, end);
    }
  }

  current(now: number): ActiveReaction | null {
    this.settle(now);
    if (!this.active) return null;
    const { reaction, start, end } = this.active;
    return { reaction, start, end, phase: Math.min(1, Math.max(0, (now - start) / reaction.duration)) };
  }

  clear() { this.active = null; this.waiting = []; }
}

export interface ReactionMotion {
  /** World-space hop (positive up), crouch as a negative y squash, and yaw spin in radians. */
  hop: number;
  squash: number;
  spin: number;
  shake: number;
  /** -1 away from the source, +1 toward it. */
  lean: number;
  dash: number;
  earsAdd: number;
  coreFlash: number;
  headShake: number;
  eye?: 'arc' | 'droop' | 'scan' | 'spark' | 'oval' | 'fuzz' | 'bar' | undefined;
  color?: number | undefined;
  shield: boolean;
  burst: boolean;
}
const none = (): ReactionMotion => ({ hop: 0, squash: 0, spin: 0, shake: 0, lean: 0, dash: 0, earsAdd: 0, coreFlash: 0, headShake: 0, shield: false, burst: false });
const bump = (p: number, from = 0, to = 1) => { const t = Math.min(1, Math.max(0, (p - from) / (to - from))); return Math.sin(t * Math.PI); };

/** Pure body-language curve for a reaction at phase p in 0..1. Shared by the 3D guardian and the 2D glyph. */
export function reactionMotion(kind: ReactionKind, p: number): ReactionMotion {
  const m = none();
  switch (kind) {
    case 'startle': m.hop = bump(p, 0, 0.45) * 0.55; m.earsAdd = 1; m.lean = 0.6 * bump(p, 0.3, 1); m.eye = 'oval'; m.coreFlash = bump(p, 0, 0.3); break;
    case 'flinch': m.shake = bump(p, 0, 0.7); m.squash = bump(p, 0, 0.3) * 0.12; m.lean = -0.3; m.earsAdd = -0.4; m.coreFlash = bump(p, 0, 1) * 0.8; m.color = 0xf06a85; break;
    case 'wince': m.squash = bump(p, 0, 0.35) * 0.1; m.headShake = bump(p, 0.35, 1); m.earsAdd = -0.5; break;
    case 'investigate': m.eye = 'scan'; m.lean = 0.4; m.headShake = 0; break;
    case 'think': m.hop = Math.sin(p * Math.PI * 4) * 0.08; m.eye = undefined; break;
    case 'impatient': m.hop = Math.abs(Math.sin(p * Math.PI * 8)) * 0.1; m.earsAdd = -0.2; break;
    case 'execute': m.squash = p < 0.3 ? bump(p, 0, 0.3) * 0.2 : 0; m.dash = p < 0.3 ? 0 : bump(p, 0.3, 1); m.shield = p > 0.1; m.coreFlash = bump(p, 0.15, 0.5); m.burst = p > 0.6 && p < 0.8; m.color = 0x6ba8ff; break;
    case 'reject': m.dash = -bump(p, 0, 0.4) * 0.5; m.earsAdd = -1; m.squash = bump(p, 0, 0.3) * 0.08; m.eye = 'droop'; break;
    case 'verified': m.spin = Math.min(1, p / 0.6) * Math.PI * 2; m.hop = bump(p, 0, 0.5) * 0.35; m.eye = 'arc'; m.burst = p > 0.3 && p < 0.6; m.earsAdd = 0.8; m.color = 0x72dcc4; break;
    case 'verifyFailed': m.squash = bump(p, 0, 0.5) * 0.18; m.hop = -bump(p, 0, 0.5) * 0.2; m.earsAdd = -1; m.eye = 'droop'; m.coreFlash = Math.abs(Math.sin(p * Math.PI * 6)) * 0.7; m.color = 0xf06a85; break;
    case 'adapt': m.shake = bump(p, 0, 0.35); m.eye = 'spark'; m.burst = p > 0.45 && p < 0.7; m.earsAdd = 0.7; m.hop = bump(p, 0.4, 0.8) * 0.3; m.color = 0xb29af2; break;
    case 'restore': m.spin = Math.sin(p * Math.PI) * Math.PI * 1.2; m.hop = Math.sin(p * Math.PI * 2) * 0.16; m.eye = 'arc'; m.earsAdd = 0.7; m.color = 0x87f2b8; break;
    case 'concern': m.lean = 0.5; m.earsAdd = -0.3; m.hop = Math.sin(p * Math.PI * 2) * 0.05; m.eye = 'droop'; break;
    case 'fuzz': m.shake = 0.25 + Math.abs(Math.sin(p * 40)) * 0.2; m.hop = Math.sin(p * 30) * 0.03; m.eye = 'fuzz'; break;
    case 'frozen': m.eye = 'bar'; break;
    case 'idle': m.hop = Math.sin(p * Math.PI * 2) * 0.05; m.eye = 'bar'; m.earsAdd = -0.3; break;
    case 'glance': m.lean = 0.7 * bump(p); break;
    case 'wave': m.hop = bump(p, 0, 0.4) * 0.2; m.earsAdd = Math.sin(p * Math.PI * 6) * 0.6; m.eye = 'arc'; break;
  }
  return m;
}
