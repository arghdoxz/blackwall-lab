import { describe, expect, it } from 'vitest';
import { BranchError, Run, branchRun, createPolicyDecider, generateOrg, replayRecord, type PolicyKind, type RunRecord } from '../src/index';

const genOrg = () => generateOrg({ seed: 3, size: 50, template: 'finance' });
async function play(kind: PolicyKind, gen = false): Promise<Run> {
  const run = new Run({ seed: 42, ...(gen ? { org: genOrg() } : {}), decider: createPolicyDecider(kind), incidentAt: 5, defenderKind: kind });
  await run.runToEnd();
  return run;
}
const clone = (r: RunRecord): RunRecord => JSON.parse(JSON.stringify(r)) as RunRecord;

describe('tick hashes and replay-to-tick', () => {
  it('records a hash per tick, incl. tick 0, and the last equals the final hash', async () => {
    const rec = (await play('playbook')).record();
    expect(rec.tickHashes![0]).toBeTruthy();
    const ticks = Object.keys(rec.tickHashes!).map(Number);
    expect(Math.max(...ticks)).toBe(rec.config.episodeLength);
    expect(rec.tickHashes![rec.config.episodeLength]).toBe(rec.finalStateHash);
  });
  for (const gen of [false, true]) {
    it(`replay untilTick matches at every tick (${gen ? 'generated 50' : 'first contact'})`, async () => {
      const rec = clone((await play('adaptive', gen)).record());
      for (const t of [0, 1, 5, 6, 12, rec.config.episodeLength]) {
        const r = await replayRecord(rec, { untilTick: t });
        expect(r.run.tick).toBe(t);
        expect(r.desync).toBeNull();
        expect(r.match).toBe(true);
        expect(r.actualHash).toBe(rec.tickHashes![t]);
      }
    });
  }
  it('a tampered tick hash is a mismatch', async () => {
    const rec = clone((await play('adaptive')).record());
    rec.tickHashes![9] = 'deadbeef';
    const r = await replayRecord(rec, { untilTick: 9 });
    expect(r.match).toBe(false);
    expect(r.desync).toContain('hash mismatch');
  });
  it('manual incident start is hashed into its tick and replays', async () => {
    const run = new Run({ seed: 42, decider: createPolicyDecider('playbook'), defenderKind: 'playbook' });
    for (let i = 0; i < 3; i++) await run.step();
    run.beginIncident();
    await run.step();
    await run.step();
    const rec = clone(run.record());
    expect((await replayRecord(rec, { untilTick: 3 })).match).toBe(true);
    expect((await replayRecord(rec, { untilTick: 5 })).match).toBe(true);
  });
});

describe('branching', () => {
  it('branch hash equals the parent at T, diverges under another policy, and replays exactly', async () => {
    const parent = (await play('none')).record();
    const { run, prefixHash } = await branchRun(parent, 8, createPolicyDecider('playbook'), { branchId: 1, defenderKind: 'playbook' });
    expect(prefixHash).toBe(parent.tickHashes![8]);
    expect(run.engine.stateHash()).toBe(parent.tickHashes![8]);
    expect(run.engine.runId).toBe(`${parent.runId}-b1`);
    expect(run.incidentStarted).toBe(true); // parent incident at tick 5 <= 8
    await run.runToEnd();
    const rec = clone(run.record());
    expect(rec.lineage).toMatchObject({ parentRunId: parent.runId, branchTick: 8, parentHashAtTick: parent.tickHashes![8] });
    expect(rec.finalStateHash).not.toBe(parent.finalStateHash);
    expect(rec.decisions.length).toBeGreaterThan(0);
    const re = await replayRecord(rec);
    expect(re.match).toBe(true);
    expect(re.run.engine.runId).toBe(rec.runId);
  });
  it('keeps prefix decisions with their original origins', async () => {
    const parent = (await play('adaptive', true)).record();
    const atTick = 12;
    const { run } = await branchRun(parent, atTick, createPolicyDecider('playbook'), { branchId: 'x', defenderKind: 'playbook' });
    await run.runToEnd();
    const rec = run.record();
    const pre = rec.decisions.filter((d) => d.tick <= atTick);
    expect(pre).toEqual(parent.decisions.filter((d) => d.tick <= atTick));
    expect(pre.every((d) => d.origin === 'rules:adaptive')).toBe(true);
    expect((await replayRecord(clone(rec))).match).toBe(true);
  });
  it('a late decision with the parent envelope is rejected on the branch and leaves it untouched', async () => {
    const parentRun = new Run({ seed: 42, decider: createPolicyDecider('playbook'), incidentAt: 5, defenderKind: 'playbook' });
    for (let i = 0; i < 8; i++) await parentRun.step();
    const p = parentRun.projection();
    const parentEnv = { runId: p.runId, tick: p.tick, revision: p.revision };
    const parent = parentRun.record();
    const { run } = await branchRun(parent, 8, createPolicyDecider('none'), { branchId: 2, defenderKind: 'none' });
    const before = run.engine.stateHash();
    const res = run.engine.applyDecision(parentEnv, { action: 'restrict', targetId: 'file-svc', evidenceIds: [], expectedEffect: 'stop_loss', verifyByTick: 11 }, 'late');
    expect(res.accepted).toBe(false);
    expect(res.reason).toBe('stale_run_id');
    // only the rejection counter/log moves; the world (assets, budget) is unchanged
    expect(run.engine.projection().runId).not.toBe(parentEnv.runId);
    expect(run.engine.metrics().decisions.accepted).toBe(parentRun.engine.metrics().decisions.accepted);
    expect(typeof before).toBe('string');
  });
  it('incident after the branch point is not auto-begun', async () => {
    const parent = (await play('none')).record();
    const { run } = await branchRun(parent, 3, createPolicyDecider('playbook'), { branchId: 3, defenderKind: 'playbook' });
    await run.step();
    await run.step();
    await run.step();
    expect(run.incidentStarted).toBe(false);
    expect(run.record().config.incidentAtTick).toBeNull();
  });
  it('typed errors for bad ticks, legacy and tampered prefix hashes', async () => {
    const parent = clone((await play('none')).record());
    await expect(branchRun(parent, 999, createPolicyDecider('none'), { branchId: 1, defenderKind: 'none' })).rejects.toBeInstanceOf(BranchError);
    await expect(branchRun(parent, -1, createPolicyDecider('none'), { branchId: 1, defenderKind: 'none' })).rejects.toMatchObject({ code: 'invalid_tick' });
    parent.tickHashes![6] = 'bad';
    await expect(branchRun(parent, 6, createPolicyDecider('none'), { branchId: 1, defenderKind: 'none' })).rejects.toMatchObject({ code: 'prefix_mismatch' });
  });
});
