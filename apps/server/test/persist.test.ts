import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../src/app';

let tmp: string;
let dataDir: string;
let srv: RunningServer;
const open: RunningServer[] = [];

function raw(s: RunningServer, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: s.port, method: opts.method ?? 'GET', path: opts.path,
      headers: { host: `127.0.0.1:${s.port}`, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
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
const api = async (s: RunningServer, method: string, path: string, body?: unknown) => {
  const r = await raw(s, { method, path, headers: { 'x-blackwall-session': s.token }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  let json: any;
  try { json = JSON.parse(r.text); } catch { json = undefined; }
  return { status: r.status, json, text: r.text, headers: r.headers };
};
const postRaw = (s: RunningServer, path: string, body: string) => raw(s, { method: 'POST', path, headers: { 'x-blackwall-session': s.token }, body });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitIdle(s: RunningServer, id: string, view = 'defender'): Promise<any> {
  for (let i = 0; i < 600; i++) {
    const { json } = await api(s, 'GET', `/api/runs/${id}?view=${view}`);
    if (json.activity === 'idle') return json;
    await sleep(20);
  }
  throw new Error('run never went idle');
}
async function stepN(s: RunningServer, id: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    expect((await api(s, 'POST', `/api/runs/${id}/step`)).status).toBe(202);
    await waitIdle(s, id);
  }
}
const start = async (dir = dataDir) => {
  const s = await startServer({ port: 0, webDist: join(tmp, 'dist'), runsDir: join(tmp, 'runs'), dataDir: dir });
  open.push(s);
  return s;
};
const GEN = { preset: 'generated', seed: 3, size: 50, template: 'finance' };

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-persist-'));
  dataDir = join(tmp, 'data');
  srv = await start();
});
afterAll(async () => {
  for (const s of open) await s.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
});

describe('persistence', () => {
  it('survives a server restart: save, close, reopen, list, load (hash verified), keep stepping', async () => {
    const a = await start(join(tmp, 'data-restart'));
    const id = (await api(a, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: GEN })).json.id as string;
    await api(a, 'POST', `/api/runs/${id}/begin-incident`);
    await stepN(a, id, 6);
    const saved = await api(a, 'POST', `/api/runs/${id}/save`, { label: 'mid run' });
    expect(saved.status).toBe(201);
    const saveId = saved.json.id as string;
    const before = (await api(a, 'GET', `/api/runs/${id}?view=observer`)).json;
    await a.close();

    const b = await start(join(tmp, 'data-restart'));
    const list = (await api(b, 'GET', '/api/saves')).json.saves as any[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: saveId, tick: 6, label: 'mid run', defender: 'adaptive', source: 'rules', orgHash: before.org.orgHash });
    expect(list[0].record_json).toBeUndefined();
    const loaded = await api(b, 'POST', `/api/saves/${saveId}/load`);
    expect(loaded.status).toBe(201);
    const nid = loaded.json.id as string;
    const view = (await api(b, 'GET', `/api/runs/${nid}?view=observer`)).json;
    expect(view.tick).toBe(6);
    expect(view.finalStateHash).toBe(before.finalStateHash);
    expect(view.snapshotTicks).toEqual([0, 1, 2, 3, 4, 5, 6]); // ticks 0..6 regenerated
    expect(view.snapshots).toHaveLength(1);
    for (const t of view.snapshotTicks) expect(typeof (await api(b, 'GET', `/api/runs/${nid}/snapshot?tick=${t}&view=observer`)).json.stateHash).toBe('string');
    expect(view.incidentStarted).toBe(true);
    await stepN(b, nid, 3);
    expect((await waitIdle(b, nid)).tick).toBe(9);
    await b.close();
  });
  it('answers 404 for unknown saves and runs', async () => {
    expect((await api(srv, 'POST', '/api/saves/nope/load')).status).toBe(404);
    expect((await api(srv, 'POST', '/api/runs/nope/save', {})).status).toBe(404);
  });
});

describe('branching via the API', () => {
  it('branches at tick 8 of a tick-15 run; parent unaffected, lineage shown', async () => {
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'none' })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await stepN(srv, id, 15);
    const parentBefore = (await api(srv, 'GET', `/api/runs/${id}?view=observer`)).json;
    expect((await api(srv, 'POST', `/api/runs/${id}/branch`, { atTick: 16, defender: 'playbook' })).status).toBe(400);
    expect((await api(srv, 'POST', `/api/runs/${id}/branch`, { atTick: -1, defender: 'playbook' })).status).toBe(400);
    const br = await api(srv, 'POST', `/api/runs/${id}/branch`, { atTick: 8, defender: 'playbook' });
    expect(br.status).toBe(201);
    const bid = br.json.id as string;
    const bv = (await api(srv, 'GET', `/api/runs/${bid}?view=observer`)).json;
    expect(bv.tick).toBe(8);
    expect(bv.lineage).toMatchObject({ parentRunId: parentBefore.engineRunId, branchTick: 8 });
    expect(bv.engineRunId).toMatch(new RegExp(`^${parentBefore.engineRunId}-b[0-9a-f]{8}$`));
    expect(bv.lineage.parentHashAtTick).toBe((await api(srv, 'GET', `/api/runs/${id}/snapshot?tick=8&view=observer`)).json.stateHash);
    expect(bv.parentId).toBe(id);
    await stepN(srv, bid, 2);
    expect((await waitIdle(srv, bid)).tick).toBe(10);
    const parentAfter = (await api(srv, 'GET', `/api/runs/${id}?view=observer`)).json;
    expect(parentAfter.tick).toBe(15);
    expect(parentAfter.finalStateHash).toBe(parentBefore.finalStateHash);
  });
});

describe('opposition', () => {
  it('keeps scenario details in the observer view and preserves them across persistence', async () => {
    const catalog = await api(srv, 'GET', '/api/scenarios');
    expect(catalog.status).toBe(200);
    expect(catalog.json).toMatchObject({ difficulties: ['easy', 'normal', 'hard', 'progressive'], opponents: ['scripted', 'random', 'adaptive', 'model'] });
    expect(catalog.json.scenarios).toContainEqual({ id: 'compound-storm' });
    expect(catalog.json.scenarios.every((scenario: object) => Object.keys(scenario).join() === 'id')).toBe(true);
    const setup = { seed: 42, defender: 'adaptive', org: GEN, opposition: { scenario: 'compound-storm' } };
    expect((await api(srv, 'POST', '/api/runs', { ...setup, opposition: { ...setup.opposition, opponent: 'external-tool' } })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/runs', { ...setup, opposition: { ...setup.opposition, label: 'unexpected' } })).status).toBe(400);
    const created = await api(srv, 'POST', '/api/runs', setup);
    expect(created.status).toBe(201);
    const path = `/api/runs/${created.json.id}`;
    await api(srv, 'POST', `${path}/begin-incident`);
    await stepN(srv, created.json.id, 8);
    const observer = await api(srv, 'GET', `${path}?view=observer`);
    const summary = observer.json.opposition;
    expect(summary).toMatchObject({ scenario: 'compound-storm', mode: 'coordinated' });
    expect(summary.plays.length).toBeGreaterThan(0);
    const defender = await api(srv, 'GET', `${path}?view=defender`);
    const snapshot = await api(srv, 'GET', `${path}/snapshot?tick=8&view=defender`);
    expect(snapshot.status).toBe(200);
    for (const result of [defender, snapshot]) {
      expect(result.json).not.toHaveProperty('opposition');
      expect(result.text).not.toContain('compound-storm');
      expect(result.text).not.toContain(summary.label);
      expect(result.text).not.toContain(summary.plays[0].cardId);
    }
    const saved = await api(srv, 'POST', `${path}/save`);
    expect(saved.status).toBe(201);
    const loaded = await api(srv, 'POST', `/api/saves/${saved.json.id}/load`);
    expect(loaded.status).toBe(201);
    expect((await api(srv, 'GET', `/api/runs/${loaded.json.id}?view=observer`)).json.opposition).toEqual(summary);
    const branch = await api(srv, 'POST', `${path}/branch`, { atTick: 8, defender: 'none' });
    expect(branch.status).toBe(201);
    expect((await api(srv, 'GET', `/api/runs/${branch.json.id}?view=observer`)).json.opposition).toEqual(summary);

    const exported = await api(srv, 'GET', `${path}/export`);
    expect(exported.status).toBe(200);
    expect(exported.json.opposition).toEqual(summary);
    const tampered = { ...exported.json, opposition: { ...summary, harmDealt: summary.harmDealt + 1 } };
    expect((await api(srv, 'POST', '/api/import', tampered)).json.error).toBe('replay_mismatch');
    expect((await api(srv, 'POST', '/api/import', exported.json)).status).toBe(201);
  });
});

describe('Phase 04 harness', () => {
  it('inspects mixed roles through HTTP, resumes a saved prefix, and validates the exported choices', async () => {
    const created = await api(srv, 'POST', '/api/runs', {
      seed: 41, defender: 'specialists', mockProvider: true, opposition: { scenario: 'adaptive-duel', opponent: 'model' }, harness: { visibility: 'sensors' },
    });
    expect(created.status, created.text).toBe(201);
    const path = `/api/runs/${created.json.id}`;
    expect((await api(srv, 'POST', `${path}/begin-incident`)).status).toBe(200);
    expect((await api(srv, 'POST', `${path}/run-to-end`)).status).toBe(202);
    const completed = await waitIdle(srv, created.json.id, 'observer');
    expect(completed.status).toBe('complete');
    expect(completed.tick).toBe(40);
    const defender = await api(srv, 'GET', `${path}/roles?tick=${completed.decisions[0].tick}&view=defender`);
    const observer = await api(srv, 'GET', `${path}/roles?tick=1&view=observer`);
    expect(defender.json).not.toHaveProperty('opposition');
    expect(defender.json.decisions[0].roles.map((role: { role: string }) => role.role)).toEqual(['analyst', 'coordinator']);
    expect(observer.json.opposition[0].result.play.cardId).toBe('integrity_drain');
    expect(observer.json.effects[0].reward).toBeTypeOf('number');
    const exported = await api(srv, 'GET', `${path}/export`);
    expect(exported.json.config.harness.visibility).toBe('sensors');
    expect((await api(srv, 'POST', '/api/import', exported.json)).status).toBe(201);
    expect((await api(srv, 'POST', '/api/import', { ...exported.json, oppositionDecisions: exported.json.oppositionDecisions.slice(1) })).json.error).toBe('replay_mismatch');
    const branch = await api(srv, 'POST', `${path}/branch`, { atTick: 7, defender: 'hybrid', mockProvider: true });
    expect(branch.status, branch.text).toBe(201);
    const branchPath = `/api/runs/${branch.json.id}`;
    const saved = await api(srv, 'POST', `${branchPath}/save`);
    const load = await api(srv, 'POST', `/api/saves/${saved.json.id}/load`);
    expect(load.status, load.text).toBe(201);
    expect(load.json.tick).toBe(7);
    const stepped = await api(srv, 'POST', `/api/runs/${load.json.id}/step`);
    expect(stepped.status).toBe(202);
    expect((await waitIdle(srv, load.json.id)).tick).toBe(8);
  });

  it('validates lessons independently, persists promotion and rollback, and pins the frozen snapshot', async () => {
    const dir = join(tmp, 'lesson-restart');
    const a = await start(dir);
    const lesson = { failed: 'restrict', counter: 'integrity', prefer: 'release' };
    const bad = await api(a, 'POST', '/api/lessons/validate', { lesson: { ...lesson, counter: 'availability' } });
    expect(bad.json.passed).toBe(false);
    expect((await api(a, 'POST', '/api/lessons/promote', { id: bad.json.id })).status).toBe(409);
    const first = await api(a, 'POST', '/api/lessons/validate', { lesson });
    const second = await api(a, 'POST', '/api/lessons/validate', { lesson });
    expect(first.json.passed).toBe(true);
    expect(first.json.trials.map((trial: { seed: number }) => trial.seed)).toEqual([2101, 2102, 2103]);
    expect((await api(a, 'GET', '/api/lessons')).json.active).toBeNull();
    expect((await api(a, 'POST', '/api/lessons/promote', { id: first.json.id })).json.active).toBe(first.json.id);
    const options = { seed: 3101, defender: 'model', mockProvider: true, harness: { visibility: 'sensors', memory: 'frozen', snapshot: first.json.id } };
    const created = await api(a, 'POST', '/api/runs', options);
    expect(created.status, created.text).toBe(201);
    const path = `/api/runs/${created.json.id}`;
    await api(a, 'POST', '/api/lessons/promote', { id: second.json.id });
    await api(a, 'POST', `${path}/begin-incident`);
    await stepN(a, created.json.id, 2);
    const record = (await api(a, 'GET', `${path}/record`)).json;
    expect(record.config.harness.snapshot).toBe(first.json.id);
    const input = record.decisions.flatMap((decision: any) => decision.roles).find((role: any) => role?.input)?.input;
    expect(JSON.parse(input.user).lessons).toEqual(lesson);
    await a.close();
    const b = await start(dir);
    expect((await api(b, 'GET', '/api/lessons')).json.active).toBe(second.json.id);
    expect((await api(b, 'POST', '/api/lessons/promote', { id: first.json.id })).json.active).toBe(first.json.id);
  });

  it('binds remote preview to session consent and omits credentials from settings and test responses', async () => {
    const preview = await api(srv, 'POST', '/api/providers/preview', { id: 'cloud', kind: 'openai', model: 'test-model', inputMicrosPerMillion: 1000, outputMicrosPerMillion: 2000 });
    expect(preview.json.remote).toBe(true);
    expect(preview.json.sample).toHaveProperty('defender');
    const secret = 'synthetic-credential-for-tests';
    expect((await api(srv, 'POST', '/api/providers/activate', { previewId: preview.json.previewId, consent: false, credential: secret })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/providers/activate', { previewId: preview.json.previewId, consent: true, credential: secret })).status).toBe(201);
    expect((await api(srv, 'GET', '/api/providers')).text).not.toContain(secret);
    expect((await api(srv, 'POST', '/api/providers/cloud/test', { maxSpendMicros: 1000 })).status).toBe(403);
    expect((await api(srv, 'POST', '/api/providers/activate', { previewId: preview.json.previewId, consent: true, credential: secret })).status).toBe(409);
    expect((await api(srv, 'DELETE', '/api/providers/cloud')).status).toBe(200);
  });
});

describe('import / export', () => {
  async function completeRun(): Promise<{ id: string; record: any }> {
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: GEN })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${id}/run-to-end`);
    await waitIdle(srv, id);
    const ex = await api(srv, 'GET', `/api/runs/${id}/export`);
    expect(String(ex.headers['content-disposition'])).toContain('attachment');
    return { id, record: JSON.parse(ex.text) };
  }
  it('imports a valid export, and each invalid body is rejected with nothing stored', async () => {
    const { record } = await completeRun();
    const count = async () => ((await api(srv, 'GET', '/api/saves')).json.saves as any[]).length;
    const c0 = await count();
    const bad: [string, string, number][] = [
      ['junk', 'this is not json', 400],
      ['array', '[]', 400],
      ['wrong schema', JSON.stringify({ ...record, schema: 'blackwall.run/9' }), 400],
      ['unknown key', JSON.stringify({ ...record, shell: 'rm -rf' }), 400],
      ['unknown nested key', JSON.stringify({ ...record, config: { ...record.config, extra: 1 } }), 400],
      ['unknown curated org', JSON.stringify({ ...record, config: { ...record.config, org: { kind: 'curated', id: 'nope' } } }), 400],
      ['out-of-range org size', JSON.stringify({ ...record, config: { ...record.config, org: { ...record.config.org, size: 99999 } } }), 400],
      ['org hash mismatch', JSON.stringify({ ...record, orgHash: 'f'.repeat(64) }), 400],
      ['different generated org', JSON.stringify({ ...record, config: { ...record.config, org: { ...record.config.org, seed: 4 } } }), 400],
      ['tampered final hash', JSON.stringify({ ...record, finalStateHash: 'a'.repeat(64) }), 400],
      ['tampered decision', JSON.stringify({ ...record, decisions: record.decisions.slice(1) }), 400],
      ['oversize', JSON.stringify({ pad: 'x'.repeat(8 * 1024 * 1024 + 1024) }), 413],
    ];
    for (const [name, body, status] of bad) {
      const r = await postRaw(srv, '/api/import', body);
      expect(r.status, name).toBe(status);
      expect(JSON.parse(r.text).error, name).toBeTruthy();
    }
    expect(await count()).toBe(c0);
    // 16 KiB still applies elsewhere
    expect((await postRaw(srv, '/api/runs', JSON.stringify({ seed: 1, defender: 'none', pad: 'x'.repeat(40000) }))).status).toBe(413);
    const ok = await postRaw(srv, '/api/import', JSON.stringify(record));
    expect(ok.status, ok.text).toBe(201);
    expect(await count()).toBe(c0 + 1);
    const loaded = await api(srv, 'POST', `/api/saves/${JSON.parse(ok.text).id}/load`);
    expect(loaded.status).toBe(201);
    const v = (await api(srv, 'GET', `/api/runs/${loaded.json.id}?view=observer`)).json;
    expect(v.status).toBe('complete');
    expect(v.finalStateHash).toBe(record.finalStateHash);
    // view-only: cannot step a loaded complete run
    expect((await api(srv, 'POST', `/api/runs/${loaded.json.id}/step`)).status).toBe(409);
  });
  it('imports a v1 record by migrating it (legacy event-match replay)', async () => {
    const { record } = await completeRun();
    const first = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'playbook' })).json.id as string;
    await api(srv, 'POST', `/api/runs/${first}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${first}/run-to-end`);
    await waitIdle(srv, first);
    const rec = JSON.parse((await api(srv, 'GET', `/api/runs/${first}/export`)).text);
    const { orgHash: _o, legacy: _l, tickHashes: _t, ...rest } = rec;
    const v1 = { ...rest, schema: 'blackwall.run/1', config: { episodeLength: rec.config.episodeLength, actionBudget: rec.config.actionBudget, incidentAtTick: rec.config.incidentAtTick } };
    const r = await postRaw(srv, '/api/import', JSON.stringify(v1));
    expect(r.status, r.text).toBe(201);
    expect(record.schema).toBe('blackwall.run/2');
  });
});

describe('fixture routes (operator only)', () => {
  it('reports support and runs the disposable validation', async () => {
    const st = await api(srv, 'GET', '/api/fixture/status');
    expect(st.json.supported).toBe(true);
    const run = await api(srv, 'POST', '/api/fixture/run');
    expect(run.status).toBe(200);
    expect(run.json.status).toBe('passed');
    expect((await api(srv, 'GET', '/api/fixture/status')).json.last.status).toBe('passed');
  }, 60000);
});

describe('org preview and generated runs', () => {
  it('previews counts with no binding; rejects out-of-range sizes', async () => {
    const p = await api(srv, 'GET', '/api/orgs/preview?preset=generated&seed=7&size=50&template=finance');
    expect(p.status).toBe(200);
    expect(p.json.assets).toBeGreaterThan(30);
    expect(p.json.orgHash).toMatch(/^[0-9a-f]{16,}$/);
    expect(p.json.departments).toBeGreaterThan(0);
    expect(JSON.stringify(p.json)).not.toMatch(/binding|carrier|SENTINEL/);
    expect((await api(srv, 'GET', '/api/orgs/preview?preset=generated&seed=7&size=50&template=finance')).json.orgHash).toBe(p.json.orgHash);
    expect((await api(srv, 'GET', '/api/orgs/preview?preset=generated&seed=7&size=5&template=finance')).status).toBe(400);
    expect((await api(srv, 'GET', '/api/orgs/preview?preset=generated&seed=7&size=50&template=nope')).status).toBe(400);
    expect((await api(srv, 'POST', '/api/runs', { seed: 1, defender: 'none', org: { ...GEN, size: 5 } })).status).toBe(400);
    expect((await api(srv, 'POST', '/api/runs', { seed: 1, defender: 'none', org: { ...GEN, extra: 1 } })).status).toBe(400);
  });
  it('defender view of a generated org carries no binding, sentinel or card ids; observer carries the binding', async () => {
    const id = (await api(srv, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: GEN })).json.id as string;
    await api(srv, 'POST', `/api/runs/${id}/begin-incident`);
    await api(srv, 'POST', `/api/runs/${id}/run-to-end`);
    await waitIdle(srv, id);
    const def = await api(srv, 'GET', `/api/runs/${id}?view=defender`);
    const obs = (await api(srv, 'GET', `/api/runs/${id}?view=observer`)).json;
    const binding = obs.binding;
    expect(binding.primary.carrierId).toBeTruthy();
    for (const f of ['SENTINEL', 'carrierTruth', 'codename', 'binding', 'carrierId', 'decoySessionId', 'backupDefaultId', 'integrity_loss', 'stress_applied', 'incident_begun']) {
      expect(def.text, f).not.toContain(f);
    }
    // card ids are hidden truth (asset ids are visible inventory, so the carrier asset id itself may appear)
    const cardIds = (obs.spectator.hidden.cards as { id: string }[]).map((c) => c.id);
    expect(cardIds.length).toBeGreaterThan(0);
    for (const cid of cardIds) expect(def.text, cid).not.toContain(`"${cid}"`);
    expect(def.json.org.staff.length).toBeGreaterThan(0);
    expect(def.json.org.jobs[0]).toHaveProperty('due');
    expect(def.json.graph.length).toBeGreaterThan(30);
    expect(def.json.snapshots[0].traffic).toBeDefined();
    expect(def.json.snapshots.every((s: any) => s.stateHash === undefined)).toBe(true);
    expect(obs.snapshots.every((s: any) => typeof s.stateHash === 'string')).toBe(true);
  });
});

describe('security of the new routes', () => {
  it('require the session token', async () => {
    const posts = ['/api/runs/abc/save', '/api/runs/abc/branch', '/api/saves/abc/load', '/api/import', '/api/fixture/run'];
    for (const p of posts) expect((await raw(srv, { method: 'POST', path: p, body: '{}' })).status, p).toBe(403);
    for (const p of ['/api/saves', '/api/runs/abc/export', '/api/orgs/preview?preset=first-contact', '/api/fixture/status']) {
      expect((await raw(srv, { path: p })).status, p).toBe(403);
    }
    const bad = await raw(srv, { method: 'POST', path: '/api/import', headers: { 'x-blackwall-session': srv.token, origin: 'http://evil.example' }, body: '{}' });
    expect(bad.status).toBe(403);
  });
});
