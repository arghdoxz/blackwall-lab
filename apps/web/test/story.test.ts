import { describe, expect, it } from 'vitest';
import type { Snapshot, TimelineEvent } from '../src/api';
import { computeStory, districtHealth, glyphForStory, type StoryInput, type StoryRun } from '../src/story';

const ev = (seq: number, tick: number, type: string, data: Record<string, unknown> = {}): TimelineEvent => ({ seq, tick, type, data });
const asset = (id: string, extra: Partial<Snapshot['assets'][number]> = {}): Snapshot['assets'][number] =>
  ({ id, deptId: 'ops', label: id.toUpperCase(), kind: 'service', integrity: 100, availability: 100, restricted: false, quarantined: false, suspended: false, ...extra });
const snap = (tick: number, assets: Snapshot['assets']): Snapshot => ({ tick, assets, work: { completed: 5, blocked: 1, dropped: 0 }, budgetRemaining: 3 });
const run: StoryRun = { status: 'running', incidentStarted: true, view: 'defender', defenderKind: 'adaptive', departments: [{ id: 'ops', name: 'Operations' }] };
const input = (events: TimelineEvent[], tick: number, over: Partial<StoryInput> = {}): StoryInput =>
  ({ events, snapshot: snap(tick, [asset('a'), asset('b')]), run, tick, atEnd: false, live: true, ...over });
const accept = (seq: number, tick: number, action: string, targetId: string, extra = {}) => ev(seq, tick, 'decision_accepted', { decision: { action, targetId, ...extra } });

const timeline = [
  ev(1, 6, 'evidence', { targetId: 'a', kind: 'anomaly' }),
  accept(2, 7, 'inspect', 'a'),
  accept(3, 8, 'restrict', 'a', { verifyByTick: 10 }),
  ev(4, 11, 'verification_failed', { targetId: 'a', action: 'restrict' }),
  accept(5, 12, 'quarantine', 'a', { verifyByTick: 14 }),
  ev(6, 14, 'verification_passed', { targetId: 'a', action: 'quarantine' }),
];

describe('story stages', () => {
  it('a restoration and a new adaptation in the same tick read as recovered, mentioning both', () => {
    const base = [
      ev(1, 6, 'evidence', { targetId: 'a' }), accept(2, 8, 'restrict', 'a'), ev(3, 11, 'verification_failed', { targetId: 'a' }),
      accept(4, 12, 'quarantine', 'a'),
    ];
    for (const tail of [[ev(5, 16, 'restore_completed', { targetId: 'a' }), accept(6, 16, 'suspend', 'b')], [accept(5, 16, 'suspend', 'b'), ev(6, 16, 'restore_completed', { targetId: 'a' })]]) {
      const story = computeStory(input([...base, ...tail], 16));
      expect(story.stage).toBe('recovered');
      expect(story.narration).toMatch(/A was restored/);
      expect(story.narration).toMatch(/pausing B|suspending B|B;/);
    }
    // a still-damaged restored asset keeps the adaptation stage
    const damaged = computeStory(input([...base, ev(5, 16, 'restore_completed', { targetId: 'a' }), accept(6, 16, 'suspend', 'b')], 16, { snapshot: snap(16, [asset('a', { integrity: 50 }), asset('b')]) }));
    expect(damaged.stage).toBe('adapting');
  });
  it('starts normal with plain narration', () => {
    const story = computeStory(input([], 0, { run: { ...run, incidentStarted: false } }));
    expect(story.stage).toBe('normal');
    expect(story.narration).toMatch(/running normally/);
    expect(story.reached.map((r) => r.stage)).toEqual(['normal']);
  });
  it('walks anomaly, investigating, response, verifying, failed, adapting, recovered', () => {
    const at = (tick: number) => computeStory(input(timeline, tick));
    expect(at(6).stage).toBe('anomaly');
    expect(at(7).stage).toBe('investigating');
    expect(at(8).stage).toBe('response');
    expect(at(9).stage).toBe('verifying');
    expect(at(9).narration).toBe('The guardian restricted A. Checking whether that stopped the problem…');
    expect(at(11).stage).toBe('failed');
    expect(at(12).stage).toBe('adapting');
    expect(at(14).stage).toBe('recovered');
    expect(at(14).reached.map((r) => r.stage)).toEqual(['normal', 'anomaly', 'investigating', 'response', 'verifying', 'failed', 'adapting', 'recovered']);
  });
  it('lights only stages reached by the inspected tick (scrubbing back un-reaches later stages)', () => {
    expect(computeStory(input(timeline, 7)).reached.map((r) => r.stage)).toEqual(['normal', 'anomaly', 'investigating']);
  });
  it('reports controls, affected districts and work from the snapshot', () => {
    const story = computeStory(input(timeline, 9, { snapshot: snap(9, [asset('a', { restricted: true, integrity: 70 }), asset('b')]) }));
    expect(story.controls).toEqual([{ id: 'a', label: 'A', control: 'restricted' }]);
    expect(story.affectedDistricts).toEqual([{ id: 'ops', name: 'Operations' }]);
    expect(story.work).toEqual({ completed: 5, blocked: 1, dropped: 0 });
  });
  it('ends as damage-remains when assets stay below the healthy band, complete otherwise', () => {
    const damaged = computeStory(input(timeline, 40, { atEnd: true, run: { ...run, status: 'complete' }, snapshot: snap(40, [asset('a', { integrity: 55 }), asset('b')]) }));
    expect(damaged.stage).toBe('damage-remains');
    expect(damaged.residual.count).toBe(1);
    expect(damaged.narration).toMatch(/damage still present/);
    const clean = computeStory(input(timeline, 40, { atEnd: true, run: { ...run, status: 'complete' } }));
    expect(clean.stage).toBe('complete');
    expect(clean.reached.at(-1)?.stage).toBe('complete');
  });
  it('never claims everything is healthy when jobs were lost or controls remain', () => {
    const run2 = { ...run, status: 'complete' as const };
    const recovered = [...timeline, ev(30, 20, 'restore_completed', { targetId: 'a' })];
    const lossy = computeStory(input(recovered, 40, { atEnd: true, run: run2, snapshot: { ...snap(40, [asset('a'), asset('b', { restricted: true })]), work: { completed: 5, blocked: 20, dropped: 16 } } }));
    expect(lossy.stage).toBe('complete');
    expect(lossy.narration).toContain('all assets are healthy again, but 16 jobs were dropped and 20 blocked during the incident.');
    expect(lossy.narration).toContain('B is still restricted');
    expect(lossy.narration).not.toMatch(/Everything/);
    const dmg = computeStory(input(timeline, 40, { atEnd: true, run: run2, snapshot: { ...snap(40, [asset('a', { integrity: 55 }), asset('b')]), work: { completed: 5, blocked: 2, dropped: 1 } } }));
    expect(dmg.narration).toContain('1 job was dropped and 2 blocked');
    const clean = computeStory(input(timeline, 40, { atEnd: true, run: run2, snapshot: { ...snap(40, [asset('a'), asset('b')]), work: { completed: 5, blocked: 0, dropped: 0 } } }));
    expect(clean.narration).not.toMatch(/but |still/);
  });
  it('flags frozen and unavailable overlays without hiding the stage', () => {
    const frozen = computeStory(input(timeline, 9, { run: { ...run, status: 'stopped' } }));
    expect(frozen.overlay).toBe('frozen');
    expect(glyphForStory(frozen)).toBe('frozen');
    const down = computeStory(input(timeline, 9, { run: { ...run, defenderKind: 'model', inferenceUnavailable: true } }));
    expect(down.overlay).toBe('unavailable');
    expect(down.stage).toBe('verifying');
    expect(down.narration).toMatch(/unavailable/);
    expect(computeStory(input(timeline, 9, { run: { ...run, inferenceUnavailable: true } })).overlay).toBeNull();
  });
});

describe('scope', () => {
  const hidden = [
    ev(10, 6, 'opposition_play', { cardId: 'spread', targetId: 'b' }),
    ev(11, 6, 'stress_applied', { targetId: 'b' }),
    ev(12, 6, 'opposition_effect', { targetId: 'b' }),
  ];
  it('observer-only events never change the defender story', () => {
    const base = computeStory(input(timeline, 6));
    const withHidden = computeStory(input([...hidden, ...timeline], 6));
    expect(withHidden).toEqual(base);
    expect(withHidden.observerNote).toBeNull();
    expect(computeStory(input(hidden, 6)).stage).toBe('normal');
    expect(computeStory(input(hidden, 6)).affected).toEqual([]);
  });
  it('in the observer view they only add a clearly marked note, never the stage', () => {
    const observer = computeStory(input([...hidden, ...timeline], 6, { run: { ...run, view: 'observer' } }));
    const defender = computeStory(input([...hidden, ...timeline], 6));
    expect(observer.observerNote).toMatch(/^Observer only:/);
    expect({ ...observer, observerNote: null }).toEqual(defender);
  });
});

describe('district health counts', () => {
  const asset = (id: string, over: Record<string, unknown> = {}) => ({ id, integrity: 100, availability: 100, ...over });
  it('counts only assets that are damaged now as affected; controls and recoveries are separate', () => {
    const assets = [asset('a', { integrity: 70 }), asset('b', { suspended: true }), asset('c'), asset('d', { availability: 89 })];
    expect(districtHealth(assets, new Set(['a', 'b', 'c']))).toEqual({ affected: 2, controlled: 1, recovered: 1, total: 4 });
  });
  it('reports no affected assets once everything has recovered, even if touched earlier', () => {
    const assets = [asset('a'), asset('b', { restricted: true })];
    expect(districtHealth(assets, new Set(['a', 'b']))).toMatchObject({ affected: 0, controlled: 1, recovered: 1 });
  });
});
