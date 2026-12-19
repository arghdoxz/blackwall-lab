import { describe, expect, it } from 'vitest';
import type { OrgSummary, RunView, Snapshot, TimelineEvent } from '../src/api';
import { edgeKey, makeLayout, projectScene } from '../src/cinematic/projection';

const makeAsset = (id: string, deptId: string): Snapshot['assets'][number] => ({
  id, deptId, label: id, kind: 'service', integrity: 100, availability: 100,
  restricted: false, quarantined: false, suspended: false,
});
const snapshot: Snapshot = {
  tick: 3, assets: [makeAsset('a', 'one'), makeAsset('b', 'two')], staffOnShift: ['person'],
  graph: [{ id: 'a', upstream: ['b', 'hidden'], downstream: [], status: 'ok', cause: null }],
  traffic: { a: 4, b: 8 }, budgetRemaining: 10, work: { completed: 1, dropped: 0, blocked: 0 }, adaptationVerified: false,
};
const org: OrgSummary = {
  name: 'Test', kind: 'curated', template: 'test', orgHash: 'test-org',
  departments: [{ id: 'one', name: 'Finance' }, { id: 'two', name: 'Operations' }],
  staff: [{ id: 'person', name: 'Person', role: 'Analyst', deptId: 'one', shift: { start: 0, end: 9 }, onShift: true }],
  jobs: [{ id: 'job', name: 'Sync', ownerId: 'person', deps: ['b', 'hidden'], period: 2, offset: 0, due: false, completed: false, blocked: false }],
  counts: { departments: 2, assets: 2, staff: 1, jobs: 1, edges: 1 },
};
const run = {
  org, graph: snapshot.graph, view: 'defender', defenderKind: 'model', status: 'running', snapshots: [snapshot], events: [],
} as unknown as RunView;

const event = (seq: number, tick: number, type: string, data: Record<string, unknown> = {}): TimelineEvent => ({
  seq, tick, type, data,
});
const render = (patch: Partial<RunView> = {}, options: Partial<Parameters<typeof projectScene>[0]> = {}) =>
  projectScene({ run: { ...run, ...patch }, snapshot, layout: makeLayout(run, snapshot), selected: null, live: false, ...options });

describe('cinematic projection', () => {
  it('places up to 1,000 assets deterministically and retains visible dependency IDs', () => {
    const assets = Array.from({ length: 1000 }, (_, i) => makeAsset(`asset-${i}`, i % 2 ? 'one' : 'two'));
    const layout = makeLayout(run, { ...snapshot, assets });
    expect(layout).toEqual(makeLayout(run, { ...snapshot, tick: 4, assets: assets.toReversed() }));
    expect(new Set(layout.assets.map(({ x, z }) => `${x},${z}`)).size).toBe(1000);
    expect(makeLayout(run, snapshot).edges).toEqual([{ from: 'a', to: 'b' }]);
    expect(render().edges.get(edgeKey('a', 'b'))).toBe('active');
    expect(render({}, { snapshot: { ...snapshot, assets: [snapshot.assets[0]!, { ...snapshot.assets[1]!, quarantined: true }] } }).edges.get(edgeKey('a', 'b'))).toBe('interrupted');
  });

  it('uses historical work and excludes privileged or future events and unavailable asset IDs', () => {
    const privileged = event(1, 3, 'opposition_play', { targetId: 'b', cardId: 'transfer_spike' });
    const future = event(2, 4, 'restore_completed', { targetId: 'b' });
    const completed = event(3, 3, 'job_completed', { jobId: 'job' });
    const frame = render({ events: [privileged, future, completed], defenderDecisionInFlight: true }, { selected: 'hidden', event: privileged });
    expect(frame).toMatchObject({ selected: null, guardian: { state: 'monitoring' }, incidents: [], staff: [{ id: 'person', target: 'b' }] });
    expect(render({ view: 'observer', events: [privileged] }).incidents).toEqual([
      { target: 'b', kind: 'transfer', label: 'transfer spike', privileged: true },
    ]);
    expect(render({ defenderDecisionInFlight: true }, { live: true }).guardian.state).toBe('waiting');
  });

  it('shows a failed response, authoritative adaptation, and recovery as distinct beats', () => {
    const failed = event(1, 3, 'verification_failed', { targetId: 'b', action: 'restrict' });
    const passed = event(2, 3, 'verification_passed', { targetId: 'b', action: 'suspend' });
    const restored = event(3, 3, 'restore_completed', { targetId: 'b' });
    expect(render({ events: [failed] }).guardian.state).toBe('unsuccessful');
    expect(render({ events: [passed] }, { snapshot: { ...snapshot, adaptationVerified: true }, before: { ...snapshot, tick: 2 } }).guardian.state).toBe('adaptation');
    expect(render({ events: [restored] }).guardian.state).toBe('recovery');
    expect(render({ inferenceUnavailable: true }, { live: true }).guardian.state).toBe('unavailable');
    expect(render({ status: 'stopped', inferenceUnavailable: true }, { live: true }).guardian.label).toBe('Run frozen');
  });
});
