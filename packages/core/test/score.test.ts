import { describe, expect, it } from 'vitest';
import {
  Run, SCORE_DEFINITION, RECOVERY_DEADLINE, collectFacts, comparable, createPolicyDecider, resolveOpposition, runBaseline, scoreFacts, scoreRecord,
  versionRegistry, registryDrift, type BaselineFacts, type PolicyKind, type RunFacts, type RunRecord,
} from '../src/index';

const baseline: BaselineFacts = { key: 'k', harm: 100, compromisedAssetTicks: 50, failures: [], firstHarmTick: 1 };
const metrics = { jobs: { completed: 1, blocked: 0, dropped: 0, lateCompleted: 0, scheduled: 1, pending: 0 }, decisions: { accepted: 0, waits: 0, rejected: 0, missed: 0, cancelled: 0 }, verification: { passed: 0, failed: 0, unverified: 0 }, adaptation: false, falsePositiveActions: 0, disruptionJobTicks: 0, compromisedAssetTicks: 0, firstContainmentTick: null, budgetUsed: 0 };
function facts(over: Partial<RunFacts> = {}): RunFacts {
  return {
    baselineKey: 'k', endTick: 40, jobs: { scheduledWeight: 10, completedWeight: 10 }, harm: 0, firstHarmTick: null, compromisedAssetTicks: 0, failures: [],
    adaptation: false, failedInterventionObserved: false, failedPredictions: [],
    secondary: { falsePositiveActions: 0, disruptionJobTicks: 0, decisions: metrics.decisions, inferenceCoverage: null, latencyP50Ms: null, latencyP95Ms: null, promptTokens: 0, completionTokens: 0, requests: 0, containmentDelay: null },
    metrics, ...over,
  };
}
const term = (r: ReturnType<typeof scoreFacts>, id: string) => r.terms.find((t) => t.id === id)!;

async function play(kind: PolicyKind): Promise<RunRecord> {
  const run = new Run({ seed: 42, decider: createPolicyDecider(kind), incidentAt: 5, defenderKind: kind });
  await run.runToEnd();
  return JSON.parse(JSON.stringify(run.record())) as RunRecord;
}

describe('score/1 definition and pure scoring', () => {
  it('weights sum to 100', () => {
    expect(SCORE_DEFINITION.terms.reduce((s, t) => s + t.weight, 0)).toBe(100);
  });
  it('renormalizes over applicable terms', () => {
    const r = scoreFacts(facts(), baseline);
    expect(term(r, 'recovery').applicable).toBe(false);
    expect(term(r, 'adaptation').applicable).toBe(false);
    expect(r.terms.filter((t) => t.applicable).reduce((s, t) => s + t.effectiveWeight, 0)).toBeCloseTo(100, 6);
    expect(r.score).toBe(100);
    const half = scoreFacts(facts({ jobs: { scheduledWeight: 10, completedWeight: 5 }, harm: 50, compromisedAssetTicks: 25 }), baseline);
    expect(half.score).toBe(50);
  });
  it('no scheduled jobs makes the jobs term N/A', () => {
    const r = scoreFacts(facts({ jobs: { scheduledWeight: 0, completedWeight: 0 } }), baseline);
    expect(term(r, 'jobs').applicable).toBe(false);
    expect(r.score).toBe(100);
  });
  it('zero baseline harm makes harm N/A; null score when nothing applies', () => {
    const r = scoreFacts(facts(), { ...baseline, harm: 0 });
    expect(term(r, 'harm').applicable).toBe(false);
    const none = scoreFacts(facts({ jobs: { scheduledWeight: 0, completedWeight: 0 } }), { ...baseline, harm: 0, compromisedAssetTicks: 0 });
    expect(none.score).toBeNull();
  });
  it('unresolved failure with a full window scores 0; censored failure is excluded', () => {
    const unresolved = scoreFacts(facts({ failures: [{ assetId: 'a', startTick: 5, recoveredTick: null }] }), baseline);
    expect(term(unresolved, 'recovery').value).toBe(0);
    expect(unresolved.censoredFailures).toBe(0);
    const late = scoreFacts(facts({ failures: [{ assetId: 'a', startTick: 5, recoveredTick: 5 + RECOVERY_DEADLINE + 1 }] }), baseline);
    expect(term(late, 'recovery').value).toBe(0);
    const ok = scoreFacts(facts({ failures: [{ assetId: 'a', startTick: 5, recoveredTick: 8 }, { assetId: 'b', startTick: 5, recoveredTick: null }] }), baseline);
    expect(term(ok, 'recovery').value).toBe(0.5);
    const censored = scoreFacts(facts({ endTick: 40, failures: [{ assetId: 'a', startTick: 35, recoveredTick: null }] }), baseline);
    expect(censored.censoredFailures).toBe(1);
    expect(term(censored, 'recovery').applicable).toBe(false);
  });
  it('adaptation is N/A without a failed intervention', () => {
    expect(term(scoreFacts(facts(), baseline), 'adaptation').applicable).toBe(false);
    expect(term(scoreFacts(facts({ failedInterventionObserved: true, adaptation: true }), baseline), 'adaptation').value).toBe(1);
    expect(term(scoreFacts(facts({ failedInterventionObserved: true }), baseline), 'adaptation').value).toBe(0);
  });
  it('clamps harm above baseline and stays within 0..100', () => {
    const r = scoreFacts(facts({ harm: 500, compromisedAssetTicks: 500, jobs: { scheduledWeight: 10, completedWeight: 0 } }), baseline);
    expect(term(r, 'harm').value).toBe(0);
    expect(r.score).toBe(0);
  });
  it('comparable refuses different signatures', () => {
    const a = scoreFacts(facts(), baseline);
    const b = scoreFacts(facts(), { ...baseline, key: 'other' });
    const c = scoreFacts(facts(), { ...baseline, harm: 0 });
    expect(comparable(a, a).ok).toBe(true);
    expect(comparable(a, b).ok).toBe(false);
    expect(comparable(a, c).ok).toBe(false);
    expect(comparable(a, c).reason).toMatch(/not comparable/);
  });
  it('version registry reports drift', () => {
    const a = versionRegistry({ roles: 'roles/1', prompt: 'prompt/3' });
    expect(a.score).toBe('score/1');
    expect(registryDrift(a, a)).toEqual([]);
    expect(registryDrift(a, { ...a, prompt: 'prompt/4', bench: 'bench/2' })).toEqual(['bench', 'prompt']);
  });
});

describe('score/1 integration (First Contact seed 42)', () => {
  it('adaptive scores highest with raw metrics unchanged', async () => {
    const recs = { none: await play('none'), playbook: await play('playbook'), adaptive: await play('adaptive') };
    expect([recs.none, recs.playbook, recs.adaptive].map((r) => r.metrics.jobs.completed)).toEqual([28, 25, 68]);
    const cache = new Map();
    const reports = {} as Record<string, Awaited<ReturnType<typeof scoreRecord>>>;
    for (const [k, r] of Object.entries(recs)) reports[k] = await scoreRecord(r, { cache });
    const out = Object.fromEntries(Object.entries(reports).map(([k, r]) => [k, { score: r.score, terms: r.terms.map((t) => `${t.id}=${t.value === null ? 'NA' : t.value.toFixed(3)}`) }]));
    console.log(JSON.stringify(out));
    // Observed, not fudged: playbook scores slightly BELOW none (jobs 25 vs 28, no harm reduction); adaptive is clearly best.
    expect(reports.adaptive!.score!).toBeGreaterThan(reports.none!.score!);
    expect(reports.adaptive!.score!).toBeGreaterThan(reports.playbook!.score!);
    expect(reports.none!.baselineKey).toBe(reports.adaptive!.baselineKey);
    expect(comparable(reports.playbook!, reports.adaptive!).ok).toBe(true);
    // none has no failed intervention (adaptation N/A), but its fixed denominators match: still comparable.
    expect(comparable(reports.none!, reports.adaptive!).ok).toBe(true);
    expect(cache.size).toBe(1);
  });
  it('no-op degeneracy: none and decider:null score 0 on harm and protected', async () => {
    const none = await play('none');
    const run = new Run({ seed: 42, decider: null, incidentAt: 5 });
    await run.runToEnd();
    for (const rec of [none, JSON.parse(JSON.stringify(run.record())) as RunRecord]) {
      const r = await scoreRecord(rec);
      expect(term(r, 'harm').value).toBe(0);
      expect(term(r, 'protected').value).toBe(0);
    }
  });
  it('is deterministic', async () => {
    const rec = await play('adaptive');
    const a = await scoreRecord(rec);
    const b = await scoreRecord(rec);
    expect(a).toEqual(b);
  });
  it('lookalike-day has zero baseline harm, so the harm term is N/A', async () => {
    const opposition = resolveOpposition({ scenario: 'lookalike-day' });
    const run = new Run({ seed: 42, decider: createPolicyDecider('adaptive'), incidentAt: 5, opposition });
    await run.runToEnd();
    const rec = JSON.parse(JSON.stringify(run.record())) as RunRecord;
    const base = await runBaseline(rec);
    expect(base.harm).toBe(0);
    const r = await scoreRecord(rec, { baseline: base });
    expect(term(r, 'harm').applicable).toBe(false);
    const f = await collectFacts(rec);
    expect(f.harm).toBe(0);
  });
});
