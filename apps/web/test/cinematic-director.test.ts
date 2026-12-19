import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../src/api';
import { beatsForTick, clampDistance, createDirector, handOver, offer, resume, setEnabled, shotPose, step } from '../src/cinematic/director';

const ev = (seq: number, tick: number, type: string, data: Record<string, unknown> = {}): TimelineEvent => ({ seq, tick, type, data });
const visible = (id: string) => ['a', 'b'].includes(id);

describe('director beats', () => {
  it('derives beats only from defender-visible events and visible ids', () => {
    const events = [ev(1, 5, 'evidence', { targetId: 'a' }), ev(2, 5, 'opposition_play', { targetId: 'a' }), ev(3, 5, 'verification_failed', { targetId: 'hidden' }),
      ev(4, 5, 'decision_accepted', { decision: { action: 'quarantine', targetId: 'b' } }), ev(5, 5, 'decision_accepted', { decision: { action: 'wait' } })];
    expect(beatsForTick(events, 5, visible).map(({ kind, targetId }) => [kind, targetId])).toEqual([['response', 'b'], ['anomaly', 'a']].sort((x, y) => (x[0] === 'response' ? 1 : -1) - (y[0] === 'response' ? 1 : -1)).reverse().sort((x) => (x[0] === 'anomaly' ? -1 : 1)));
    expect(beatsForTick(events, 6, visible)).toEqual([]);
    expect(beatsForTick([], 5, visible, { now: true, targetId: 'a' })[0]).toMatchObject({ kind: 'adaptation', targetId: 'a' });
    expect(beatsForTick([], 5, visible, { now: true, targetId: 'hidden' })).toEqual([]);
  });
});

describe('director scheduling', () => {
  const beat = (kind: 'anomaly' | 'restoration' | 'failure', targetId = 'a') => ({ kind, targetId, tick: 1, seq: 1 });
  it('holds a shot for its dwell, queues lower priority and returns to overview', () => {
    let s = createDirector();
    s = offer(s, [beat('anomaly')], 0);
    expect(s.current?.kind).toBe('anomaly');
    s = offer(s, [beat('anomaly', 'b')], 0.1);
    expect(s.current?.targetId).toBe('a');
    expect(s.queue).toHaveLength(1);
    s = step(s, 1);
    expect(s.current?.targetId).toBe('a');
    s = step(s, 4);
    expect(s.current?.targetId).toBe('b');
    s = step(s, 20);
    expect(s.current).toBeNull();
  });
  it('lets a higher priority beat cut in after the minimum dwell', () => {
    let s = offer(createDirector(), [beat('anomaly')], 0);
    s = offer(s, [beat('restoration', 'b')], 0.5);
    expect(s.current?.kind).toBe('anomaly');
    s = offer(s, [beat('restoration', 'b')], 2.1);
    expect(s.current?.kind).toBe('restoration');
  });
  it('does not re-cut to a different angle of the asset it already frames, nor queue duplicates per asset', () => {
    let s = offer(createDirector(), [beat('anomaly')], 0);
    s = offer(s, [{ kind: 'anomaly', targetId: 'a', tick: 2, seq: 9 }], 0.5);
    expect(s.current).toMatchObject({ kind: 'anomaly', targetId: 'a' });
    expect(s.queue).toHaveLength(0);
    s = offer(s, [beat('anomaly', 'b'), beat('anomaly', 'b')], 1);
    expect(s.queue.map((q) => q.targetId)).toEqual(['b']);
  });
  it('only ever targets ids the caller marks visible, so hidden assets cannot be framed', () => {
    const hidden = [ev(1, 3, 'evidence', { targetId: 'secret' }), ev(2, 3, 'restore_completed', { targetId: 'secret' })];
    expect(beatsForTick(hidden, 3, visible)).toEqual([]);
    const shown = beatsForTick([ev(1, 3, 'restore_completed', { targetId: 'b' })], 3, visible);
    expect(shown.every((b) => visible(b.targetId))).toBe(true);
  });
  it('hands control to manual and resumes, and ignores beats while disabled', () => {
    let s = offer(createDirector(), [beat('anomaly')], 0);
    s = handOver(s);
    expect(s.current).toBeNull();
    expect(offer(s, [beat('failure')], 1).current).toBeNull();
    s = resume(s);
    expect(offer(s, [beat('failure')], 1).current?.kind).toBe('failure');
    expect(offer(setEnabled(createDirector(), false), [beat('failure')], 1).current).toBeNull();
  });
  it('clamps distances relative to district bounds', () => {
    const d = { cx: 0, cz: 0, radius: 5 };
    expect(clampDistance(1, d, 60)).toBeGreaterThanOrEqual(7);
    expect(clampDistance(500, d, 60)).toBeLessThanOrEqual(51);
    const pose = shotPose({ kind: 'failure', targetId: 'a', tick: 1, seq: 1, priority: 70, dwell: 3, offeredAt: 0 }, { x: 4, z: 2 }, d, { tx: 0, ty: 0, tz: 0, radius: 60, theta: 0.7, phi: 1 });
    expect(pose.tx).toBe(4);
    expect(pose.radius).toBeLessThan(51);
  });
});
