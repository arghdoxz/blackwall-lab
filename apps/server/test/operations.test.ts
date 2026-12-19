import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { ACTION_EFFECTS, Run, branchRun, createPolicyDecider, generateOrg, harnessSchema, replayRecord, type Decider } from '@blackwall/core';
import { createHarness, ProviderScheduler } from '@blackwall/providers';
import { validateImport } from '../src/importer';
import { ManagedRun } from '../src/runs';

const playbook = () => createPolicyDecider('playbook');
const envelope = (run: Run) => {
  const { runId, tick, revision } = run.roleProjection();
  return { runId, tick, revision };
};

function slowly(answered: () => void, received: (hint: unknown) => void = () => {}): Decider {
  return {
    origin: 'test:slow', source: 'mock',
    async decide(projection, signal) {
      received(projection.operatorHint);
      await delay(150); // deliberately ignore cancellation
      answered();
      return playbook().decide(projection, signal);
    },
  };
}

describe('Phase 05 operations', () => {
  it('discards a late defender result and replays the deadline miss', async () => {
    let late = false;
    const run = new Run({ seed: 42, incidentAt: 5, decider: slowly(() => { late = true; }) });
    for (let i = 0; i < 5; i++) await run.step();
    const result = await run.step(20);
    expect(result.outcome).toBe('missed');
    expect(run.record().decisions.at(-1)?.reason).toMatch(/^deadline_miss:/);
    expect(late).toBe(false);
    await run.step(20);
    const hash = run.record().finalStateHash;
    const child = await branchRun(run.record(), 7, playbook(), { branchId: 'deadline', defenderKind: 'playbook' });
    await delay(170);
    expect(late).toBe(true);
    expect(run.record().finalStateHash).toBe(hash);
    expect(child.run.record().finalStateHash).toBe(hash);
    expect((await replayRecord(run.record(), { untilTick: 7 })).match).toBe(true);
  });

  it('records replayable operator actions and keeps the parent prefix intact', async () => {
    const run = new Run({ seed: 42, incidentAt: 5, decider: playbook(), defenderKind: 'playbook' });
    for (let i = 0; i < 6; i++) await run.step();
    const env = envelope(run);
    const operation = { kind: 'action', decision: { action: 'inspect', targetId: 'file-svc', evidenceIds: [], expectedEffect: ACTION_EFFECTS.inspect, verifyByTick: run.roleProjection().minVerifyByTick.inspect } } as const;
    const decision = { ...operation.decision, evidenceIds: [] };
    expect(run.applyOperatorOperation({ ...env, tick: 5 }, { kind: 'action', decision }).reason).toBe('stale_operator_state');
    expect(run.applyOperatorOperation(env, { kind: 'action', decision }).accepted).toBe(true);
    expect(run.assisted).toBe(true);
    expect(run.events.some((event) => event.origin === 'operator' && event.type === 'decision_accepted')).toBe(true);
    const initial = await branchRun(run.record(), 5, playbook(), { branchId: 'before', defenderKind: 'playbook' });
    expect(initial.run.assisted).toBe(false);
    const fork = await branchRun(run.record(), 6, playbook(), { branchId: 'after', defenderKind: 'playbook' });
    expect(fork.run.assisted).toBe(true);
    const record = run.record();
    expect((await validateImport(record)).tick).toBe(6);
    await run.runToEnd();
    expect((await replayRecord(run.record())).match).toBe(true);
    expect((await validateImport(run.record())).tick).toBe(40);
  });

  it('scopes operator hints, delivers the hint once and keeps it with a saved prefix', async () => {
    const hints: unknown[] = [];
    const run = new Run({ seed: 42, incidentAt: 5, decider: slowly(() => {}, (hint) => hints.push(hint)) });
    for (let i = 0; i < 6; i++) await run.step();
    const hint = { topic: 'check-recovery', targetId: 'file-svc' } as const;
    expect(run.applyOperatorOperation(envelope(run), { kind: 'hint', hint: { ...hint, targetId: 'private-asset' } }).reason).toBe('hint_target_not_visible');
    expect(run.applyOperatorOperation(envelope(run), { kind: 'hint', hint }).accepted).toBe(true);
    const { run: restored } = await replayRecord(run.record(), { untilTick: 6 });
    expect(restored.pendingHint).toEqual(hint);
    await run.step();
    await run.step();
    expect(hints.filter(Boolean)).toEqual([hint]);
    expect((await validateImport(run.record())).tick).toBe(8);
  });

  it('lets the hybrid rules act during an outage and records decisions that required the model as misses', async () => {
    const config = harnessSchema.parse({});
    const { decider } = createHarness({ config, kind: 'hybrid', providers: new Map(), scheduler: new ProviderScheduler() });
    const run = new Run({ seed: 42, incidentAt: 5, decider, defenderKind: 'hybrid', harness: config });
    run.setInferenceUnavailable(true);
    await run.runToEnd();
    const record = run.record();
    expect(record.config.outageUsed).toBe(true);
    expect(record.decisions.some((entry) => entry.status === 'accepted' && entry.origin === 'rules:adaptive')).toBe(true);
    expect(record.decisions.some((entry) => entry.reason?.startsWith('simulated_outage:'))).toBe(true);
    expect((await validateImport(record)).tick).toBe(40);
  });

  it('only serves observed snapshots and parks a paused clock at a tick boundary', async () => {
    const run = new ManagedRun('ops', 42, 'playbook', 'rules', playbook(), null, { clock: { mode: 'turn', speed: 4 } });
    run.startPlayback();
    await delay(55);
    run.pause();
    await delay(250);
    expect(run.activity).toBe('idle');
    expect(run.run.tick).toBe(1);
    const def = run.snapshotAt('defender', 0)!;
    const obs = run.snapshotAt('observer', 0)!;
    expect(def.graph.length).toBe(def.assets.length);
    expect(def.stateHash).toBeUndefined();
    expect(obs.stateHash).toBeDefined();
    expect(def.assets.find((asset) => asset.id === 'file-svc')?.deptId).toBe('operations');
  });

  it.each([12, 50, 200, 1000])('builds scoped graph snapshots for a %i-asset organization', (size) => {
    const org = generateOrg({ seed: 7, size, template: 'finance' });
    const managed = new ManagedRun('generated', 42, 'playbook', 'rules', playbook(), null, { org });
    const snapshot = managed.snapshotAt('defender', 0)!;
    const ids = new Set(snapshot.assets.map((asset) => asset.id));
    expect(snapshot.assets).toHaveLength(size);
    expect(snapshot.graph).toHaveLength(size);
    expect(snapshot.graph.every((node) => node.upstream.every((id) => ids.has(id)))).toBe(true);
    expect(snapshot).not.toHaveProperty('stateHash');
    expect(snapshot).not.toHaveProperty('opposition');
  });
});
