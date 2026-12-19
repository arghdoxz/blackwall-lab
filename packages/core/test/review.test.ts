import { describe, expect, it } from 'vitest';
import {
  BranchError, ORG_TEMPLATES, Run, branchRun, createPolicyDecider, generateOrg, replayRecord, validateOrg,
  type Decider, type Decision, type DefenderProjection, type DecisionResult, type RunRecord,
} from '../src/index';

const clone = (r: RunRecord): RunRecord => JSON.parse(JSON.stringify(r)) as RunRecord;
const waitDecision = (p: DefenderProjection): Decision => ({ action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: p.tick + 1 });

/** Alternates miss / success on every call. */
function flaky(): Decider {
  let calls = 0;
  return {
    origin: 'model:flaky', source: 'live',
    decide(p: DefenderProjection): DecisionResult {
      calls++;
      if (calls % 2 === 1) return { ok: false, error: { code: 'timeout', message: 'simulated timeout' }, latencyMs: 1, attempts: 1 };
      return { ok: true, decision: waitDecision(p), latencyMs: 1, attempts: 1 };
    },
  };
}

describe('review fixes (core)', () => {
  it('miss -> retry -> manual Begin Incident at the same tick replays and branches at every tick', async () => {
    const org = generateOrg({ seed: 7, size: 50, template: 'finance' });
    let sawMissRetryAtBegin = false;
    const m0 = org.maintenance[0]!.start;
    for (let beginAt = Math.max(1, m0 - 2); beginAt <= m0 + 4; beginAt++) {
      const run = new Run({ seed: 7, org, decider: flaky(), incidentAt: null, episodeLength: 30 });
      let begun = false;
      while (!run.isComplete) {
        const s = await run.step();
        if (s.outcome === 'missed') await run.retryDecision();
        if (!begun && run.tick === beginAt) {
          const atTick = run.record().decisions.filter((d) => d.tick === beginAt);
          if (atTick.some((d) => d.status === 'missed') && atTick.some((d) => d.status === 'accepted')) sawMissRetryAtBegin = true;
          run.beginIncident();
          begun = true;
        }
      }
      const rec = run.record();
      const rep = await replayRecord(clone(rec));
      expect(rep.match, `replay begin@${beginAt}: ${rep.desync}`).toBe(true);
      expect(rep.leftover).toBe(0);
      for (let t = 0; t <= run.tick; t++) {
        await expect(branchRun(clone(rec), t, createPolicyDecider('playbook'), { branchId: `x${t}`, defenderKind: 'playbook' })).resolves.toBeTruthy();
      }
    }
    expect(sawMissRetryAtBegin).toBe(true);
  });

  it('replayRecord reports unconsumed recorded decisions and fails the match', async () => {
    const run = new Run({ seed: 42, decider: createPolicyDecider('playbook'), incidentAt: 5, episodeLength: 20 });
    await run.runToEnd();
    const rec = clone(run.record());
    expect((await replayRecord(clone(rec))).leftover).toBe(0);
    rec.decisions.push({ tick: 19, revision: 1, origin: 'model:evil', status: 'accepted', candidate: waitDecision({ tick: 19 } as DefenderProjection), latencyMs: 0, attempts: 0 });
    const res = await replayRecord(rec);
    expect(res.leftover).toBeGreaterThan(0);
    expect(res.match).toBe(false);
  });

  it('null decider -> playbook handoff replays; branchRun rejects a null decider', async () => {
    const run = new Run({ seed: 3, decider: null, incidentAt: 2 });
    for (let i = 0; i < 5; i++) await run.step();
    run.handoff(createPolicyDecider('playbook'), 'playbook');
    await run.runToEnd();
    const rec = run.record();
    expect(rec.deciderFromTick).toBe(5);
    const rep = await replayRecord(clone(rec));
    expect(rep.match, rep.desync ?? '').toBe(true);
    await expect(branchRun(clone(rec), 8, null as unknown as Decider, { branchId: 1, defenderKind: 'none' })).rejects.toMatchObject({ code: 'null_decider' });
    await expect(branchRun(clone(rec), 8, null as unknown as Decider, { branchId: 1, defenderKind: 'none' })).rejects.toBeInstanceOf(BranchError);
  });

  it('hidden truth is seeded: carriers, targets and benign workstation vary across seeds; every org validates', () => {
    const carriers = new Set<string>(), targets = new Set<string>(), benign = new Set<string>(), decoys = new Set<string>();
    for (let seed = 0; seed < 20; seed++) {
      const org = generateOrg({ seed, size: 50, template: ORG_TEMPLATES[seed % ORG_TEMPLATES.length]! });
      expect(validateOrg(JSON.parse(JSON.stringify(org))).ok).toBe(true);
      expect(org.binding.primary.carrierId).not.toBe(org.binding.secondary.carrierId);
      carriers.add(org.binding.primary.carrierId);
      targets.add(org.binding.primary.targetId);
      benign.add(org.binding.benign.targetId);
      decoys.add(org.binding.decoySessionId);
    }
    expect(carriers.size).toBeGreaterThanOrEqual(3);
    expect(targets.size).toBeGreaterThanOrEqual(2);
    expect(benign.size).toBeGreaterThanOrEqual(2);
    expect(decoys.size).toBeGreaterThanOrEqual(3);
    for (const size of [12, 13, 200, 1000]) for (const seed of [1, 2, 3]) {
      expect(validateOrg(JSON.parse(JSON.stringify(generateOrg({ seed, size, template: 'software' })))).ok).toBe(true);
    }
  });

  it('shifts are cyclic: an 80-tick generated run still completes off-shift jobs after tick 40', async () => {
    const org = generateOrg({ seed: 4, size: 50, template: 'healthcare-admin' });
    const run = new Run({ seed: 1, org, decider: createPolicyDecider('none'), incidentAt: null, episodeLength: 80 });
    await run.runToEnd();
    const rec = run.record();
    const shiftedOwners = new Set(org.staff.filter((s) => s.shift.end < 1e6).map((s) => s.id));
    const jobOwner = new Map(org.jobs.map((j) => [j.id, j.ownerId]));
    const late = rec.events.filter((e) => e.type === 'job_completed' && e.tick > 40 && shiftedOwners.has(jobOwner.get(String(e.data.jobId)) ?? ''));
    expect(late.length).toBeGreaterThan(0);
  });

  it('Run.canRetry reflects the retryable state', async () => {
    let ok = false;
    const run = new Run({ seed: 42, decider: { origin: 'm', source: 'x', decide: (p: DefenderProjection) => ok ? { ok: true, decision: waitDecision(p), latencyMs: 1, attempts: 1 } : ({ ok: false, error: { code: 'timeout', message: 't' }, latencyMs: 1, attempts: 1 }) }, incidentAt: 2, episodeLength: 20 });
    expect(run.canRetry).toBe(false);
    let s = await run.step();
    for (let i = 0; i < 30 && s.outcome !== 'missed'; i++) s = await run.step();
    expect(s.outcome).toBe('missed');
    expect(run.canRetry).toBe(true);
    ok = true;
    await run.retryDecision();
    expect(run.canRetry).toBe(false);
  });

  it('a loaded/replayed run keeps a miss at the current revision retryable', async () => {
    const run = new Run({ seed: 42, decider: { origin: 'm', source: 'x', decide: () => ({ ok: false, error: { code: 'timeout', message: 't' }, latencyMs: 1, attempts: 1 }) }, incidentAt: 2, episodeLength: 20 });
    let s = await run.step();
    for (let i = 0; i < 30 && s.outcome !== 'missed'; i++) s = await run.step();
    expect(s.outcome).toBe('missed');
    const rec = clone(run.record());
    const rep = await replayRecord(rec, { untilTick: rec.tickHashes ? Math.max(...Object.keys(rec.tickHashes).map(Number)) : undefined });
    expect(rep.match).toBe(true);
    rep.run.handoff(createPolicyDecider('playbook'), 'playbook');
    expect(rep.run.canRetry).toBe(true);
    const done = new Run({ seed: 1, decider: createPolicyDecider('playbook'), incidentAt: 5, episodeLength: 10 });
    await done.runToEnd();
    const rep2 = await replayRecord(clone(done.record()));
    rep2.run.handoff(createPolicyDecider('playbook'), 'playbook');
    expect(rep2.run.canRetry).toBe(false);
  });
});
