import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Run } from '../../../packages/core/src/index';
import { startServer, type RunningServer } from '../src/app';
import { SAVES_LIST_LIMIT, SAVES_QUOTA, Store } from '../src/store';

let tmp: string;
const open: RunningServer[] = [];

function raw(s: RunningServer, opts: { method?: string; path: string; body?: string }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: s.port, method: opts.method ?? 'GET', path: opts.path,
      headers: { host: `127.0.0.1:${s.port}`, 'x-blackwall-session': s.token, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
const api = async (s: RunningServer, method: string, path: string, body?: unknown) => {
  const r = await raw(s, { method, path, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  let json: any;
  try { json = JSON.parse(r.text); } catch { json = undefined; }
  return { status: r.status, json, text: r.text };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitIdle(s: RunningServer, id: string, view = 'defender'): Promise<any> {
  for (let i = 0; i < 600; i++) {
    const { json } = await api(s, 'GET', `/api/runs/${id}?view=${view}`);
    if (json.activity === 'idle') return json;
    await sleep(20);
  }
  throw new Error('run never went idle');
}
const start = async (dataDir: string) => {
  const s = await startServer({ port: 0, webDist: join(tmp, 'dist'), runsDir: join(tmp, 'runs'), dataDir });
  open.push(s);
  return s;
};
const GEN = { preset: 'generated', seed: 7, size: 50, template: 'finance' };

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-review-'));
  mkdirSync(join(tmp, 'dist'));
  writeFileSync(join(tmp, 'dist', 'index.html'), '<!doctype html><meta name="blackwall-session" content="__BLACKWALL_SESSION__">');
});
afterAll(async () => {
  for (const s of open) await s.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
});

async function exported(s: RunningServer, steps: number | 'end'): Promise<any> {
  const id = (await api(s, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: GEN })).json.id as string;
  await api(s, 'POST', `/api/runs/${id}/begin-incident`);
  if (steps === 'end') {
    await api(s, 'POST', `/api/runs/${id}/run-to-end`);
    await waitIdle(s, id);
  } else {
    for (let i = 0; i < steps; i++) {
      await api(s, 'POST', `/api/runs/${id}/step`);
      await waitIdle(s, id);
    }
  }
  return JSON.parse((await api(s, 'GET', `/api/runs/${id}/export`)).text);
}

describe('import forgeries are rejected (replay + full comparison)', () => {
  it('rejects tail decisions, cancelled decisions, tampered events/hashes, forged final hash; counts nothing stored', async () => {
    const s = await start(join(tmp, 'd1'));
    const done = await exported(s, 'end');
    const mid = await exported(s, 7);
    const count = async () => ((await api(s, 'GET', '/api/saves')).json.saves as any[]).length;
    const c0 = await count();
    const post = (rec: unknown) => raw(s, { method: 'POST', path: '/api/import', body: JSON.stringify(rec) });
    const wait = { action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: 99 };
    const last = done.config.episodeLength;
    const evilTail = { tick: last, revision: 1, origin: 'model:evil', status: 'accepted', candidate: wait, latencyMs: 0, attempts: 0 };
    const cancelled = { tick: 3, revision: 1, origin: 'model:evil', status: 'cancelled', latencyMs: 0, attempts: 0 };
    const midTick = Math.max(...Object.keys(mid.tickHashes).map(Number));
    const evIdx = done.events.findIndex((e: any) => e.type === 'decision_accepted' || e.type === 'job_completed');
    const forged: [string, unknown][] = [
      ['extra accepted tail decision', { ...done, decisions: [...done.decisions, evilTail] }],
      ['extra cancelled decision', { ...done, decisions: [...done.decisions, cancelled] }],
      ['tampered event data', { ...done, events: done.events.map((e: any, i: number) => (i === evIdx ? { ...e, data: { ...e.data, forged: true } } : e)) }],
      ['bad intermediate tickHash', { ...done, tickHashes: { ...done.tickHashes, 5: 'b'.repeat(64) } }],
      ['forged finalStateHash on an in-progress record', { ...mid, finalStateHash: 'c'.repeat(64) }],
      ['bad intermediate tickHash (in-progress)', { ...mid, tickHashes: { ...mid.tickHashes, 2: 'd'.repeat(64) } }],
      ['forged origin on a decision', { ...done, decisions: done.decisions.map((d: any, i: number) => (i === 0 ? { ...d, origin: 'model:evil' } : d)) }],
      ['episodeLength over the import cap', { ...done, config: { ...done.config, episodeLength: 201 } }],
    ];
    for (const [name, rec] of forged) {
      const r = await post(rec);
      expect(r.status, `${name}: ${r.text}`).toBe(400);
    }
    expect(await count()).toBe(c0);
    // the untampered records still import
    expect((await post(done)).status).toBe(201);
    expect((await post(mid)).status).toBe(201);
  });

  it('forged telemetry / source=live is accepted only as provenance imported and is never shown as live', async () => {
    const s = await start(join(tmp, 'd2'));
    const mid = await exported(s, 7);
    const forged = {
      ...mid, defender: { ...mid.defender, source: 'live' },
      decisions: mid.decisions.map((d: any) => ({ ...d, latencyMs: 1, reportedModel: 'forged-model', usage: { promptTokens: 1, completionTokens: 1 } })),
    };
    const r = await raw(s, { method: 'POST', path: '/api/import', body: JSON.stringify({ ...forged, lineage: { parentRunId: 'x', branchTick: 1, parentHashAtTick: 'y' } }) });
    expect(r.status, r.text).toBe(201);
    const sid = JSON.parse(r.text).id as string;
    const list = (await api(s, 'GET', '/api/saves')).json.saves as any[];
    const row = list.find((x) => x.id === sid);
    expect(row).toMatchObject({ provenance: 'imported', source: 'imported' });
    expect(row.parentId).toBeNull(); // unverifiable lineage is dropped
    const loaded = await api(s, 'POST', `/api/saves/${sid}/load`);
    expect(loaded.status).toBe(201);
    const v = (await api(s, 'GET', `/api/runs/${loaded.json.id}`)).json;
    expect(v.provenance).toBe('imported');
    expect(v.source).toBe('imported');
    expect(v.originLabel).toContain('imported (unverified telemetry)');
    expect(v.originLabel).not.toMatch(/live/);
    expect(v.lineage).toBeNull();
    // a branch or re-save of an imported run stays imported
    const br = await api(s, 'POST', `/api/runs/${loaded.json.id}/branch`, { atTick: 3, defender: 'playbook' });
    expect(br.status).toBe(201);
    expect((await api(s, 'GET', `/api/runs/${br.json.id}`)).json.provenance).toBe('imported');
    const re = await api(s, 'POST', `/api/runs/${loaded.json.id}/save`, {});
    const row2 = ((await api(s, 'GET', '/api/saves')).json.saves as any[]).find((x) => x.id === re.json.id);
    expect(row2).toMatchObject({ provenance: 'imported' });
    // locally recorded saves stay local
    const idLocal = (await api(s, 'POST', '/api/runs', { seed: 1, defender: 'playbook' })).json.id as string;
    const sv = await api(s, 'POST', `/api/runs/${idLocal}/save`, {});
    expect(((await api(s, 'GET', '/api/saves')).json.saves as any[]).find((x) => x.id === sv.json.id)).toMatchObject({ provenance: 'local', source: 'rules' });
  });
});

describe('quotas, uniqueness, snapshots', () => {
  it('caps the saves list at 200 and answers 409 saves_quota at 500 for save and import', async () => {
    const dir = join(tmp, 'd3');
    const st = new Store(dir);
    const rec = new Run({ seed: 1, decider: null, incidentAt: null, episodeLength: 2 }).record();
    for (let i = 0; i < SAVES_QUOTA; i++) st.save(rec, { source: 'rules', defender: 'none', tick: 0 });
    expect(() => st.save(rec, { source: 'rules', defender: 'none', tick: 0 })).toThrow(/quota/);
    expect(st.list()).toHaveLength(SAVES_LIST_LIMIT);
    st.close();
    const s = await start(dir);
    expect((await api(s, 'GET', '/api/saves')).json.saves).toHaveLength(SAVES_LIST_LIMIT);
    const id = (await api(s, 'POST', '/api/runs', { seed: 1, defender: 'playbook' })).json.id as string;
    const sv = await api(s, 'POST', `/api/runs/${id}/save`, {});
    expect(sv.status).toBe(409);
    expect(sv.json.error).toBe('saves_quota');
    const s2 = await start(join(tmp, 'd3b'));
    const rec2 = await exported(s2, 4);
    const s3 = await start(dir);
    const imp = await raw(s3, { method: 'POST', path: '/api/import', body: JSON.stringify(rec2) });
    expect(imp.status).toBe(409);
    expect(JSON.parse(imp.text).error).toBe('saves_quota');
  });

  it('engine run ids are unique across loads and across branches after a restart', async () => {
    const dir = join(tmp, 'd4');
    const a = await start(dir);
    const id = (await api(a, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: GEN })).json.id as string;
    await api(a, 'POST', `/api/runs/${id}/begin-incident`);
    for (let i = 0; i < 8; i++) { await api(a, 'POST', `/api/runs/${id}/step`); await waitIdle(a, id); }
    const saveId = (await api(a, 'POST', `/api/runs/${id}/save`, {})).json.id as string;
    const l1 = await api(a, 'POST', `/api/saves/${saveId}/load`);
    const l2 = await api(a, 'POST', `/api/saves/${saveId}/load`);
    const v1 = (await api(a, 'GET', `/api/runs/${l1.json.id}?view=observer`)).json;
    const v2 = (await api(a, 'GET', `/api/runs/${l2.json.id}?view=observer`)).json;
    expect(v1.engineRunId).not.toBe(v2.engineRunId);
    expect(v1.finalStateHash).toBe(v2.finalStateHash); // the id is not part of the state hash
    const b1 = await api(a, 'POST', `/api/runs/${l1.json.id}/branch`, { atTick: 4, defender: 'playbook' });
    await a.close();
    const b = await start(dir);
    const l3 = await api(b, 'POST', `/api/saves/${saveId}/load`);
    const b2 = await api(b, 'POST', `/api/runs/${l3.json.id}/branch`, { atTick: 4, defender: 'playbook' });
    const b3 = await api(b, 'POST', `/api/runs/${l3.json.id}/branch`, { atTick: 4, defender: 'playbook' });
    const ids = new Set([b1.json.runId, b2.json.runId, b3.json.runId, v1.engineRunId, v2.engineRunId]);
    expect(ids.size).toBe(5);
    // the loaded run keeps working and stays replayable
    const exp = JSON.parse((await api(b, 'GET', `/api/runs/${b2.json.id}/export`)).text);
    const imp = await raw(b, { method: 'POST', path: '/api/import', body: JSON.stringify(exp) });
    expect(imp.status, imp.text).toBe(201);
  });

  it('view carries one snapshot plus the tick list; /snapshot serves older ticks; observer-only data stays observer-only; payload stays small', async () => {
    const s = await start(join(tmp, 'd5'));
    const id = (await api(s, 'POST', '/api/runs', { seed: 42, defender: 'adaptive', org: { preset: 'generated', seed: 2, size: 200, template: 'software' } })).json.id as string;
    await api(s, 'POST', `/api/runs/${id}/begin-incident`);
    for (let i = 0; i < 10; i++) { await api(s, 'POST', `/api/runs/${id}/step`); await waitIdle(s, id); }
    const d = await api(s, 'GET', `/api/runs/${id}`);
    expect(d.json.snapshots).toHaveLength(1);
    expect(d.json.snapshotTicks).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(d.text.length).toBeLessThan(400_000);
    const def = (await api(s, 'GET', `/api/runs/${id}/snapshot?tick=4&view=defender`)).json;
    const obs = (await api(s, 'GET', `/api/runs/${id}/snapshot?tick=4&view=observer`)).json;
    expect(def.tick).toBe(4);
    expect(def.stateHash).toBeUndefined();
    expect(typeof obs.stateHash).toBe('string');
    expect((await api(s, 'GET', `/api/runs/${id}/snapshot?tick=4`)).json.stateHash).toBeUndefined();
    expect((await api(s, 'GET', `/api/runs/${id}/snapshot?tick=99`)).status).toBe(404);
    expect((await api(s, 'GET', `/api/runs/${id}/snapshot?tick=x`)).status).toBe(400);
  });
});
