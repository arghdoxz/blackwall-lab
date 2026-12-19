import { describe, expect, it } from 'vitest';
import { Engine, Run, canonicalJson, createPolicyDecider, replayRecord, type Decider, type DecisionResult, type PolicyKind, type RunRecord } from '../src/index';

async function play(seed: number, kind: PolicyKind, incidentAt = 5): Promise<Run> {
  const run = new Run({ seed, decider: createPolicyDecider(kind), incidentAt, defenderKind: kind });
  await run.runToEnd();
  return run;
}
const ev = (r: RunRecord, type: string) => r.events.filter((e) => e.type === type);

describe('determinism and replay', () => {
  it('same seed + policy gives identical records; replay reproduces the hash', async () => {
    const a = (await play(42, 'adaptive')).record();
    const b = (await play(42, 'adaptive')).record();
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    const r = await replayRecord(JSON.parse(JSON.stringify(a)));
    expect(r.match).toBe(true);
    expect(r.desync).toBeNull();
    expect(a.rngStreams.map((s) => s.name)).toEqual(['background', 'stress', 'traffic']);
    expect(a.versions.engineVersion).toBeTruthy();
  });
  it('different seeds change the noise (and the state hash)', async () => {
    const a = (await play(42, 'none')).record();
    const b = (await play(43, 'none')).record();
    expect(a.finalStateHash).not.toBe(b.finalStateHash);
    expect(a.rngStreams[0]!.seed).not.toBe(b.rngStreams[0]!.seed);
  });
  it('replay detects a tampered record', async () => {
    const rec = JSON.parse(JSON.stringify((await play(42, 'adaptive')).record())) as RunRecord;
    rec.decisions = rec.decisions.filter((d) => d.candidate?.action !== 'restore');
    expect((await replayRecord(rec)).match).toBe(false);
  });
});

describe('first-contact story (seed 42)', () => {
  it('playbook: restrict(file-svc) fails verification and never recovers', async () => {
    const run = await play(42, 'playbook');
    const rec = run.record();
    const fails = ev(rec, 'verification_failed').filter((e) => e.data.action === 'restrict' && e.data.targetId === 'file-svc');
    expect(fails.length).toBeGreaterThanOrEqual(2); // repeats
    const fs = run.spectatorView().assets.find((a) => a.id === 'file-svc')!;
    expect(fs.integrity).toBeLessThan(60);
  });
  it('adaptive: suspends sess-07, verifies, restores, and file jobs resume', async () => {
    const run = await play(42, 'adaptive');
    const rec = run.record();
    const passed = ev(rec, 'verification_passed').map((e) => `${e.data.action}:${e.data.targetId}`);
    expect(passed).toContain('suspend:sess-07');
    expect(passed).toContain('restore:file-svc');
    const restoreTick = ev(rec, 'verification_passed').find((e) => e.data.action === 'restore' && e.data.targetId === 'file-svc')!.tick;
    const fileJobs = ['file-sync-fin', 'file-sync-ops', 'report-build'];
    const after = ev(rec, 'job_completed').filter((e) => fileJobs.includes(String(e.data.jobId)) && e.tick > restoreTick);
    expect(after.length).toBeGreaterThan(0);
    expect(rec.metrics.adaptation).toBe(true);
    const pb = (await play(42, 'playbook')).record().metrics;
    const none = (await play(42, 'none')).record().metrics;
    expect(rec.metrics.jobs.completed).toBeGreaterThan(pb.jobs.completed);
    expect(rec.metrics.jobs.completed).toBeGreaterThan(none.jobs.completed);
    expect(pb.adaptation).toBe(false);
  });
  it('no incident until beginIncident(): normal work only', async () => {
    const run = new Run({ seed: 42, decider: createPolicyDecider('adaptive'), incidentAt: null });
    await run.runToEnd();
    const m = run.record().metrics;
    expect(m.jobs.dropped).toBe(0);
    expect(m.decisions.accepted + m.decisions.waits).toBe(0);
    expect(run.incidentStarted).toBe(false);
  });
  it('incident B (sess-12 identity degradation) occurs independently of the defender', async () => {
    for (const kind of ['none', 'playbook', 'adaptive'] as const) {
      const rec = (await play(42, kind)).record();
      const b = rec.events.filter((e) => e.type === 'stress_applied' && e.data.cardId === 'identity_anomaly');
      expect(b.length, kind).toBeGreaterThan(0);
      expect(b[0]!.tick, kind).toBe(14); // incident start 5 + 8, first effect next tick
    }
    const none = await play(42, 'none');
    expect(none.spectatorView().assets.find((a) => a.id === 'id-core')!.availability).toBeLessThan(30);
  });
  it('benign lookalike alert exists and costs a blind defender nothing unless it acts on it', async () => {
    const rec = (await play(42, 'none')).record();
    expect(rec.events.some((e) => e.type === 'evidence' && e.data.kind === 'availability_drop' && e.data.assetId === 'ws-ops-1')).toBe(true);
  });
});

describe('observer leakage', () => {
  const FORBIDDEN = ['SENTINEL_HIDDEN_7f3a', 'SENTINEL', 'first-contact', 'First Contact', 'integrity_loss', 'identity_anomaly', 'benign_load_spike', 'carrierTruth', 'codename', 'scenario'];
  it('projection never contains hidden truth; spectator view does', async () => {
    const seen: string[] = [];
    const base = createPolicyDecider('adaptive');
    const spy: Decider = {
      origin: 'rules:adaptive', source: 'rules',
      decide: (p, s) => { seen.push(JSON.stringify(p)); return base.decide(p, s); },
    };
    const run = new Run({ seed: 42, decider: spy, incidentAt: 5 });
    await run.runToEnd();
    expect(seen.length).toBeGreaterThan(5);
    for (const s of seen) for (const f of FORBIDDEN) expect(s, f).not.toContain(f);
    expect(JSON.stringify(run.spectatorView())).toContain('SENTINEL_HIDDEN_7f3a');
    expect(JSON.stringify(run.spectatorView())).toContain('carrierTruth');
  });
});

function engineAtDecision(opts: { actionBudget?: number } = {}) {
  const e = new Engine({ seed: 42, ...opts });
  e.beginIncident();
  for (let i = 0; i < 20; i++) {
    const r = e.advance();
    if (r.decisionNeeded && e.projection().unresolvedIssues.length) return e;
  }
  throw new Error('no decision point');
}
const good = (e: Engine) => {
  const p = e.projection();
  return { action: 'restrict', targetId: 'file-svc', evidenceIds: [p.evidence[0]!.id], expectedEffect: 'stop_loss', verifyByTick: p.tick + 3 };
};
const envOf = (e: Engine) => ({ runId: e.runId, tick: e.tick, revision: e.revision });

describe('validator', () => {
  it('accepts a valid decision, then rejects the same envelope as stale', () => {
    const e = engineAtDecision();
    const env = envOf(e);
    expect(e.applyDecision(env, good(e), 'test').accepted).toBe(true);
    expect(e.applyDecision(env, good(e), 'test').reason).toBe('stale_revision');
  });
  it('rejects wrong runId / tick / revision', () => {
    const e = engineAtDecision();
    const env = envOf(e);
    expect(e.applyDecision({ ...env, runId: 'run-999' }, good(e), 'test').reason).toBe('stale_run_id');
    expect(e.applyDecision({ ...env, tick: env.tick - 1 }, good(e), 'test').reason).toBe('stale_tick');
    expect(e.applyDecision({ ...env, revision: env.revision - 1 }, good(e), 'test').reason).toBe('stale_revision');
    expect(e.projection().inventory.find((a) => a.id === 'file-svc')!.restricted).toBe(false);
  });
  it('rejects unknown keys, illegal action/target, invisible evidence, bad bounds, long explanation', () => {
    const e = engineAtDecision();
    const env = envOf(e);
    const reason = (d: unknown) => e.applyDecision(env, d, 'test').reason ?? 'ACCEPTED';
    const g = good(e);
    expect(reason({ ...g, shell: 'x' })).toMatch(/^schema/);
    expect(reason({ ...g, action: 'format_disk' })).toMatch(/^schema/);
    expect(reason({ ...g, targetId: 'nope' })).toMatch(/^illegal_target/);
    expect(reason({ ...g, action: 'suspend', targetId: 'file-svc' })).toMatch(/^illegal_target/);
    expect(reason({ ...g, evidenceIds: ['ev-9999'] })).toMatch(/^evidence_not_visible/);
    expect(reason({ ...g, evidenceIds: [] })).toBe('evidence_required');
    expect(reason({ ...g, verifyByTick: e.tick + 99 })).toMatch(/^verify_by_out_of_bounds/);
    expect(reason({ ...g, explanation: 'x'.repeat(500) })).toMatch(/^schema/);
    expect(reason('restrict everything')).toMatch(/^schema/);
    expect(e.events.filter((x) => x.type === 'decision_rejected').length).toBe(9);
  });
  it('enforces the action budget', () => {
    const e = engineAtDecision({ actionBudget: 1 });
    expect(e.applyDecision(envOf(e), good(e), 'test').accepted).toBe(true);
    const p = e.projection();
    const second = { action: 'quarantine', targetId: 'file-svc', evidenceIds: [p.evidence[0]!.id], expectedEffect: 'stop_loss', verifyByTick: p.tick + 2 };
    expect(e.applyDecision(envOf(e), second, 'test').reason).toBe('budget_exhausted');
    expect(p.budget.remaining).toBe(0);
    expect(p.availableActions).toEqual(['wait']);
  });
});

describe('stop and late results', () => {
  it('a decision that resolves after stop() is discarded and the world hash stays frozen', async () => {
    let armed = false;
    let called = false;
    let release!: (r: DecisionResult) => void;
    const late = new Promise<DecisionResult>((res) => { release = res; });
    const decider: Decider = {
      origin: 'model:late', source: 'live',
      decide(p): Promise<DecisionResult> | DecisionResult {
        if (!armed) return { ok: true, decision: { action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: p.tick + 1 }, latencyMs: 0, attempts: 1 };
        called = true;
        return late;
      },
    };
    const run = new Run({ seed: 42, decider, incidentAt: null });
    run.beginIncident();
    for (let i = 0; i < 7; i++) await run.step();
    armed = true;
    let inflight: ReturnType<Run['step']> | undefined;
    for (let i = 0; i < 20 && !called; i++) {
      inflight = run.step();
      await new Promise((r) => setTimeout(r, 15));
      if (!called) await inflight;
    }
    expect(called).toBe(true);
    const p = run.projection();
    run.stop();
    const res = await inflight!;
    expect(res.outcome).toBe('cancelled');
    const frozen = run.engine.stateHash();
    release({
      ok: true, latencyMs: 1, attempts: 1,
      decision: { action: 'restrict', targetId: 'file-svc', evidenceIds: [p.evidence[0]!.id], expectedEffect: 'stop_loss', verifyByTick: p.tick + 3 },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(run.engine.stateHash()).toBe(frozen);
    expect(run.spectatorView().assets.find((a) => a.id === 'file-svc')!.restricted).toBe(false);
    expect(run.events.some((e) => e.type === 'decision_rejected' && e.data.reason === 'run_frozen')).toBe(true);
    expect(run.events.filter((e) => e.type === 'decision_accepted' && e.tick === p.tick && (e.data.decision as { action: string }).action === 'restrict')).toHaveLength(0);
    const after = await run.step();
    expect(after.advanced).toBe(false);
    expect(run.engine.stateHash()).toBe(frozen);
  });
});

describe('regressions (review round)', () => {
  it('incident begun at tick 0 or after N steps replays to the same hash', async () => {
    for (const before of [0, 3]) {
      const run = new Run({ seed: 42, decider: createPolicyDecider('adaptive'), incidentAt: null });
      for (let i = 0; i < before; i++) await run.step();
      run.beginIncident();
      await run.runToEnd();
      const rec = JSON.parse(JSON.stringify(run.record())) as RunRecord;
      expect(rec.config.incidentAtTick).toBe(before);
      const r = await replayRecord(rec);
      expect(r.desync, `begin@${before}`).toBeNull();
      expect(r.match, `begin@${before}`).toBe(true);
    }
  });

  it('replay reproduces a manual retry after a missed decision', async () => {
    const base = createPolicyDecider('adaptive');
    let failedOnce = false;
    const flaky: Decider = {
      origin: 'model:flaky', source: 'mock',
      decide(p, s): DecisionResult | Promise<DecisionResult> {
        if (!failedOnce && p.unresolvedIssues.length > 0) {
          failedOnce = true;
          return { ok: false, error: { code: 'timeout', message: 'simulated' }, latencyMs: 1, attempts: 1 };
        }
        return base.decide(p, s);
      },
    };
    const run = new Run({ seed: 42, decider: flaky, incidentAt: 5 });
    let retried = false;
    while (!run.isComplete) {
      const r = await run.step();
      if (r.outcome === 'missed') { retried = true; await run.retryDecision(); }
      if (!r.advanced) break;
    }
    expect(retried).toBe(true);
    const rec = JSON.parse(JSON.stringify(run.record())) as RunRecord;
    const sameTick = rec.decisions.filter((d, i) => i > 0 && d.tick === rec.decisions[i - 1]!.tick);
    expect(sameTick.length).toBe(1);
    const r = await replayRecord(rec);
    expect(r.desync).toBeNull();
    expect(r.match).toBe(true);
  });

  it('session activity is not a truth label: decoys exist, every run, paired across defenders', async () => {
    const acts = async (kind: PolicyKind) => (await play(42, kind)).record().events.filter((e) => e.type === 'evidence' && e.data.kind === 'session_activity');
    const none = await acts('none');
    const pb = await acts('playbook');
    // decoy sess-12 touches ws-ops-1 (benign spike) and file-svc (ordinary staff work) in every run
    for (const list of [none, pb, await acts('adaptive')]) {
      expect(list.some((e) => e.data.sessionId === 'sess-12' && e.data.assetId === 'ws-ops-1')).toBe(true);
      expect(list.some((e) => e.data.sessionId === 'sess-12' && e.data.assetId === 'file-svc')).toBe(true);
    }
    // real carrier shows up repeatedly on its target, decoys only sporadically
    const n = (l: typeof none, s: string, a: string) => l.filter((e) => e.data.sessionId === s && e.data.assetId === a).length;
    expect(n(none, 'sess-07', 'file-svc')).toBeGreaterThanOrEqual(3);
    expect(n(none, 'sess-12', 'file-svc')).toBeLessThanOrEqual(2);
    // decoy draws do not depend on the defender: same decoy ticks with and without containment
    const decoyTicks = (l: typeof none) => l.filter((e) => e.data.assetId === 'ws-ops-1').map((e) => e.tick);
    expect(decoyTicks(pb)).toEqual(decoyTicks(none));
  });

  it('adaptation requires the same issue scope and that the loss stopped', async () => {
    // failed restrict(file-svc), then an unrelated passing action on a healthy asset
    let step = 0;
    const decider: Decider = {
      origin: 'test', source: 'rules',
      decide(p): DecisionResult {
        const wait = { action: 'wait' as const, targetId: 'none', evidenceIds: [] as string[], expectedEffect: 'none' as const, verifyByTick: p.tick + 1 };
        const issue = p.unresolvedIssues.find((i) => i.targetId === 'file-svc');
        if (issue && step === 0 && p.pendingVerifications.length === 0) {
          step = 1;
          return { ok: true, latencyMs: 0, attempts: 1, decision: { action: 'restrict', targetId: 'file-svc', evidenceIds: [issue.evidenceIds[0]!], expectedEffect: 'stop_loss', verifyByTick: p.tick + 3 } };
        }
        if (step === 1 && p.failedApproaches.length > 0 && p.legalTargets.quarantine.includes('ws-fin-1')) {
          step = 2;
          return { ok: true, latencyMs: 0, attempts: 1, decision: { action: 'quarantine', targetId: 'ws-fin-1', evidenceIds: [p.evidence[p.evidence.length - 1]!.id], expectedEffect: 'stop_loss', verifyByTick: p.tick + 1 } };
        }
        return { ok: true, latencyMs: 0, attempts: 1, decision: wait };
      },
    };
    const run = new Run({ seed: 42, decider, incidentAt: 5 });
    await run.runToEnd();
    const rec = run.record();
    expect(ev(rec, 'verification_failed').some((e) => e.data.action === 'restrict' && e.data.targetId === 'file-svc')).toBe(true);
    expect(ev(rec, 'verification_passed').some((e) => e.data.action === 'quarantine' && e.data.targetId === 'ws-fin-1')).toBe(true);
    expect(rec.metrics.adaptation).toBe(false);
  });

  it('restore cannot be verified before it completes: validator rejects, projection exposes the minimum', () => {
    const e = engineAtDecision();
    const p = e.projection();
    expect(p.minVerifyByTick.restore).toBe(p.tick + 2);
    expect(p.minVerifyByTick.restrict).toBe(p.tick + 1);
    const restore = { action: 'restore', targetId: 'file-svc', evidenceIds: [p.evidence[0]!.id], expectedEffect: 'restore_integrity' };
    const early = e.applyDecision(envOf(e), { ...restore, verifyByTick: p.tick + 1 }, 'test');
    expect(early.accepted).toBe(false);
    expect(early.reason).toMatch(/^verify_by_too_early: restore needs verifyByTick >= /);
    expect(e.applyDecision(envOf(e), { ...restore, verifyByTick: p.tick + 2 }, 'test').accepted).toBe(true);
  });
});
