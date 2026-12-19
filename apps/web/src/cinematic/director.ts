import type { TimelineEvent } from '../api';
import { type CameraPose } from './framing';
import { isDefenderVisible } from './reactions';

/**
 * Pure cinematic shot scheduler. It reads only scoped story events (anomaly observed, response accepted,
 * verification failed, adaptation, restoration) and visible asset ids, and never writes to the simulation.
 */
export type ShotKind = 'anomaly' | 'response' | 'failure' | 'adaptation' | 'restoration';
export interface Beat { kind: ShotKind; targetId: string; tick: number; seq: number | null }
export interface Shot extends Beat { priority: number; dwell: number; offeredAt: number }

export const SHOT_RULES: Record<ShotKind, { priority: number; dwell: number; distance: number; azimuth: number; elevation: number }> = {
  anomaly: { priority: 60, dwell: 3.4, distance: 1.9, azimuth: 0.55, elevation: 0.95 },
  response: { priority: 50, dwell: 3.2, distance: 1.6, azimuth: -0.5, elevation: 1.0 },
  failure: { priority: 70, dwell: 3.8, distance: 1.5, azimuth: 0.8, elevation: 0.85 },
  adaptation: { priority: 80, dwell: 3.6, distance: 1.7, azimuth: -0.8, elevation: 0.9 },
  restoration: { priority: 90, dwell: 4.2, distance: 2.2, azimuth: 0.4, elevation: 1.05 },
};

const actionOf = (event: TimelineEvent) => (event.data.decision as { action?: string } | undefined)?.action ?? event.data.action;
const targetOf = (event: TimelineEvent) => {
  const decision = event.data.decision as { targetId?: unknown } | undefined;
  return decision?.targetId ?? event.data.targetId ?? event.data.assetId;
};

/** Story beats at one tick. Targets must be visible ids and events must be defender-visible. */
export function beatsForTick(events: readonly TimelineEvent[], tick: number, visible: (id: string) => boolean, adaptation?: { now: boolean; targetId: string | null }): Beat[] {
  const beats: Beat[] = [];
  const push = (kind: ShotKind, id: unknown, event: TimelineEvent | null) => {
    if (typeof id === 'string' && visible(id)) beats.push({ kind, targetId: id, tick, seq: event?.seq ?? null });
  };
  for (const event of events) {
    if (event.tick !== tick || !isDefenderVisible(event)) continue;
    if (event.type === 'evidence') push('anomaly', targetOf(event), event);
    else if (event.type === 'decision_accepted' && ['restrict', 'quarantine', 'suspend', 'restore', 'release'].includes(String(actionOf(event)))) push('response', targetOf(event), event);
    else if (event.type === 'verification_failed' || event.type === 'restore_failed') push('failure', targetOf(event), event);
    else if (event.type === 'restore_completed') push('restoration', targetOf(event), event);
  }
  if (adaptation?.now) push('adaptation', adaptation.targetId, null);
  return beats.sort((a, b) => SHOT_RULES[b.kind].priority - SHOT_RULES[a.kind].priority || (a.seq ?? 0) - (b.seq ?? 0));
}

export interface DirectorState {
  enabled: boolean;
  /** True after any pointer, wheel or key input; the director stays silent until resumed. */
  manual: boolean;
  current: Shot | null;
  startedAt: number;
  queue: Shot[];
}
export const createDirector = (enabled = true): DirectorState => ({ enabled, manual: false, current: null, startedAt: 0, queue: [] });
export const QUEUE_LIMIT = 4;
/** A running shot is held at least this long before a higher priority beat may cut in. */
export const MIN_CUT_DWELL = 2;
export const QUEUE_PATIENCE = 8;

export function offer(state: DirectorState, beats: readonly Beat[], now: number): DirectorState {
  if (!state.enabled || state.manual || !beats.length) return state;
  let { current, startedAt, queue } = state;
  queue = [...queue];
  for (const beat of beats) {
    const rule = SHOT_RULES[beat.kind];
    const shot: Shot = { ...beat, priority: rule.priority, dwell: rule.dwell, offeredAt: now };
    // The camera is already on this asset: re-cutting to a different angle of the same target would only disorient.
    if (current && current.targetId === shot.targetId && shot.priority <= current.priority) continue;
    if (!current || (shot.priority > current.priority && now - startedAt >= Math.min(current.dwell, MIN_CUT_DWELL))) {
      if (current) queue.unshift(current);
      current = shot; startedAt = now;
      queue = queue.filter((q) => q.targetId !== shot.targetId);
    } else if (!queue.some((q) => q.targetId === shot.targetId && q.priority >= shot.priority)) queue.push(shot);
  }
  queue = queue.filter((q) => q !== current).sort((a, b) => b.priority - a.priority).slice(0, QUEUE_LIMIT);
  return { ...state, current, startedAt, queue };
}

/** Advance time. The returned shot is null when the director has nothing to show, meaning the overview. */
export function step(state: DirectorState, now: number): DirectorState {
  if (!state.enabled || state.manual) return state;
  let { current, startedAt, queue } = state;
  while (current && now - startedAt >= current.dwell) {
    const end = startedAt + current.dwell;
    queue = queue.filter((q) => end - q.offeredAt < QUEUE_PATIENCE);
    const next = queue.shift();
    current = next ?? null;
    startedAt = next ? end : startedAt;
    if (!next) break;
  }
  return { ...state, current, startedAt, queue };
}

export const handOver = (state: DirectorState): DirectorState => ({ ...state, manual: true, current: null, queue: [] });
export const resume = (state: DirectorState): DirectorState => ({ ...state, manual: false, enabled: true });
export const setEnabled = (state: DirectorState, enabled: boolean): DirectorState => ({ ...state, enabled, manual: false, ...(enabled ? {} : { current: null, queue: [] }) });

export interface Bounds { cx: number; cz: number; radius: number }
/** Clamp a shot distance so it frames a district's bounds without clipping into the scene or leaving it. */
export const clampDistance = (distance: number, district: Bounds, overview: number) =>
  Math.min(overview * 0.85, Math.max(7, district.radius * 1.35, Math.min(distance, district.radius * 3.2 + 6)));

/** Camera pose for a shot: look at the target, offset from the overview heading by the kind's azimuth. */
export function shotPose(shot: Shot, target: { x: number; z: number }, district: Bounds, overview: CameraPose): CameraPose {
  const rule = SHOT_RULES[shot.kind];
  const desired = (5.2 + district.radius * 0.6) * rule.distance;
  return {
    tx: target.x, ty: 0.9, tz: target.z, radius: clampDistance(desired, district, overview.radius),
    theta: overview.theta + rule.azimuth, phi: Math.min(1.3, Math.max(0.45, overview.phi * rule.elevation)),
  };
}
