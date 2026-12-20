import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../src/app';

let srv: RunningServer;
let slow: RunningServer;
let tmp: string;
let closedPortUrl: string;

function raw(s: RunningServer, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string; host?: string }): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: s.port, method: opts.method ?? 'GET', path: opts.path,
      headers: { host: opts.host ?? `127.0.0.1:${s.port}`, ...(opts.body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(opts.body) } : {}), ...opts.headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
const api = async (s: RunningServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await raw(s, { method, path, headers: { 'x-blackwall-session': s.token, ...headers }, ...(method === 'POST' || method === 'DELETE' ? { body: JSON.stringify(body ?? {}) } : {}) });
  let json: any;
  try { json = JSON.parse(r.text); } catch { json = undefined; }
  return { status: r.status, json };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitIdle(s: RunningServer, id: string, view = 'defender'): Promise<any> {
  for (let i = 0; i < 400; i++) {
    const { json } = await api(s, 'GET', `/api/runs/${id}?view=${view}`);
    if (json.activity === 'idle') return json;
    await sleep(25);
  }
  throw new Error('run never went idle');
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-server-'));
  const dist = join(tmp, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<!doctype html><meta name="blackwall-session" content="__BLACKWALL_SESSION__"><div id="root"></div>');
  writeFileSync(join(dist, 'app.js'), 'console.log(1)');
  // A closed port for the "provider unreachable" cases.
  const probe = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'x'), dataDir: join(tmp, 'datax') });
  closedPortUrl = `http://127.0.0.1:${probe.port}/v1`;
  await probe.close();
  srv = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'runs'), dataDir: join(tmp, 'data'), providerUrl: closedPortUrl });
  slow = await startServer({ port: 0, webDist: dist, runsDir: join(tmp, 'runs-slow'), dataDir: join(tmp, 'data-slow'), providerUrl: closedPortUrl, mockDelayMs: 1500 });
});
afterAll(async () => {
  await srv?.close();
  await slow?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('server security', () => {
  it('binds loopback only', () => {
    expect((srv.server.address() as { address: string }).address).toBe('127.0.0.1');
  });
  it('rejects missing and wrong session token with 403', async () => {
    expect((await raw(srv, { path: '/api/status' })).status).toBe(403);
    expect((await raw(srv, { path: '/api/status', headers: { 'x-blackwall-session': 'nope' } })).status).toBe(403);
    expect((await api(srv, 'GET', '/api/status')).status).toBe(200);
  });
  it('rejects a bad Host header (DNS rebinding) even with a valid token', async () => {
    const r = await raw(srv, { path: '/api/status', host: 'evil.example:' + srv.port, headers: { 'x-blackwall-session': srv.token } });
    expect(r.status).toBe(403);
    const r2 = await raw(srv, { path: '/', host: 'evil.example' });
    expect(r2.status).toBe(403);
    const ok = await raw(srv, { path: '/api/status', host: `localhost:${srv.port}`, headers: { 'x-blackwall-session': srv.token } });
    expect(ok.status).toBe(200);
  });
  it('rejects a foreign Origin, accepts same origin', async () => {
    expect((await raw(srv, { path: '/api/status', headers: { 'x-blackwall-session': srv.token, origin: 'http://evil.example' } })).status).toBe(403);
    expect((await raw(srv, { path: '/api/status', headers: { 'x-blackwall-session': srv.token, origin: `http://127.0.0.1:${srv.port}` } })).status).toBe(200);
  });
  it('rejects unknown body keys, bad types, bad JSON and non-JSON content type', async () => {
    expect((await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'playbook', shell: 'rm' })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/runs', { seed: '42', defender: 'playbook' })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'wizard' })).status).toBe(400);
    const bad = await raw(srv, { method: 'POST', path: '/api/runs', headers: { 'x-blackwall-session': srv.token }, body: '{not json' });
    expect(bad.status).toBe(400);
    const ct = await raw(srv, { method: 'POST', path: '/api/runs', headers: { 'x-blackwall-session': srv.token, 'content-type': 'text/plain' }, body: '{"seed":42,"defender":"none"}' });
    expect(ct.status).toBe(415);
    const big = await raw(srv, { method: 'POST', path: '/api/runs', headers: { 'x-blackwall-session': srv.token }, body: JSON.stringify({ seed: 1, defender: 'none', pad: 'x'.repeat(40000) }) });
    expect(big.status).toBe(413);
  });
  it('serves index with injected token, no traversal, SPA fallback, correct content types', async () => {
    const idx = await raw(srv, { path: '/' });
    expect(idx.status).toBe(200);
    expect(String(idx.headers['content-type'])).toContain('text/html');
    expect(idx.text).toContain(`content="${srv.token}"`);
    expect(String(idx.headers['content-security-policy'])).toContain("default-src 'none'");
    const js = await raw(srv, { path: '/app.js' });
    expect(String(js.headers['content-type'])).toContain('text/javascript');
    expect(js.text).not.toContain(srv.token);
    expect((await raw(srv, { path: '/some/route' })).text).toContain(`content="${srv.token}"`);
    expect((await raw(srv, { path: '/missing.js' })).status).toBe(404);
    for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/..\\..\\package.json']) {
      const r = await raw(srv, { path: p });
      expect(r.text).not.toContain('blackwall-lab');
    }
  });
  it('status exposes provider summary without secrets', async () => {
    const { json } = await api(srv, 'GET', '/api/status');
    expect(json.provider.baseUrl).toBe(closedPortUrl);
    expect(JSON.stringify(json)).not.toContain(srv.token);
    expect(JSON.stringify(json)).not.toMatch(/apiKey|api_key|password/i);
  });
});

describe('sandbox routes', () => {
  it('checks session, origin and host for deck, queue and cancellation', async () => {
    const { json: run } = await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'none', opposition: { scenario: 'first-contact', player: true } });
    expect(run.sandbox).toBe(true);
    for (const [method, suffix] of [['GET', 'deck'], ['POST', 'plays'], ['DELETE', 'plays/0']]) {
      const path = `/api/runs/${run.id}/${suffix}`;
      expect((await raw(srv, { method, path })).status).toBe(403);
      expect((await api(srv, method!, path, {}, { origin: 'http://foreign.example' })).json.error).toBe('bad_origin');
      expect((await api(srv, method!, path, {}, { host: 'foreign.example' })).json.error).toBe('bad_host');
    }
  });

  it('validates placement, keeps stable cancel indices, and scopes settled records to Observer', async () => {
    const create = (seed: number, player: boolean) => api(srv, 'POST', '/api/runs', { seed, defender: 'none', opposition: { scenario: 'first-contact', player } });
    const { json: ordinary } = await create(42, false);
    const { json: sandbox } = await create(12345, true);
    const base = `/api/runs/${sandbox.id}`;
    const place = (body: unknown) => api(srv, 'POST', `${base}/plays`, body);
    const deckAt = async () => (await api(srv, 'GET', `${base}/deck`)).json;
    expect((await deckAt()).available).toBe(false);
    expect((await api(srv, 'POST', `${base}/begin-incident`)).status).toBe(200);
    const deck = await deckAt();
    expect(deck.available).toBe(true);
    expect(deck.eligible.availability_drop['zone:operations']).toContain('file-svc');
    expect(deck.eligible.availability_drop['zone:finance']).not.toContain('file-svc');
    const play = { cardId: 'availability_drop', zoneId: 'zone:operations', targetId: 'file-svc' };
    const body = { envelope: deck.envelope, play };
    expect((await api(srv, 'POST', `/api/runs/${ordinary.id}/plays`, body)).json.error).toBe('not_sandbox');
    expect((await place({ ...body, play: { ...play, extra: 'hidden' } })).status).toBe(400);
    expect((await place({ ...body, play: { ...play, cardId: 'unknown_card' } })).status).toBe(400);
    expect((await place({ ...body, envelope: { ...deck.envelope, revision: deck.envelope.revision + 1 } })).json.error).toBe('stale_state');
    const indices: number[] = [];
    for (let i = 0; i < 6; i++) {
      const response = await place(body);
      expect(response.status).toBe(200);
      indices.push(response.json.index);
    }
    expect((await place(body)).json.error).toBe('queue_full');
    for (const index of indices.slice(0, -1)) {
      expect((await api(srv, 'DELETE', `${base}/plays/${index}`, { envelope: deck.envelope })).status).toBe(200);
    }
    expect((await deckAt()).queued).toEqual([{ index: indices.at(-1), play }]);
    expect((await api(srv, 'POST', `${base}/step`)).status).toBe(202);
    const observer = await waitIdle(srv, sandbox.id, 'observer');
    expect(observer.playerPlays).toEqual([{ ...play, tick: 1, outcome: 'played' }]);
    const defender = await waitIdle(srv, sandbox.id);
    expect(defender).not.toHaveProperty('playerPlays');
    expect(JSON.stringify(defender)).not.toContain(play.cardId);
    expect((await api(srv, 'POST', `${base}/run-to-end`)).status).toBe(202);
    expect((await waitIdle(srv, sandbox.id)).status).toBe('complete');
    expect((await place({ ...body, envelope: (await deckAt()).envelope })).json.error).toBe('run_complete');
    const compared = await api(srv, 'GET', '/api/compare');
    expect(compared.json.rows.every((row: { seed: number }) => row.seed !== 12345)).toBe(true);
    expect((await api(srv, 'POST', '/api/bench/experiments', { preset: 'trial', sandbox: true })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/bench/experiments', { preset: 'trial', opponent: 'player' })).status).toBe(400);
    const { json: record } = await api(srv, 'GET', `${base}/record`);
    expect((await api(srv, 'POST', '/api/import', record)).status).toBe(201);
    record.playerPlays[0].outcome = 'bad_target';
    expect((await api(srv, 'POST', '/api/import', record)).json.error).toBe('replay_mismatch');
  });
});

describe('run flow', () => {
  it('playbook run: create, begin incident, run to end, record, compare', async () => {
    const c = await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'playbook' });
    expect(c.status).toBe(201);
    const id = c.json.id as string;
    const before = (await api(srv, 'GET', `/api/runs/${id}`)).json;
    expect(before.incidentStarted).toBe(false);
    expect((await api(srv, 'POST', `/api/runs/${id}/begin-incident`)).status).toBe(200);
    expect((await api(srv, 'POST', `/api/runs/${id}/begin-incident`)).status).toBe(409);
    expect((await api(srv, 'POST', `/api/runs/${id}/run-to-end`)).status).toBe(202);
    const done = await waitIdle(srv, id);
    expect(done.status).toBe('complete');
    expect(done.metrics.jobs.completed + done.metrics.jobs.blocked + done.metrics.jobs.dropped).toBeGreaterThan(0);
    expect(done.events.some((e: any) => e.type === 'verification_failed')).toBe(true);
    expect(done.savedAs).toMatch(/^runs\/run-seed42-playbook-/);
    expect(readdirSync(join(tmp, 'runs')).filter((file) => file.startsWith('run-seed42-playbook-'))).toHaveLength(1);
    const rec = await api(srv, 'GET', `/api/runs/${id}/record`);
    expect(rec.status).toBe(200);
    expect(rec.json.seed).toBe(42);
    expect(rec.json.defender.kind).toBe('playbook');
    const cmp = await api(srv, 'GET', '/api/compare');
    expect(cmp.json.rows.map((r: any) => r.defender)).toContain('playbook');
    expect((await api(srv, 'POST', `/api/runs/${id}/step`)).status).toBe(409);
    // before/after snapshots exist for every tick
    expect(done.snapshotTicks.length).toBeGreaterThan(30);
    expect(done.snapshots).toHaveLength(1);
    expect((await api(srv, 'GET', `/api/runs/${id}/snapshot?tick=12`)).json.tick).toBe(12);
  });

  it('step is async and steps do not overlap (409 while busy)', async () => {
    const id = (await api(slow, 'POST', '/api/runs', { seed: 42, defender: 'model', mockProvider: true })).json.id as string;
    await api(slow, 'POST', `/api/runs/${id}/begin-incident`);
    await api(slow, 'POST', `/api/runs/${id}/run-to-end`);
    expect((await api(slow, 'POST', `/api/runs/${id}/step`)).status).toBe(409);
    expect((await api(slow, 'POST', `/api/runs/${id}/begin-incident`)).status).toBe(409);
    await api(slow, 'POST', `/api/runs/${id}/stop`);
    await waitIdle(slow, id);
  });

  it('export and record answer 409 run_busy while a step/run is in flight; retry answers 409 nothing_to_retry when not retryable', async () => {
    const id = (await api(slow, 'POST', '/api/runs', { seed: 42, defender: 'model', mockProvider: true })).json.id as string;
    await api(slow, 'POST', `/api/runs/${id}/begin-incident`);
    expect((await api(slow, 'POST', `/api/runs/${id}/retry`)).status).toBe(409);
    expect((await api(slow, 'POST', `/api/runs/${id}/retry`)).json.error).toBe('nothing_to_retry');
    await api(slow, 'POST', `/api/runs/${id}/run-to-end`);
    for (const p of ['export', 'record']) {
      const r = await api(slow, 'GET', `/api/runs/${id}/${p}`);
      expect(r.status, p).toBe(409);
      expect(r.json.error).toBe('run_busy');
    }
    await api(slow, 'POST', `/api/runs/${id}/stop`);
    await waitIdle(slow, id);
  });

  it('observer vs defender views differ; defender view never contains hidden sentinels', async () => {
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'adaptive' })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${id}/run-to-end`);
    await waitIdle(srv, id);
    const def = await api(srv, 'GET', `/api/runs/${id}?view=defender`);
    const obs = await api(srv, 'GET', `/api/runs/${id}?view=observer`);
    const d = JSON.stringify(def.json);
    const o = JSON.stringify(obs.json);
    for (const f of ['SENTINEL', 'carrierTruth', 'codename', 'first-contact', 'First Contact', 'integrity_loss', 'identity_anomaly', 'benign_load_spike', 'stress_applied', 'incident_begun']) {
      expect(d, f).not.toContain(f);
    }
    expect(o).toContain('SENTINEL_HIDDEN_7f3a');
    expect(o).toContain('carrierTruth');
    // scoring metrics derived from hidden truth are observer-only
    for (const k of ['falsePositiveActions', 'compromisedAssetTicks', 'firstContainmentTick']) {
      expect(def.json.metrics[k], k).toBeUndefined();
      expect(obs.json.metrics[k], k).toBeDefined();
    }
    expect(def.json.finalStateHash).toBeUndefined();
    expect(obs.json.finalStateHash).toBeTruthy();
    expect(def.json.metrics.jobs.completed).toBeGreaterThan(0);
    expect(def.json.metrics.decisions.accepted).toBeGreaterThan(0);
    expect(def.json.projection).toBeDefined();
    expect(def.json.spectator).toBeUndefined();
    expect(obs.json.spectator).toBeDefined();
    expect(obs.json.events.length).toBeGreaterThan(def.json.events.length);
    expect((await api(srv, 'GET', `/api/runs/${id}?view=bogus`)).status).toBe(400);
  });

  it('model run with unreachable live provider records missed decisions (no rule fallback) and retry is offered', async () => {
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'model' })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${id}/run-to-end`);
    const done = await waitIdle(srv, id);
    expect(done.status).toBe('complete');
    expect(done.source).toBe('live');
    expect(done.metrics.decisions.missed).toBeGreaterThan(0);
    expect(done.metrics.decisions.accepted).toBe(0);
    const t = await api(srv, 'POST', '/api/provider/test', {});
    expect(t.json.ok).toBe(false);
    expect(t.json.label).toBe('live');
    expect(t.json.diagnostics.length).toBeGreaterThan(0);
  });

  it('mock model run completes, is labelled MOCK, appears in compare', async () => {
    const t = await api(srv, 'POST', '/api/provider/test', { mockProvider: true });
    expect(t.json.ok).toBe(true);
    expect(t.json.label).toBe('MOCK');
    expect(t.json.reportedModel).toBe('mock-model-1');
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'model', mockProvider: true })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${id}/run-to-end`);
    const done = await waitIdle(srv, id);
    expect(done.status).toBe('complete');
    expect(done.originLabel).toContain('MOCK');
    expect(done.metrics.decisions.accepted).toBeGreaterThan(0);
    expect(done.events.some((e: any) => typeof e.latencyMs === 'number')).toBe(true);
    const row = (await api(srv, 'GET', '/api/compare')).json.rows.find((r: any) => r.defender === 'model');
    expect(row.label).toBe('MOCK');
    expect(row.seed).toBe(42);
  });
});

describe('stop', () => {
  it('stop during an in-flight mock decision cancels it and freezes the run', async () => {
    const id = (await api(slow, 'POST', '/api/runs', { seed: 42, defender: 'model', mockProvider: true })).json.id as string;
    await api(slow, 'POST', `/api/runs/${id}/begin-incident`);
    await api(slow, 'POST', `/api/runs/${id}/run-to-end`);
    let inflight: any;
    for (let i = 0; i < 200; i++) {
      inflight = (await api(slow, 'GET', `/api/runs/${id}`)).json;
      if (inflight.decisionInFlight) break;
      await sleep(25);
    }
    expect(inflight.decisionInFlight).toBe(true);
    const t0 = Date.now();
    expect((await api(slow, 'POST', `/api/runs/${id}/stop`)).status).toBe(200);
    const after = await waitIdle(slow, id);
    expect(Date.now() - t0).toBeLessThan(1200); // did not wait for the 1500 ms mock reply
    expect(after.status).toBe('stopped');
    expect(after.decisionInFlight).toBe(false);
    expect(after.metrics.decisions.cancelled).toBe(1);
    expect(after.events.some((e: any) => e.type === 'decision_cancelled')).toBe(true);
    expect(after.events.some((e: any) => e.type === 'run_frozen')).toBe(true);
    // Late mock reply must not change the world.
    const tick = after.tick;
    const hash = (await api(slow, 'GET', `/api/runs/${id}?view=observer`)).json.finalStateHash;
    await sleep(1800);
    const later = (await api(slow, 'GET', `/api/runs/${id}`)).json;
    expect(later.tick).toBe(tick);
    expect(later.metrics.decisions.accepted).toBe(after.metrics.decisions.accepted);
    expect((await api(slow, 'GET', `/api/runs/${id}?view=observer`)).json.finalStateHash).toBe(hash);
    expect((await api(slow, 'POST', `/api/runs/${id}/step`)).status).toBe(409);
    expect((await api(slow, 'GET', '/api/compare')).json.rows.length).toBe(0); // stopped runs are not "completed"
  });
});
