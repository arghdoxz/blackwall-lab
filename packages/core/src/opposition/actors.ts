// Opponent policies. One signature: choose(obs, rng) -> {cardId, zoneId} | null. Output is validated (zod strict)
// against obs.legalPlays, so free text, unknown keys and unlisted pairs are refused. 'model' is reserved (Phase 04).
import { z } from 'zod';
import type { Rng } from '../rng';
import type { HistoryEntry, OpponentObservation, OppositionTrace, Play, LegalPlay } from './types';
import { CARD_ID_PATTERN } from './cards';

export type Choose = (obs: OpponentObservation, rng: Rng) => unknown;
export interface ActorImpl {
  /** Scripted and fixed-trace actors are asked every tick; random/adaptive only on cadence turns. */
  scheduled: boolean;
  choose: Choose;
  state(): unknown;
}

export const playSchema = z.object({ cardId: z.string().regex(CARD_ID_PATTERN).max(32), zoneId: z.string().max(48) }).strict();

export type ParsedPlay = { ok: true; play: Play } | { ok: false; reason: string };
export function parsePlay(raw: unknown, legal: readonly LegalPlay[]): ParsedPlay {
  const r = playSchema.safeParse(raw);
  if (!r.success) return { ok: false, reason: 'invalid_play' };
  if (!legal.some((p) => p.cardId === r.data.cardId && p.zoneId === r.data.zoneId)) return { ok: false, reason: 'illegal_play' };
  return { ok: true, play: { cardId: r.data.cardId, zoneId: r.data.zoneId } };
}

const afford = (obs: OpponentObservation): LegalPlay[] => obs.legalPlays.filter((p) => p.cost <= obs.budgetRemaining);

/** Seeded random policy. Always draws two values so the stream position does not depend on the observation. */
export const randomChoose: Choose = (obs, rng) => {
  const u = rng.int(0, 99);
  const pick = rng.int(0, 1_000_000);
  const options = afford(obs);
  if (options.length === 0 || u < 15) return null;
  const p = options[pick % options.length]!;
  return { cardId: p.cardId, zoneId: p.zoneId };
};

export const ADAPTIVE_EPSILON = 20; // percent
export const OPTIMISTIC_VALUE = 12;
interface Stat { n: number; sum: number }
function means(history: readonly HistoryEntry[], key: (h: HistoryEntry) => string): Map<string, number> {
  const s = new Map<string, Stat>();
  for (const h of history) {
    const k = key(h);
    const cur = s.get(k) ?? { n: 0, sum: 0 };
    s.set(k, { n: cur.n + 1, sum: cur.sum + h.reward });
  }
  return new Map([...s].map(([k, v]) => [k, v.sum / v.n]));
}

/**
 * Adaptive policy: deterministic epsilon-greedy over card (and zone) value estimates, updated ONLY from the actor's own
 * finalized rewards in obs.history. Unseen cards are valued optimistically so each gets tried. Pure: no hidden state.
 */
export const adaptiveChoose: Choose = (obs, rng) => {
  const u = rng.int(0, 99);
  const pick = rng.int(0, 1_000_000);
  const options = afford(obs);
  if (options.length === 0) return null;
  if (u < ADAPTIVE_EPSILON) {
    const p = options[pick % options.length]!;
    return { cardId: p.cardId, zoneId: p.zoneId };
  }
  const byCard = means(obs.history, (h) => h.cardId);
  const byZone = means(obs.history, (h) => h.zoneId);
  const value = (p: LegalPlay): number => (byCard.get(p.cardId) ?? OPTIMISTIC_VALUE) + 0.5 * (byZone.get(p.zoneId) ?? 0);
  let best = -Infinity;
  for (const p of options) best = Math.max(best, value(p));
  const top = options.filter((p) => value(p) === best);
  const p = top[pick % top.length]!;
  return { cardId: p.cardId, zoneId: p.zoneId };
};

// ---------------------------------------------------------------- scripted
export interface ScriptEntry {
  /** Ticks after the first opposition tick (scaled by difficulty). */
  at: number;
  card: string;
  /** Preferred zone slot (index into the zone list; the first zone at/after it where the card is legal is used). */
  zone: number;
  /** Reuse the zone chosen by an earlier script entry when legal there. */
  sameAs?: number;
}

function pickZone(obs: OpponentObservation, card: string, slot: number): string | null {
  const zones = obs.zoneIds;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[(slot + i) % zones.length]!;
    if (obs.legalPlays.some((p) => p.cardId === card && p.zoneId === z)) return z;
  }
  return null;
}

export function makeScripted(entries: readonly ScriptEntry[], t0: number, scale: number): ActorImpl {
  let cursor = 0;
  const chosen: (string | null)[] = [];
  return {
    scheduled: true,
    choose(obs) {
      const e = entries[cursor];
      if (!e || obs.tick < t0 + Math.round(e.at * scale)) return null;
      cursor++;
      let zone: string | null = null;
      if (e.sameAs !== undefined) {
        const prev = chosen[e.sameAs];
        if (prev && obs.legalPlays.some((p) => p.cardId === e.card && p.zoneId === prev)) zone = prev;
      }
      zone ??= pickZone(obs, e.card, e.zone);
      chosen.push(zone);
      return zone ? { cardId: e.card, zoneId: zone } : null;
    },
    state: () => ({ cursor, chosen: [...chosen] }),
  };
}

/** Replays a recorded trace exactly (same ticks) regardless of the defender. */
export function makeFixedTrace(actorId: string, trace: OppositionTrace | undefined): ActorImpl {
  const mine = (trace?.plays ?? []).filter((p) => p.actorId === actorId).sort((a, b) => a.tick - b.tick);
  let used = 0;
  return {
    scheduled: true,
    choose(obs) {
      const p = mine[used];
      if (!p || p.tick !== obs.tick) return null;
      used++;
      return { cardId: p.cardId, zoneId: p.zoneId };
    },
    state: () => ({ used }),
  };
}

/** Generic deterministic script for scripted actors that a scenario has no explicit script for. */
export function genericScript(): ScriptEntry[] {
  const order = ['noise_burst', 'integrity_drain', 'availability_drop', 'transfer_spike', 'session_risk', 'control_resist', 'worker_drift'];
  return order.map((card, i) => ({ at: i * 5, card, zone: i }));
}
