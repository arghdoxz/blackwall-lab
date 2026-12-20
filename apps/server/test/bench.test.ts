import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex, versionRegistry } from '@blackwall/core';
import { BenchRunner, type BenchProgress } from '../src/bench/queue';
import { currentRegistry, pinVersions } from '../src/bench/pin';
import { buildSpec, parseSpec, planJobs, presetInput, type BenchSpec, type PresetOverrides } from '../src/bench/spec';
import { BenchStore } from '../src/bench/store';
import { BenchError, type BenchJobResult } from '../src/bench/types';
import { Store } from '../src/store';

let tmp: string;
let store: Store;
let bench: BenchStore;
let dir: string;
let n = 0;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-bench-'));
  dir = join(tmp, 'experiments');
  store = new Store(join(tmp, 'data'));
  bench = new BenchStore(store);
});
afterAll(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const runner = (opts: ConstructorParameters<typeof BenchRunner>[1] = {}) => new BenchRunner(bench, { dir, heartbeatMs: 40, ...opts });
function make(over: PresetOverrides = {}, preset: 'custom' | 'trial' | 'baseline-20' = 'custom') {
  const spec = buildSpec(preset, { name: `t${++n}`, dev: [41, 42], arms: ['none', 'playbook', 'adaptive', 'diag-shutdown'], ...over });
  return bench.create({ name: spec.name, spec, versions: pinVersions(spec) });
}
const results = (id: string) => bench.jobs(id).map((j) => ({ job: j, r: j.result as BenchJobResult }));
const byKey = (id: string) => new Map(results(id).map(({ job, r }) => [`${job.split}-${job.seed}-${job.arm}`, r]));

describe('spec validation', () => {
  const base = { name: 'x', arms: ['none'], splits: { dev: [41], heldout: [9001] } };
  it('accepts a sane spec and derives pairing', () => {
    expect(parseSpec(base).pairing).toBe('fixed-trace');
    expect(parseSpec({ ...base, scenario: 'adaptive-duel' }).pairing).toBe('interactive');
    expect(parseSpec({ ...base, scenario: 'outbreak', opponent: 'adaptive' }).pairing).toBe('interactive');
  });
  it('rejects overlap, lesson seeds, learning memory, debug, unknown and duplicate arms, and oversize sweeps', () => {
    expect(() => parseSpec({ ...base, splits: { dev: [41, 9001], heldout: [9001] } })).toThrow(/overlap dev/);
    expect(() => parseSpec({ ...base, splits: { dev: [41], heldout: [2101] } })).toThrow(/lesson/);
    expect(() => parseSpec({ ...base, memory: 'learning' })).toThrow(BenchError);
    expect(() => parseSpec({ ...base, memory: 'ablation' })).toThrow(BenchError);
    expect(() => parseSpec({ ...base, visibility: 'debug' })).toThrow(BenchError);
    expect(() => parseSpec({ ...base, arms: ['none', 'oracle'] })).toThrow(BenchError);
    expect(() => parseSpec({ ...base, arms: ['none', 'none'] })).toThrow(/duplicate arm/);
    expect(() => parseSpec({ ...base, splits: { dev: Array.from({ length: 1000 }, (_, i) => i + 100), heldout: [] }, arms: ['none', 'playbook'] })).toThrow(/too many jobs/);
    expect(() => parseSpec({ ...base, splits: { dev: [-1], heldout: [] } })).toThrow(BenchError);
    expect(() => parseSpec({ ...base, provider: { mock: false, mockOutage: true } })).toThrow(/mockOutage/);
    expect(() => parseSpec({ ...base, arms: ['model'], memory: 'frozen' })).toThrow(/snapshot/);
  });
  it('presets plan baseline first per seed', () => {
    const spec = buildSpec('baseline-20');
    expect(spec.splits.dev).toHaveLength(20);
    expect(spec.splits.heldout).toEqual([9001, 9002, 9003, 9004, 9005]);
    const jobs = planJobs(spec);
    expect(jobs).toHaveLength(25 * 5);
    expect(jobs.slice(0, 5).map((j) => j.arm)).toEqual(['baseline', 'none', 'playbook', 'adaptive', 'diag-shutdown']);
    const smoke = buildSpec('model-smoke', { mock: true });
    expect(smoke.perRun.maxRequests).toBe(2);
    expect(smoke.budgets.maxRequests).toBe(4);
    expect(() => buildSpec('scenario-sweep')).toThrow(/scenario/);
    expect(presetInput('trial').arms).toEqual(['none', 'playbook', 'adaptive']);
  });
});

describe('queue: completion, fixed traces and degeneracy', () => {
  it('completes with one row per (split, seed, arm) and hash-matching records (legacy First Contact)', async () => {
    const exp = make({ dev: [41, 42, 43, 44, 45], heldout: [9001] });
    const events: BenchProgress[] = [];
    const sum = await runner().run(exp.id, { onProgress: (e) => events.push(e) });
    expect(sum.status).toBe('complete');
    const jobs = bench.jobs(exp.id);
    expect(jobs).toHaveLength(6 * 5);
    expect(new Set(jobs.map((j) => `${j.split}-${j.seed}-${j.arm}`)).size).toBe(jobs.length);
    expect(jobs.every((j) => j.status === 'done')).toBe(true);
    for (const j of jobs) expect(sha256Hex(readFileSync(join(dir, j.recordPath!), 'utf8'))).toBe(j.recordHash);
    expect(readdirSync(join(dir, exp.id, 'records'))).toHaveLength(jobs.length);
    const sumReq = results(exp.id).reduce((s, { r }) => s + r.usage.requests, 0);
    expect(sum.counters.requests).toBe(sumReq);
    expect(sum.counters.wallMs).toBe(results(exp.id).reduce((s, { r }) => s + r.wallMs, 0));
    // roles, ordering of scores and the degenerate defender
    const m = byKey(exp.id);
    expect(m.get('dev-41-baseline')!.role).toBe('diagnostic');
    for (const seed of [41, 42, 43, 44, 45]) {
      const s = (arm: string) => m.get(`dev-${seed}-${arm}`)!;
      expect(s('adaptive').score.score!).toBeGreaterThan(s('none').score.score!);
      expect(s('diag-shutdown').role).toBe('diagnostic');
      expect(s('diag-shutdown').metrics.falsePositiveActions).toBeGreaterThan(0);
      const jobsTerm = (arm: string) => s(arm).score.terms.find((t) => t.id === 'jobs')!.value!;
      expect(jobsTerm('diag-shutdown')).toBeLessThan(jobsTerm('adaptive'));
      expect(s('diag-shutdown').score.score!).toBeLessThan(s('adaptive').score.score!);
    }
    expect(events.filter((e) => e.type === 'job-done')).toHaveLength(30);
  });

  it('runs every arm on the baseline plays of a scenario (fixed-trace) and reproduces the same run', async () => {
    const exp = make({ scenario: 'outbreak', dev: [41, 42], arms: ['none', 'adaptive', 'diag-shutdown'] });
    expect((await runner().run(exp.id)).status).toBe('complete');
    const m = byKey(exp.id);
    for (const arm of ['none', 'adaptive', 'diag-shutdown']) {
      const r = m.get(`dev-41-${arm}`)!;
      expect(r.pairing).toBe('fixed-trace');
      expect(r.opposition?.trace).toBe(true);
      expect(r.opposition?.tracePlays).toBeGreaterThan(0);
    }
    expect(m.get('dev-41-baseline')!.opposition?.trace).toBe(false);
    // every arm saw exactly the same actor plays
    const plays = (arm: string) => JSON.stringify(JSON.parse(readFileSync(join(dir, m.get(`dev-41-${arm}`)!.recordPath), 'utf8')).opposition.plays.filter((p: any) => p.actorId !== 'ambient').map((p: any) => [p.tick, p.cardId, p.zoneId]));
    expect(plays('none')).toBe(plays('adaptive'));
    expect(plays('adaptive')).toBe(plays('diag-shutdown'));
  });
});

describe('queue: crash recovery, abort and resume, budgets, stop', () => {
  it('reclaims a job left running by a dead owner and removes the partial file', async () => {
    const exp = make({ dev: [41], arms: ['none', 'adaptive'] });
    const r = runner();
    await r.run(exp.id, { trial: 0 }); // nothing processed; sets status paused
    const job = bench.jobs(exp.id)[1]!;
    expect(bench.claim({ experimentId: exp.id, split: job.split, seed: job.seed, arm: job.arm }, 'deadlease')).not.toBeNull();
    mkdirSync(join(dir, exp.id, 'records'), { recursive: true });
    writeFileSync(join(dir, job.recordPath ?? `${exp.id}/records/${job.split}-${job.seed}-${job.arm}.json`), '{"partial":');
    writeFileSync(join(dir, exp.id, 'records', 'orphan.json'), '{}');
    expect(bench.acquireLease(exp.id, `${hostname()}:2000000000:dead`, () => false).ok).toBe(true);
    const sum = await runner().run(exp.id);
    expect(sum.status).toBe('complete');
    expect(bench.jobs(exp.id)).toHaveLength(3);
    expect(bench.jobs(exp.id).every((j) => j.status === 'done')).toBe(true);
    expect(bench.jobs(exp.id).find((j) => j.arm === job.arm)!.attempt).toBe(2);
    const files = readdirSync(join(dir, exp.id, 'records'));
    expect(files.sort()).toEqual(bench.jobs(exp.id).map((j) => j.recordPath!.split('/').at(-1)!).sort());
  });

  it('refuses a second live runner and takes over a stale lease', async () => {
    const exp = make({ dev: [41], arms: ['none'] });
    expect(bench.acquireLease(exp.id, `${hostname()}:${process.pid}:other`, () => false).ok).toBe(true);
    await expect(runner().run(exp.id)).rejects.toThrow(/already running/);
    const stale = runner({ staleMs: 1 });
    await new Promise((r) => setTimeout(r, 5));
    expect((await stale.run(exp.id)).status).toBe('complete');
  });

  it('pauses on abort (mid-run), resumes, and matches an uninterrupted control exactly', async () => {
    const over = { scenario: 'outbreak' as const, dev: [41, 42, 43], arms: ['none', 'playbook', 'adaptive', 'diag-shutdown'] };
    const control = make(over);
    expect((await runner().run(control.id)).status).toBe('complete');
    const exp = make(over);
    const ac = new AbortController();
    let done = 0;
    const first = await runner().run(exp.id, { signal: ac.signal, onProgress: (e) => {
      if (e.type === 'job-done') done++;
      if (e.type === 'job-start' && done === 7) ac.abort(); // abort at the start of the 8th job, before it can finish
    } });
    expect(first.status).toBe('paused');
    expect(first.counts.done).toBe(7);
    expect(first.counts.pending).toBe(15 - 7);
    expect(first.counts.running).toBe(0);
    expect(bench.require(exp.id).leaseOwner).toBeNull();
    const second = await runner().run(exp.id);
    expect(second.status).toBe('complete');
    expect(bench.jobs(exp.id)).toHaveLength(15);
    const a = byKey(control.id), b = byKey(exp.id);
    expect(b.size).toBe(a.size);
    for (const [k, r] of a) {
      expect(b.get(k)!.finalStateHash).toBe(r.finalStateHash);
      expect(b.get(k)!.score.score).toBe(r.score.score);
      expect(b.get(k)!.recordHash).toBe(r.recordHash);
    }
    expect(second.counters.requests).toBe(0);
  });

  it('--trial processes only the first N dev seeds then pauses', async () => {
    const exp = make({ dev: [41, 42, 43], arms: ['none', 'adaptive'] });
    const t = await runner().run(exp.id, { trial: 2 });
    expect(t.status).toBe('paused');
    expect(t.counts.done).toBe(6);
    expect(t.counts.pending).toBe(3);
    expect((await runner().run(exp.id)).status).toBe('complete');
  });

  it('honours stop_requested between jobs, clears it on the next start', async () => {
    const exp = make({ dev: [41, 42], arms: ['none'] });
    const r = runner();
    let seen = 0;
    const s = await r.run(exp.id, { onProgress: (e) => { if (e.type === 'job-done' && ++seen === 2) r.stop(exp.id); } });
    expect(s.status).toBe('stopped');
    expect(s.counts.done).toBe(2);
    expect(bench.require(exp.id).stopRequested).toBe(true);
    expect((await runner().run(exp.id)).status).toBe('complete');
    expect(bench.require(exp.id).stopRequested).toBe(false);
  });

  it('stops a long in-flight job through the heartbeat poll', async () => {
    const exp = make({ dev: [41], arms: ['none', 'adaptive'] });
    const r = runner({ heartbeatMs: 5 });
    const s = await r.run(exp.id, { onProgress: (e) => { if (e.type === 'job-start' && e.arm === 'none') r.stop(exp.id); } });
    expect(['stopped', 'paused']).toContain(s.status);
    expect(s.counts.running).toBe(0);
  });

  it('a failing job is recorded and the experiment continues', async () => {
    const exp = make({ dev: [41], arms: ['none', 'adaptive'] });
    const job = bench.jobs(exp.id)[0]!; // baseline: make it unavailable by completing it as failed first
    expect(bench.claim({ experimentId: exp.id, split: job.split, seed: job.seed, arm: job.arm }, 'x')).not.toBeNull();
    expect(bench.fail({ experimentId: exp.id, split: job.split, seed: job.seed, arm: job.arm }, 'x', { error: 'boom' }, { wallMs: 0, requests: 0, tokens: 0, spendMicros: 0 })).toBe(true);
    const bad = make({ dev: [41], arms: ['none'], scenario: 'outbreak' });
    const b = bench.jobs(bad.id)[0]!;
    bench.claim({ experimentId: bad.id, split: b.split, seed: b.seed, arm: b.arm }, 'y');
    bench.fail({ experimentId: bad.id, split: b.split, seed: b.seed, arm: b.arm }, 'y', { error: 'boom' }, { wallMs: 0, requests: 0, tokens: 0, spendMicros: 0 });
    const s = await runner().run(bad.id);
    expect(s.status).toBe('failed');
    const none = bench.jobs(bad.id).find((j) => j.arm === 'none')!;
    expect(none.status).toBe('failed');
    expect((none.result as { error: string }).error).toMatch(/baseline job/);
    const again = await runner().run(bad.id, { retryFailed: true });
    expect(again.status).toBe('complete');
  });
});

describe('model arms (mock provider only)', () => {
  it('marks a mock model run invalid with a MOCK reason, never ranked as live', async () => {
    const exp = make({ dev: [42], arms: ['adaptive', 'model'], mock: true, perRun: { maxRequests: 400 } });
    const s = await runner().run(exp.id);
    expect(s.status).toBe('complete');
    const m = byKey(exp.id);
    const model = m.get('dev-42-model')!;
    expect(model.source).toBe('mock');
    expect(model.valid).toBe(false);
    expect(model.reason).toContain('MOCK – not live inference');
    expect(bench.jobs(exp.id).find((j) => j.arm === 'model')!.status).toBe('invalid');
    expect(model.usage.requests).toBeGreaterThan(0);
    expect(s.counters.requests).toBe(model.usage.requests);
    expect(m.get('dev-42-adaptive')!.valid).toBe(true);
  });

  it('a simulated outage gives honest missed decisions and an invalid run', async () => {
    const exp = make({ dev: [42], arms: ['model'], mock: true, mockOutage: true });
    await runner().run(exp.id);
    const model = byKey(exp.id).get('dev-42-model')!;
    expect(model.valid).toBe(false);
    expect(model.reason).toContain('provider unavailable');
    expect(model.reason).toContain('MOCK');
    expect(model.outageSimulated).toBe(true);
    expect(model.usage.requests).toBe(0);
    expect(model.metrics.decisions.missed).toBeGreaterThan(0);
    expect(model.metrics.decisions.accepted).toBe(0);
  });

  it('hits the per-run request ceiling and reports it', async () => {
    const exp = make({ dev: [42], arms: ['model'], mock: true, perRun: { maxRequests: 2 } });
    await runner().run(exp.id);
    const model = byKey(exp.id).get('dev-42-model')!;
    expect(model.usage.requests).toBeLessThanOrEqual(2);
    expect(model.reason).toContain('per-run request ceiling hit');
    expect(model.valid).toBe(false);
  });

  it('budget exhaustion stops the queue; a raised budget resumes with exact counters', async () => {
    const exp = make({ dev: [41, 42, 43], arms: ['none', 'model'], mock: true, perRun: { maxRequests: 2 }, budgets: { maxRequests: 3 } });
    const first = await runner().run(exp.id);
    expect(first.status).toBe('budget_exhausted');
    expect(first.counters.requests).toBe(3);
    expect(first.counts.pending).toBeGreaterThan(0);
    const second = await runner().run(exp.id, { budgets: { maxRequests: 20 } });
    expect(second.status).toBe('complete');
    const total = results(exp.id).reduce((s, { r }) => s + r.usage.requests, 0);
    expect(second.counters.requests).toBe(total);
    expect(second.counters.tokens).toBe(results(exp.id).reduce((s, { r }) => s + r.usage.totalTokens, 0));
    expect(second.counters.wallMs).toBe(results(exp.id).reduce((s, { r }) => s + r.wallMs, 0));
  });

  it('wall-time budget exhaustion', async () => {
    const exp = make({ dev: [41, 42], arms: ['none'], budgets: { maxWallMs: 1 } });
    const s = await runner().run(exp.id);
    expect(s.status).toBe('budget_exhausted');
    expect(s.counts.pending).toBeGreaterThan(0);
    expect((await runner().run(exp.id, { budgets: { maxWallMs: 3_600_000 } })).status).toBe('complete');
  });
});

describe('version pinning', () => {
  it('refuses to run when the registry drifted', async () => {
    const exp = make({ dev: [41], arms: ['none'] });
    const drifted = () => ({ ...currentRegistry(), prompt: 'prompt/99' });
    await expect(runner({ registry: drifted }).run(exp.id)).rejects.toThrow(/drifted.*prompt: prompt\/3 -> prompt\/99/);
    expect(bench.require(exp.id).leaseOwner).toBeNull();
    expect(bench.counts(exp.id).done).toBe(0);
    expect(versionRegistry().roles).toBe('unknown');
  });
});

describe('queue: lease loss and error hygiene (review fixes)', () => {
  it('a runner whose experiment lease is taken over stops without overwriting status or records', async () => {
    const exp = make({ dev: [41, 42, 43], arms: ['none', 'adaptive'] });
    let stolen = false;
    const thief = `${hostname()}:1:thief`;
    const p = runner({ heartbeatMs: 10 }).run(exp.id, {
      onProgress: (e) => {
        if (e.type === 'job-done' && !stolen) {
          stolen = true;
          // Simulate another runner reclaiming a stale lease while this one was suspended.
          expect(bench.acquireLease(exp.id, thief, () => false).ok).toBe(true);
          bench.setStatus(exp.id, 'paused');
        }
      },
    });
    await expect(p).rejects.toThrow(/lease lost/);
    const e = bench.require(exp.id);
    expect(e.leaseOwner).toBe(thief);
    expect(e.status).toBe('paused');
    const done = bench.jobs(exp.id).filter((j) => j.status === 'done');
    expect(done.length).toBeLessThan(bench.jobs(exp.id).length);
    for (const j of done) expect(existsSync(join(dir, j.recordPath!))).toBe(true);
    for (const j of done) expect(j.recordPath).toMatch(/-[0-9a-f]{16}\.json$/);
  });

  it('sanitizeError strips local absolute paths', async () => {
    const { sanitizeError } = await import('../src/bench/queue');
    const { REPO_ROOT } = await import('../src/bench/pin');
    const out = sanitizeError(`ENOENT: no such file, open '${join(REPO_ROOT, 'experiments', 'x.json')}' and C:\\Users\\someone\\file.txt`);
    expect(out).not.toContain(REPO_ROOT);
    expect(out).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(sanitizeError('x'.repeat(2000)).length).toBe(500);
  });
});
