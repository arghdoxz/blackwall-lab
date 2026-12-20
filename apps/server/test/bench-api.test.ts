import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../src/app';

let srv: RunningServer;
let tmp: string;

function raw(s: RunningServer, o: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: s.port, method: o.method ?? 'GET', path: o.path, headers: { host: `127.0.0.1:${s.port}`, ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await raw(srv, { method, path, headers: { 'x-blackwall-session': srv.token, ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  let json: any;
  try { json = JSON.parse(r.text); } catch { json = undefined; }
  return { ...r, json };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | undefined | false>, what: string, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(25);
  }
}
const exp = async (id: string) => (await call('GET', `/api/bench/experiments/${id}`)).json.experiment;
const settled = (id: string, want: string[]) => until(async () => { const e = await exp(id); return want.includes(e.status) && !e.active ? e : false; }, `experiment ${id} ${want.join('|')}`);

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-benchapi-'));
  process.env.BLACKWALL_EXPERIMENTS_DIR = join(tmp, 'experiments');
  const dist = join(tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html><meta name="blackwall-session" content="__BLACKWALL_SESSION__"><div id="root"></div>');
  srv = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'runs'), dataDir: join(tmp, 'data'), providerUrl: 'http://127.0.0.1:1/v1' });
});
afterAll(async () => {
  await srv?.close();
  delete process.env.BLACKWALL_EXPERIMENTS_DIR;
  rmSync(tmp, { recursive: true, force: true });
});

describe('bench API', () => {
  it('lists presets with descriptions and defaults', async () => {
    const r = await call('GET', '/api/bench/presets');
    expect(r.status).toBe(200);
    const names = r.json.presets.map((p: any) => p.preset);
    expect(names).toEqual(expect.arrayContaining(['trial', 'baseline-20', 'model-smoke', 'custom']));
    const trial = r.json.presets.find((p: any) => p.preset === 'trial');
    expect(trial.arms).toEqual(['none', 'playbook', 'adaptive']);
    expect(trial.description.length).toBeGreaterThan(10);
    expect(r.json.defaults.budgets.maxRequests).toBeGreaterThan(0);
  });

  it('rejects invalid create bodies with 400', async () => {
    for (const body of [
      {}, { preset: 'nope' }, { preset: 'trial', extra: 1 }, { preset: 'trial', arms: [] }, { preset: 'trial', arms: ['oracle'] },
      { preset: 'trial', dev: { from: 10, to: 5 } }, { preset: 'trial', dev: { from: 0, to: 5000 } }, { preset: 'trial', budgets: { maxTokens: -1 } },
      { preset: 'trial', heldout: { from: 2101, to: 2102 } }, // lesson seeds
      { preset: 'scenario-sweep' }, // needs a scenario
      { preset: 'trial', mockOutage: true }, // outage needs mock
    ]) {
      const r = await call('POST', '/api/bench/experiments', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('runs a trial, serves the report in three formats and keeps the queue honest across stop and resume', async () => {
    const created = await call('POST', '/api/bench/experiments', { preset: 'trial', name: 'api trial' });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect(created.json.status).toBe('created');
    expect((await call('GET', '/api/bench/experiments')).json.experiments.map((e: any) => e.id)).toContain(id);

    const started = await call('POST', `/api/bench/experiments/${id}/start`, { trial: 1 });
    expect(started.status).toBe(202);
    const paused = await settled(id, ['paused']);
    expect(paused.done).toBe(4); // baseline + 3 arms for one seed

    const full = await call('POST', `/api/bench/experiments/${id}/start`, {});
    expect(full.status).toBe(202);
    const done = await settled(id, ['complete']);
    expect(done.done).toBe(8);

    const detail = await call('GET', `/api/bench/experiments/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.report.manifest.experimentId).toBe(id);
    expect(detail.json.report.splits[0].split).toBe('dev');
    expect(detail.json.report.history).toBeDefined();
    expect(detail.json.report.rows).toHaveLength(8);
    expect(new Set(detail.json.report.rows.map((r: any) => `${r.split}-${r.seed}-${r.arm}`)).size).toBe(8);

    const j = await call('GET', `/api/bench/experiments/${id}/report.json`);
    expect(j.headers['content-type']).toMatch(/^application\/json/);
    expect(JSON.parse(j.text).version).toBeTruthy();
    const c = await call('GET', `/api/bench/experiments/${id}/report.csv`);
    expect(c.headers['content-type']).toMatch(/^text\/csv/);
    expect(String(c.headers['content-disposition'])).toMatch(/^attachment/);
    expect(c.text.split('\n')[0]).toContain('split,seed,arm');
    const h = await call('GET', `/api/bench/experiments/${id}/report.html`);
    expect(h.headers['content-type']).toMatch(/^text\/html/);
    expect(String(h.headers['content-disposition'])).toMatch(/^attachment/);
    expect(String(h.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(h.text).toContain('<svg');

    // A finished experiment cannot be started again; unknown ids 404.
    expect((await call('POST', `/api/bench/experiments/${id}/start`, {})).status).toBe(409);
    expect((await call('GET', '/api/bench/experiments/nope-nope')).status).toBe(404);
    expect((await call('POST', `/api/bench/experiments/${id}/stop`, {})).status).toBe(409);
  }, 120_000);

  it('stops mid-run to paused, rejects a double start, and resumes to exactly one row per job', async () => {
    const created = await call('POST', '/api/bench/experiments', { preset: 'custom', name: 'stoppable', arms: ['none', 'playbook', 'adaptive'], dev: { from: 41, to: 100 } });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    const total = created.json.total as number;
    expect(total).toBe(60 * 4);

    expect((await call('POST', `/api/bench/experiments/${id}/start`, {})).status).toBe(202);
    const second = await call('POST', `/api/bench/experiments/${id}/start`, {});
    expect(second.status).toBe(409);
    expect(second.json.error).toBe('already_running');

    await until(async () => (await exp(id)).done >= 3, 'some jobs done');
    const stop = await call('POST', `/api/bench/experiments/${id}/stop`, {});
    expect(stop.status).toBe(202);
    expect(stop.json.mode).toBe('aborted');
    const e = await settled(id, ['paused', 'stopped']);
    expect(e.status).toBe('paused');
    expect(e.counts.running).toBe(0);
    expect(e.done).toBeLessThan(total);
    expect(e.done + e.counts.pending).toBe(total);

    expect((await call('POST', `/api/bench/experiments/${id}/start`, {})).status).toBe(202);
    const finished = await settled(id, ['complete']);
    expect(finished.done).toBe(total);
    const rows = (await call('GET', `/api/bench/experiments/${id}`)).json.report.rows as { split: string; seed: number; arm: string }[];
    expect(rows).toHaveLength(total);
    expect(new Set(rows.map((r) => `${r.split}-${r.seed}-${r.arm}`)).size).toBe(total);
  }, 240_000);

  it('keeps the event loop responsive while a rules experiment runs', async () => {
    const created = await call('POST', '/api/bench/experiments', { preset: 'custom', name: 'responsive', arms: ['none', 'adaptive'], dev: { from: 41, to: 70 } });
    const id = created.json.id as string;
    await call('POST', `/api/bench/experiments/${id}/start`, {});
    const t0 = Date.now();
    const s = await call('GET', '/api/status');
    expect(s.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(1500);
    await call('POST', `/api/bench/experiments/${id}/stop`, {});
    await settled(id, ['paused', 'stopped']);
  }, 60_000);

  it('runs a mock model experiment that is marked invalid and never ranked as live', async () => {
    const created = await call('POST', '/api/bench/experiments', { preset: 'model-smoke', mockProvider: true, name: 'mock smoke' });
    expect(created.status).toBe(201);
    expect(created.json.mock).toBe(true);
    const id = created.json.id as string;
    await call('POST', `/api/bench/experiments/${id}/start`, {});
    const e = await settled(id, ['complete', 'paused', 'budget_exhausted', 'failed'], );
    const report = (await call('GET', `/api/bench/experiments/${id}`)).json.report;
    const model = report.rows.find((r: any) => r.arm === 'model');
    if (model) { expect(model.source).toBe('mock'); expect(model.valid).toBe(false); }
    expect(report.labels.join(' ')).toMatch(/MOCK/);
    expect(e.counters.requests).toBeLessThanOrEqual(4);
  }, 120_000);

  it('rejects foreign origins, missing tokens and bad bodies', async () => {
    const foreign = await call('POST', '/api/bench/experiments', { preset: 'trial' }, { origin: 'http://evil.example' });
    expect(foreign.status).toBe(403);
    expect(foreign.json.error).toBe('bad_origin');
    const noToken = await raw(srv, { method: 'POST', path: '/api/bench/experiments', body: JSON.stringify({ preset: 'trial' }) });
    expect(noToken.status).toBe(403);
    const startForeign = await call('POST', '/api/bench/experiments/exp-aaaaaaaaaa/start', {}, { origin: 'http://evil.example' });
    expect(startForeign.status).toBe(403);
    const badStart = await call('POST', '/api/bench/experiments', { preset: 'trial' });
    expect((await call('POST', `/api/bench/experiments/${badStart.json.id}/start`, { trial: 99 })).status).toBe(400);
    expect((await call('POST', `/api/bench/experiments/${badStart.json.id}/start`, { extra: true })).status).toBe(400);
  });
});

describe('score endpoint', () => {
  it('is observer-only and completed-only', async () => {
    const run = await call('POST', '/api/runs', { seed: 42, defender: 'adaptive' });
    expect(run.status).toBe(201);
    const id = run.json.id as string;
    expect((await call('GET', `/api/runs/${id}/score?view=observer`)).status).toBe(409); // not complete
    expect((await call('GET', `/api/runs/${id}/score`)).status).toBe(403);
    expect((await call('GET', `/api/runs/${id}/score?view=defender`)).status).toBe(403);
    expect((await call('POST', `/api/runs/${id}/run-to-end`)).status).toBe(202);
    await until(async () => { const r = (await call('GET', `/api/runs/${id}?view=observer`)).json; return r.activity === 'idle' && r.status === 'complete'; }, 'run complete');
    expect((await call('GET', `/api/runs/${id}/score?view=defender`)).status).toBe(403);
    const ok = await call('GET', `/api/runs/${id}/score?view=observer`);
    expect(ok.status).toBe(200);
    expect(ok.json.version).toBe('score/1');
    expect(ok.json.terms.length).toBe(5);
    expect(typeof ok.json.score).toBe('number');
    expect((await call('GET', `/api/runs/nope/score?view=observer`)).status).toBe(404);
  }, 60_000);
});

describe('server shutdown', () => {
  it('aborts an in-process runner cleanly: job back to pending, lease released, nothing auto-resumes', async () => {
    const dataDir = join(tmp, 'data-shutdown');
    const dist = join(tmp, 'dist');
    const a = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'runs2'), dataDir, providerUrl: 'http://127.0.0.1:1/v1' });
    const c = async (method: string, path: string, body?: unknown) => {
      const r = await raw(a, { method, path, headers: { 'x-blackwall-session': a.token }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
      return { status: r.status, json: JSON.parse(r.text) };
    };
    const created = await c('POST', '/api/bench/experiments', { preset: 'custom', name: 'closing', arms: ['none', 'adaptive'], dev: { from: 41, to: 100 } });
    const id = created.json.id as string;
    expect((await c('POST', `/api/bench/experiments/${id}/start`, {})).status).toBe(202);
    await until(async () => (await c('GET', `/api/bench/experiments/${id}`)).json.experiment.done >= 2, 'jobs done');
    await a.close();
    const b = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'runs2'), dataDir, providerUrl: 'http://127.0.0.1:1/v1' });
    try {
      await sleep(300);
      const r = await raw(b, { path: `/api/bench/experiments/${id}`, headers: { 'x-blackwall-session': b.token } });
      const e = JSON.parse(r.text).experiment;
      expect(e.status).toBe('paused');
      expect(e.active).toBeNull();
      expect(e.counts.running).toBe(0);
      expect(e.counts.pending).toBeGreaterThan(0);
      const done = e.done;
      await sleep(400);
      const r2 = await raw(b, { path: `/api/bench/experiments/${id}`, headers: { 'x-blackwall-session': b.token } });
      expect(JSON.parse(r2.text).experiment.done).toBe(done); // not auto-resumed
    } finally {
      await b.close();
    }
  }, 60_000);
});
