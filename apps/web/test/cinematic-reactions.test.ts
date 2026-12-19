import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../src/api';
import { ambientReaction, reactionMotion, reactionsForTick, ReactionQueue, SEQUENCE_LEAD, uiReaction, type AssetLite, type Reaction } from '../src/cinematic/reactions';

const asset = (id: string, integrity = 100, availability = 100): AssetLite => ({ id, label: id.toUpperCase(), integrity, availability });
const assets = new Map([['a', asset('a')], ['b', asset('b')]]);
const ev = (seq: number, tick: number, type: string, data: Record<string, unknown> = {}): TimelineEvent => ({ seq, tick, type, data });
const kinds = (list: Reaction[]) => list.map(({ kind }) => kind);

describe('reaction mapping', () => {
  it('maps defender-visible event deltas to reactions with emotes', () => {
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'evidence', { targetId: 'a' })] })[0]).toMatchObject({ kind: 'startle', emote: '!', target: 'a' });
    expect(kinds(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'decision_accepted', { decision: { action: 'inspect', targetId: 'a' } })] }))).toEqual(['investigate']);
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'decision_accepted', { decision: { action: 'restrict', targetId: 'a' } })] })[0]).toMatchObject({ kind: 'execute' });
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'decision_rejected', { targetId: 'a' })] })[0]).toMatchObject({ kind: 'reject', emote: '✗', text: 'That action is not permitted' });
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'verification_passed', { targetId: 'a' })] })[0]).toMatchObject({ kind: 'verified', emote: '✓' });
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'verification_failed', { targetId: 'a' })] })[0]).toMatchObject({ kind: 'verifyFailed', emote: '✗' });
    expect(reactionsForTick({ tick: 3, assets, events: [], adaptationNow: true })[0]).toMatchObject({ kind: 'adapt', emote: '↻' });
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'restore_completed', { targetId: 'b' })] })[0]).toMatchObject({ kind: 'restore', emote: '♥' });
  });
  it('orders simultaneous reactions by priority and is deterministic on replay', () => {
    const events = [ev(1, 3, 'evidence', { targetId: 'a' }), ev(2, 3, 'verification_failed', { targetId: 'a' }), ev(3, 3, 'restore_completed', { targetId: 'b' })];
    const first = reactionsForTick({ tick: 3, assets, events });
    expect(kinds(first)).toEqual(['restore', 'verifyFailed', 'startle']);
    expect(reactionsForTick({ tick: 3, assets, events: [...events] })).toEqual(first);
    expect(reactionsForTick({ tick: 9, assets, events })).toEqual([]);
  });
  it('ignores observer-only events and non-visible targets in both views', () => {
    const hidden = [ev(1, 3, 'opposition_play', { targetId: 'a', cardId: 'spread' }), ev(2, 3, 'stress_applied', { targetId: 'a' }), ev(3, 3, 'opposition_effect', { targetId: 'a' }), ev(4, 3, 'incident_begun', {})];
    expect(reactionsForTick({ tick: 3, assets, events: hidden })).toEqual([]);
    const damaged = new Map([['a', asset('a', 60)]]);
    expect(reactionsForTick({ tick: 3, assets: damaged, before: assets, events: hidden })).toEqual([]);
    expect(reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'evidence', { targetId: 'secret' })] })[0]).toMatchObject({ kind: 'startle', target: null });
  });
  it('flinches only for a watched asset that got worse', () => {
    const worse = new Map([['a', asset('a', 80)], ['b', asset('b', 60)]]);
    const watched = [ev(1, 1, 'evidence', { targetId: 'a' })];
    expect(kinds(reactionsForTick({ tick: 3, assets: worse, before: assets, events: watched }))).toEqual(['flinch']);
  });
  it('winces when work is dropped', () => {
    expect(kinds(reactionsForTick({ tick: 3, assets, events: [], workDropped: 3, beforeWorkDropped: 1 }))).toEqual(['wince']);
  });
});

describe('ambient and UI reactions', () => {
  const idle = { waiting: false, waitingMs: 0, unavailable: false, frozen: false, complete: false, damagedTarget: null, idleSeconds: 0 };
  it('derives state reactions from observable flags only', () => {
    expect(ambientReaction(idle)).toBeNull();
    expect(ambientReaction({ ...idle, waiting: true, waitingMs: 500 })?.kind).toBe('think');
    expect(ambientReaction({ ...idle, waiting: true, waitingMs: 9000 })?.kind).toBe('impatient');
    expect(ambientReaction({ ...idle, unavailable: true })?.kind).toBe('fuzz');
    expect(ambientReaction({ ...idle, frozen: true, waiting: true })?.kind).toBe('frozen');
    expect(ambientReaction({ ...idle, complete: true, damagedTarget: 'a', damagedLabel: 'A' })).toMatchObject({ kind: 'concern', target: 'a' });
    expect(ambientReaction({ ...idle, idleSeconds: 30 })).toMatchObject({ kind: 'idle', emote: 'zz', decorative: true, text: 'Idle (decorative)' });
  });
  it('marks interface feedback as decorative', () => {
    expect(uiReaction('wave', null).decorative).toBe(true);
    expect(uiReaction('glance', 'a', 'A').text).toContain('interface feedback');
  });
});

describe('reaction queue', () => {
  const mk = (kind: Reaction['kind'], target: string | null = null) => reactionsForTick({ tick: 1, assets, events: [] }).concat([{ ...uiReaction('wave', target), kind, ...{} } as Reaction]).at(-1)!;
  it('lets higher priority interrupt, queues lower, and honours cooldowns', () => {
    const q = new ReactionQueue();
    const startle = reactionsForTick({ tick: 3, assets, events: [ev(1, 3, 'evidence', { targetId: 'a' })] })[0]!;
    const restore = reactionsForTick({ tick: 3, assets, events: [ev(2, 3, 'restore_completed', { targetId: 'a' })] })[0]!;
    const glance = uiReaction('glance', 'a');
    expect(q.push(startle, 0)).toBe(true);
    expect(q.push(glance, 0.2)).toBe(true);
    expect(q.current(0.3)?.reaction.kind).toBe('startle');
    expect(q.push(restore, 0.5)).toBe(true);
    expect(q.current(0.6)?.reaction.kind).toBe('restore');
    expect(q.push(startle, 0.7)).toBe(false);
    const after = q.current(0.5 + restore.duration + 0.01);
    expect(after?.reaction.kind).not.toBe('restore');
    expect(mk('think')).toBeDefined();
  });
  it('is deterministic for the same pushes on the same clock', () => {
    const run = () => {
      const q = new ReactionQueue();
      const out: (string | undefined)[] = [];
      const events = [ev(1, 3, 'evidence', { targetId: 'a' }), ev(2, 3, 'verification_failed', { targetId: 'a' })];
      q.pushAll(reactionsForTick({ tick: 3, assets, events }), 10);
      for (let t = 10; t < 16; t += 0.5) out.push(q.current(t)?.reaction.kind);
      return out;
    };
    expect(run()).toEqual(run());
    expect(run()[0]).toBe('verifyFailed');
  });
  it('produces body language that returns to rest', () => {
    expect(reactionMotion('startle', 0.2).hop).toBeGreaterThan(0.2);
    expect(reactionMotion('startle', 1).hop).toBeCloseTo(0, 5);
    expect(reactionMotion('verified', 0.6).spin).toBeCloseTo(Math.PI * 2, 3);
    expect(reactionMotion('reject', 0.2).earsAdd).toBe(-1);
  });
});

describe('adaptation story order', () => {
  const t11 = [
    ev(1, 5, 'decision_accepted', { decision: { action: 'restrict', targetId: 'a' } }),
    ev(2, 11, 'verification_failed', { targetId: 'a', action: 'restrict' }),
    ev(3, 11, 'decision_accepted', { decision: { action: 'suspend', targetId: 'b' } }),
    ev(4, 11, 'opposition_play', { targetId: 'a' }),
  ];
  it('plays the failure then the adaptation, from the recorded decision', () => {
    const list = reactionsForTick({ tick: 11, assets, events: t11 });
    expect(kinds(list)).toEqual(['verifyFailed', 'adapt']);
    expect(list[1]).toMatchObject({ emote: '↻', seq: 3, target: 'b' });
    const q = new ReactionQueue();
    q.pushAll(list, 100);
    expect(q.current(100.1)?.reaction.kind).toBe('verifyFailed');
    expect(q.current(100 + SEQUENCE_LEAD + 0.1)?.reaction.kind).toBe('adapt');
    expect(q.current(100 + SEQUENCE_LEAD + 2.5)).toBeNull();
  });
  it('does not adapt without a prior failure, after a pass, or for passive actions', () => {
    const accepted = (seq: number, tick: number, action: string) => ev(seq, tick, 'decision_accepted', { decision: { action, targetId: 'b' } });
    expect(kinds(reactionsForTick({ tick: 3, assets, events: [accepted(1, 3, 'suspend')] }))).toEqual(['execute']);
    expect(kinds(reactionsForTick({ tick: 4, assets, events: [ev(1, 2, 'verification_failed', {}), ev(2, 3, 'verification_passed', {}), accepted(3, 4, 'suspend')] }))).toEqual(['execute']);
    expect(kinds(reactionsForTick({ tick: 4, assets, events: [ev(1, 2, 'verification_failed', {}), accepted(2, 4, 'inspect')] }))).toEqual(['investigate']);
  });
  it('a new tick supersedes a stale beat, so a pass at t14 shows verified rather than the old failure', () => {
    const q = new ReactionQueue();
    q.pushAll(reactionsForTick({ tick: 11, assets, events: t11 }), 10);
    const events = [...t11, ev(5, 14, 'verification_passed', { targetId: 'b' })];
    q.pushAll(reactionsForTick({ tick: 14, assets, events }), 10.5);
    expect(q.current(10.6)?.reaction.kind).toBe('verified');
  });
  it('keeps defender scope: observer-only events never adapt or react', () => {
    const events = [ev(1, 2, 'verification_failed', {}), ev(2, 3, 'opposition_play', { decision: { action: 'suspend', targetId: 'b' } })];
    expect(reactionsForTick({ tick: 3, assets, events })).toEqual([]);
  });
});
