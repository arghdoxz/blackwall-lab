import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyChart, pairedDiffChart, scoreStripChart } from '@blackwall/core';
import { BenchRunner } from '../src/bench/queue';
import { pinVersions } from '../src/bench/pin';
import { buildReport, consoleSummary, DISCLAIMER } from '../src/bench/report';
import { toCsv, toHtml, writeReport } from '../src/bench/render';
import { buildSpec, type PresetOverrides } from '../src/bench/spec';
import { bootstrapMeanCi, mean, median, pairedDifferences, quantile, sd, summarize } from '../src/bench/stats';
import { BenchStore } from '../src/bench/store';
import { verifyExperiment } from '../src/bench/verify';
import { Store } from '../src/store';

let tmp: string, dir: string, store: Store, bench: BenchStore;
let expId: string;
beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-report-'));
  dir = join(tmp, 'experiments');
  store = new Store(join(tmp, 'data'));
  bench = new BenchStore(store);
  const over: PresetOverrides = { name: 'report fixture', dev: [41, 42, 43], heldout: [9001], arms: ['none', 'playbook', 'adaptive', 'diag-shutdown', 'model'], mock: true, perRun: { maxRequests: 2 } };
  const spec = buildSpec('custom', over);
  expId = bench.create({ name: spec.name, spec, versions: pinVersions(spec) }).id;
  const r = await new BenchRunner(bench, { dir, heartbeatMs: 40 }).run(expId);
  expect(r.status).toBe('complete');
}, 240_000);
afterAll(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('stats', () => {
  it('known values', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(sd([1, 2, 3, 4])).toBeCloseTo(1.290994, 5);
    expect(sd([5])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 9);
    expect(summarize([])).toBeNull();
    expect(summarize([2, 4, 6, 8])).toMatchObject({ n: 4, mean: 5, median: 5, min: 2, max: 8, q1: 3.5, q3: 6.5 });
  });
  it('bootstrap CI is deterministic, bounded by the data and depends on the seed text', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const a = bootstrapMeanCi(xs, 'e1')!, b = bootstrapMeanCi(xs, 'e1')!;
    expect(a).toEqual(b);
    expect(a[0]).toBeGreaterThanOrEqual(1);
    expect(a[1]).toBeLessThanOrEqual(10);
    expect(a[0]).toBeLessThan(5.5);
    expect(a[1]).toBeGreaterThan(5.5);
    expect(bootstrapMeanCi(xs, 'other')).not.toEqual(a);
    expect(bootstrapMeanCi([3], 'x')).toBeNull();
    expect(bootstrapMeanCi([2, 2, 2, 2], 'x')).toEqual([2, 2]);
  });
  it('paired differences, win/tie/loss with tie below 0.05', () => {
    const arm = new Map([[1, 10], [2, 5], [3, 7.02], [4, 9], [9, 100]]);
    const ref = new Map([[1, 8], [2, 8], [3, 7], [4, 9], [5, 1]]);
    const p = pairedDifferences(arm, ref, 's');
    expect(p.seeds).toEqual([1, 2, 3, 4]);
    expect(p.diffs).toEqual([2, -3, 0.02, 0]);
    expect([p.wins, p.ties, p.losses]).toEqual([1, 2, 1]);
    expect(p.mean).toBeCloseTo(-0.245, 3);
    expect(pairedDifferences(new Map(), ref, 's').mean).toBeNull();
  });
});

describe('charts', () => {
  it('are escaped, labelled, deterministic and self-contained', () => {
    const evil = '<script>alert(1)</script>&"';
    const svg = scoreStripChart([{ arm: 'adaptive', label: evil, scores: [{ seed: 1, score: 50 }, { seed: 2, score: 70 }] }]);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toBe(scoreStripChart([{ arm: 'adaptive', label: evil, scores: [{ seed: 1, score: 50 }, { seed: 2, score: 70 }] }]));
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(pairedDiffChart({ reference: 'none', arms: [] })).toContain('No comparable');
    expect(historyChart({ experiments: [], arms: [] })).toContain('No completed');
  });
});

describe('report from a completed experiment', () => {
  it('keeps splits apart, excludes the invalid mock model arm and lists why', () => {
    const rep = buildReport(bench, expId);
    expect(rep.splits.map((s) => s.split)).toEqual(['dev', 'heldout']);
    const dev = rep.splits[0]!.pairings[0]!, held = rep.splits[1]!.pairings[0]!;
    expect(rep.splits[0]!.seedCount).toBe(3);
    expect(rep.splits[1]!.seedCount).toBe(1);
    expect(dev.arms.find((a) => a.arm === 'adaptive')!.n).toBe(3);
    expect(held.arms.find((a) => a.arm === 'adaptive')!.n).toBe(1);
    const model = dev.arms.find((a) => a.arm === 'model')!;
    expect(model.n).toBe(0);
    expect(model.nInvalid).toBe(3);
    expect(dev.ranking).not.toContain('model');
    expect(dev.ranking).toContain('adaptive');
    expect(rep.invalidRuns.filter((r) => r.arm === 'model')).toHaveLength(4);
    expect(rep.invalidRuns.every((r) => r.reasons.length > 0)).toBe(true);
    expect(rep.invalidRuns[0]!.reasons.join(' ')).toContain('MOCK');
    expect(rep.labels.join(' ')).toContain('not live inference');
    expect(rep.disclaimer).toBe(DISCLAIMER);
    expect(dev.diagnostics.map((a) => a.arm)).toEqual(['baseline', 'diag-shutdown']);
    expect(dev.reference).toBe('none');
    const ad = dev.paired.find((p) => p.arm === 'adaptive')!;
    expect(ad.n).toBe(3);
    expect(ad.mean!).toBeGreaterThan(0);
    expect(ad.wins).toBe(3);
    expect(ad.ci).not.toBeNull();
    expect(dev.paired.some((p) => p.arm === 'model')).toBe(false);
  });
  it('has a passing degeneracy check and lists failed predictions', () => {
    const rep = buildReport(bench, expId);
    for (const s of rep.splits) {
      const g = s.pairings[0]!.degeneracy;
      expect(g.applicable).toBe(true);
      expect(g.pass).toBe(true);
      expect(g.checks.map((c) => c.arm)).toEqual(['diag-shutdown', 'none']);
      expect(g.statement).toContain('PASS');
    }
    const fp = rep.failedPredictions;
    expect(fp.shown).toBe(fp.rows.length);
    expect(fp.total).toBeGreaterThanOrEqual(fp.shown);
    expect(fp.total).toBeGreaterThan(0);
    expect(fp.rows[0]).toMatchObject({ split: expect.any(String), seed: expect.any(Number), arm: expect.any(String), tick: expect.any(Number) });
    expect(rep.status.counters.requests).toBeGreaterThan(0);
  });
  it('refuses incomparable pairs and reports them', () => {
    const db = store.rawDb();
    const row = db.prepare(`SELECT result_json FROM bench_jobs WHERE experiment_id = ? AND split='dev' AND seed = 42 AND arm = 'adaptive'`).get(expId) as { result_json: string };
    const original = row.result_json;
    const r = JSON.parse(original);
    r.score.signature = `tampered|${r.score.signature}`;
    const update = db.prepare(`UPDATE bench_jobs SET result_json = ? WHERE experiment_id = ? AND split='dev' AND seed = 42 AND arm = 'adaptive'`);
    update.run(JSON.stringify(r), expId);
    try {
      const rep = buildReport(bench, expId);
      const dev = rep.splits[0]!.pairings[0]!;
      expect(dev.refusedPairs.count).toBe(1);
      expect(dev.refusedPairs.rows[0]).toMatchObject({ arm: 'adaptive', seed: 42, reference: 'none' });
      expect(dev.refusedPairs.rows[0]!.reason).toContain('not comparable');
      expect(dev.paired.find((p) => p.arm === 'adaptive')!.n).toBe(2);
    } finally {
      update.run(original, expId);
    }
    expect(buildReport(bench, expId).splits[0]!.pairings[0]!.refusedPairs.count).toBe(0);
  });
  it('history lists same-preset complete experiments only', () => {
    const exp = bench.require(expId);
    const rep = buildReport(bench, expId, { history: [exp, { ...exp, id: 'other-1', status: 'paused' }, { ...exp, id: 'other-2', preset: 'trial' }] });
    expect(rep.history.splits[0]!.experiments.map((x) => x.id)).toEqual([expId]);
    expect(rep.history.splits[0]!.arms.find((a) => a.arm === 'adaptive')!.points[0]!.n).toBe(3);
  });
});

describe('renderers', () => {
  it('regenerates byte-identically', () => {
    const rep = buildReport(bench, expId);
    const a = writeReport(join(tmp, 'out-a'), rep);
    const b = writeReport(join(tmp, 'out-b'), buildReport(bench, expId));
    for (const k of ['json', 'csv', 'html'] as const) expect(readFileSync(a[k]).equals(readFileSync(b[k]))).toBe(true);
    expect(readdirSync(a.dir).sort()).toEqual(['report.json', 'results.csv', 'summary.html']);
    expect(JSON.parse(readFileSync(a.json, 'utf8')).version).toBe('report/1');
  });
  it('csv has one row per job, RFC 4180 quoting and a formula guard', () => {
    const rep = buildReport(bench, expId);
    const csv = toCsv(rep);
    const lines = csv.split('\r\n');
    expect(lines.at(-1)).toBe('');
    expect(lines.length - 2).toBe(rep.rows.length);
    expect(rep.rows.length).toBe(4 * 6);
    expect(lines[0]).toContain('split,seed,arm,role,pairing,status,valid,reasons');
    const injected = { ...rep, rows: [{ ...rep.rows[0]!, arm: '=cmd|"x"', reasons: ['+SUM(1), "q"', '@a', 'plain'], origin: 'line\nbreak' }] };
    const out = toCsv(injected).split('\r\n');
    expect(out[1]).toContain(`"'=cmd|""x"""`);
    expect(out[1]).toContain(`"'+SUM(1), ""q"" | @a | plain"`);
    expect(toCsv(injected)).toContain('"line\nbreak"');
    expect(out[1]).not.toMatch(/(^|,)[=+@]/);
    expect(csv).toContain('NA');
  });
  it('html is self-contained with three chart kinds, escaped and script-free', () => {
    const rep = buildReport(bench, expId, { history: [bench.require(expId)] });
    const html = toHtml(rep);
    expect(html).toContain(`default-src 'none'; style-src 'unsafe-inline'; img-src data:`);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    expect(html).not.toMatch(/\b(src|href)=/i);
    expect((html.match(/<svg /g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('Paired difference vs none');
    expect(html).toContain('Score history');
    expect(html).toContain(DISCLAIMER);
    expect(html).toContain('MOCK');
    const evil = toHtml({ ...rep, manifest: { ...rep.manifest, name: '<img src=x onerror=alert(1)>' } });
    expect(evil).not.toContain('<img');
    expect(evil).toContain('&lt;img');
  });
  it('console summary names n, mean, CI and W/T/L', () => {
    const text = consoleSummary(buildReport(bench, expId));
    expect(text).toContain('dev split (3 seeds)');
    expect(text).toContain('adaptive');
    expect(text).toMatch(/\d+\/\d+\/\d+/);
  });
});

describe('verify', () => {
  it('passes on intact records, samples deterministically, and detects a tampered file', async () => {
    const full = await verifyExperiment(bench, expId, { dir });
    expect(full.mismatches).toBe(0);
    expect(full.checked).toBe(full.total);
    expect(full.total).toBe(24);
    const s1 = await verifyExperiment(bench, expId, { dir, sample: 6 });
    const s2 = await verifyExperiment(bench, expId, { dir, sample: 6 });
    expect(s1.checked).toBe(6);
    expect(s1.results.map((r) => r.arm + r.seed)).toEqual(s2.results.map((r) => r.arm + r.seed));
    const job = bench.jobs(expId).find((j) => j.arm === 'playbook' && j.seed === 41)!;
    const file = join(dir, job.recordPath!);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace('"seed":41', '"seed":42'));
    try {
      const bad = await verifyExperiment(bench, expId, { dir });
      expect(bad.mismatches).toBeGreaterThanOrEqual(1);
      const hit = bad.results.find((r) => r.arm === 'playbook' && r.seed === 41)!;
      expect(hit.ok).toBe(false);
      expect(hit.hashOk).toBe(false);
      expect(hit.error).toContain('hash mismatch');
    } finally {
      writeFileSync(file, original);
    }
    expect((await verifyExperiment(bench, expId, { dir })).mismatches).toBe(0);
  });
});
