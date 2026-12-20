import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDER_CONFIG, defaultConfigDir, inspectConfig, loadConfig, providerConfigSchema } from '@blackwall/providers';
import { startServer, type RunningServer, type ServerOptions } from '../src/app';
import { gitCommit } from '../src/bench/pin';
import { Store } from '../src/store';
import { resolveConfigDir, resolveDataDir, resolveExperimentsDir, resolveReportsDir, resolveRunsDir, resolveWebDist } from '../src/paths';

let tmp: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function raw(s: RunningServer, o: { method?: string; path: string; headers?: Record<string, string>; body?: string; host?: string }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: s.port, method: o.method ?? 'GET', path: o.path,
      headers: { host: o.host ?? `127.0.0.1:${s.port}`, ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}
const api = async (s: RunningServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await raw(s, { method, path, headers: { 'x-blackwall-session': s.token, ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  let json: any;
  try { json = JSON.parse(r.text); } catch { json = undefined; }
  return { status: r.status, json, text: r.text };
};

interface Env { data: string; config: string; dir: string }
const mk = (name: string): Env => {
  const dir = join(tmp, name);
  return { dir, data: join(dir, 'data'), config: join(dir, 'config') };
};
const boot = (e: Env, extra: Partial<ServerOptions> = {}) =>
  startServer({ port: 0, webDist: join(tmp, 'dist'), runsDir: join(e.dir, 'runs'), dataDir: e.data, configDir: e.config, ...extra });
const writeLocal = (e: Env, text: string) => { mkdirSync(e.config, { recursive: true }); writeFileSync(join(e.config, 'local.json'), text); };
const pathFree = (text: string) => {
  expect(text).not.toMatch(/(^|[^A-Za-z])[A-Za-z]:[\\/]/);
  expect(text).not.toContain(tmp);
  expect(text).not.toContain(tmp.replace(/\\/g, '/'));
};

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bw-setup-'));
  mkdirSync(join(tmp, 'dist'));
  writeFileSync(join(tmp, 'dist', 'index.html'), '<!doctype html><meta name="blackwall-session" content="__BLACKWALL_SESSION__">');
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('path resolvers', () => {
  it('explicit > specific env > BLACKWALL_HOME > repo default', () => {
    const home = join(tmp, 'home');
    const env = { BLACKWALL_HOME: home, BLACKWALL_DATA_DIR: join(tmp, 'd'), BLACKWALL_WEB_DIST: join(tmp, 'w') };
    expect(resolveDataDir({ explicit: 'X', env })).toBe('X');
    expect(resolveDataDir({ env })).toBe(join(tmp, 'd'));
    expect(resolveRunsDir({ env })).toBe(join(home, 'runs'));
    expect(resolveExperimentsDir({ env })).toBe(join(home, 'experiments'));
    expect(resolveReportsDir({ env })).toBe(join(home, 'reports'));
    expect(resolveConfigDir({ env })).toBe(join(home, 'config'));
    expect(resolveConfigDir({ env: { ...env, BLACKWALL_CONFIG_DIR: 'C' } })).toBe('C');
    expect(resolveConfigDir({ explicit: 'E', env: { BLACKWALL_CONFIG_DIR: 'C' } })).toBe('E');
    expect(resolveRunsDir({ env: { BLACKWALL_HOME: home, BLACKWALL_RUNS_DIR: 'R' } })).toBe('R');
    expect(resolveWebDist({ env })).toBe(join(tmp, 'w'));
    // webDist is never under HOME
    expect(resolveWebDist({ env: { BLACKWALL_HOME: home } })).not.toContain(home);
    // repo defaults unchanged
    expect(resolveDataDir({ env: {} })).toMatch(/[\\/]data$/);
    expect(resolveRunsDir({ env: {} })).toMatch(/[\\/]runs$/);
    expect(resolveWebDist({ env: {} }).replace(/\\/g, '/')).toMatch(/apps\/web\/dist$/);
    expect(resolveConfigDir({ env: {} }).replace(/[\\/]+$/, '')).toMatch(/[\\/]config$/);
    expect(defaultConfigDir({ BLACKWALL_HOME: home })).toBe(join(home, 'config'));
  });
});

describe('provider config', () => {
  it('built-in defaults equal the example file; used when the config dir is empty', () => {
    const example = JSON.parse(readFileSync(new URL('../../../config/local.example.json', import.meta.url), 'utf8'));
    expect(providerConfigSchema.parse(example.provider)).toEqual(DEFAULT_PROVIDER_CONFIG);
    const dir = join(tmp, 'empty-config');
    mkdirSync(dir);
    const l = loadConfig({ configDir: dir, env: {} });
    expect(l.source).toBe('builtin');
    expect(l.file).toBe('built-in defaults');
    expect(l.provider).toEqual(DEFAULT_PROVIDER_CONFIG);
    expect(inspectConfig({ configDir: dir, env: {} })).toMatchObject({ state: 'default', source: 'builtin' });
  });
  it('inspectConfig classifies malformed variants with path-free reasons; loadConfig throws path-free', () => {
    const cases: [string, string][] = [
      ['{ not json', 'not valid JSON'],
      [JSON.stringify({ provider: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1' } }), 'invalid'],
      [JSON.stringify({ provider: { ...DEFAULT_PROVIDER_CONFIG, baseUrl: 'http://example.com/v1' } }), 'non-loopback'],
    ];
    cases.forEach(([text, frag], i) => {
      const dir = join(tmp, `cfg-${i}`);
      mkdirSync(dir);
      writeFileSync(join(dir, 'local.json'), text);
      const r = inspectConfig({ configDir: dir, env: {} });
      expect(r.state).toBe('malformed');
      expect(r.file).toBe('config/local.json');
      expect(r.reason).toContain(frag);
      expect(r.provider).toEqual(DEFAULT_PROVIDER_CONFIG);
      pathFree(r.reason!);
      let msg = '';
      try { loadConfig({ configDir: dir, env: {} }); } catch (e) { msg = (e as Error).message; }
      expect(msg).toContain(frag);
      pathFree(msg);
    });
  });
});

describe('gitCommit', () => {
  it('reports release:<value> without .git when BLACKWALL_RELEASE is set', () => {
    const dir = join(tmp, 'nogit');
    mkdirSync(dir);
    const prev = process.env.BLACKWALL_RELEASE;
    try {
      delete process.env.BLACKWALL_RELEASE;
      expect(gitCommit(dir)).toBe('unknown');
      process.env.BLACKWALL_RELEASE = '1.2.3';
      expect(gitCommit(dir)).toBe('release:1.2.3');
    } finally {
      if (prev === undefined) delete process.env.BLACKWALL_RELEASE; else process.env.BLACKWALL_RELEASE = prev;
    }
  });
});

describe('setup API', () => {
  it('fresh empty dirs: defaults, not completed, desktop flag from option', async () => {
    const e = mk('fresh');
    const s = await boot(e, { desktop: true });
    try {
      const r = await api(s, 'GET', '/api/setup');
      expect(r.status).toBe(200);
      expect(r.json).toEqual({
        completed: false, mode: null, desktop: true,
        config: { state: 'default', source: 'builtin', file: 'built-in defaults', baseUrl: DEFAULT_PROVIDER_CONFIG.baseUrl, model: DEFAULT_PROVIDER_CONFIG.model },
      });
      const st = await api(s, 'GET', '/api/status');
      expect(st.json.provider.source).toBe('builtin');
    } finally { await s.close(); }
  });

  it('malformed local.json: status and setup report it, live provider calls are refused with 400 provider_config', async () => {
    for (const text of ['{ nope', '{"provider":{"kind":"x"}}', JSON.stringify({ provider: { ...DEFAULT_PROVIDER_CONFIG, baseUrl: 'http://example.com/v1' } })]) {
      const e = mk(`mal-${text.length}`);
      writeLocal(e, text);
      const s = await boot(e);
      try {
        const st = await api(s, 'GET', '/api/status');
        expect(st.status).toBe(200);
        expect(st.json.provider.state).toBe('malformed');
        pathFree(st.text);
        const su = await api(s, 'GET', '/api/setup');
        expect(su.status).toBe(200);
        expect(su.json.config.state).toBe('malformed');
        expect(su.json.config.reason).toBeTruthy();
        pathFree(su.text);
        const t = await api(s, 'POST', '/api/provider/test', {});
        expect(t.status).toBe(400);
        expect(t.json.error).toBe('provider_config');
        pathFree(t.text);
        // refuses writing while malformed
        const w = await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' });
        expect(w.status).toBe(409);
        expect(w.json.error).toBe('config_malformed');
      } finally { await s.close(); }
    }
  });

  it('repair renames to a backup, then a second repair is 409; provider write then works', async () => {
    const e = mk('repair');
    writeLocal(e, '{ broken');
    const s = await boot(e);
    try {
      const r = await api(s, 'POST', '/api/setup/repair', {});
      expect(r.status).toBe(200);
      expect(r.json.backup).toMatch(/^local\.json\.broken-\d{8}T\d{6}(-\d+)?$/);
      expect(r.json.backup).not.toMatch(/[\\/]/);
      expect(r.json.setup.config.state).toBe('default');
      expect(existsSync(join(e.config, 'local.json'))).toBe(false);
      expect(readFileSync(join(e.config, r.json.backup), 'utf8')).toBe('{ broken');
      const again = await api(s, 'POST', '/api/setup/repair', {});
      expect(again.status).toBe(409);
      expect(again.json.error).toBe('not_malformed');
      // a second broken file in the same second gets a distinct name
      writeLocal(e, '{ broken2');
      const r2 = await api(s, 'POST', '/api/setup/repair', {});
      expect(r2.status).toBe(200);
      expect(r2.json.backup).not.toBe(r.json.backup);
      expect(readdirSync(e.config).filter((f) => f.startsWith('local.json.broken-'))).toHaveLength(2);
      // repair rejects a body
      expect((await api(s, 'POST', '/api/setup/repair', { x: 1 })).status).toBe(400);
    } finally { await s.close(); }
  });

  it('provider write is atomic (no temp left), validated, loopback-only', async () => {
    const e = mk('provider');
    const s = await boot(e);
    try {
      const ok = await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://localhost:1234/v1/', model: 'my-model' });
      expect(ok.status).toBe(200);
      expect(ok.json.config).toMatchObject({ state: 'ok', source: 'local', file: 'config/local.json', baseUrl: 'http://localhost:1234/v1', model: 'my-model' });
      const written = JSON.parse(readFileSync(join(e.config, 'local.json'), 'utf8'));
      expect(providerConfigSchema.parse(written.provider)).toMatchObject({ baseUrl: 'http://localhost:1234/v1', model: 'my-model', maxRetries: 1 });
      expect(readdirSync(e.config)).toEqual(['local.json']);
      const nl = await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://example.com/v1', model: 'm' });
      expect(nl.status).toBe(400);
      expect(nl.json.error).toBe('not_loopback');
      expect((await api(s, 'POST', '/api/setup/provider', { baseUrl: 'not a url', model: 'm' })).json.error).toBe('invalid_body');
      expect((await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:1/v1', model: '' })).json.error).toBe('invalid_body');
      expect((await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:1/v1', model: 'm'.repeat(201) })).json.error).toBe('invalid_body');
      expect((await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:1/v1', model: 'm', extra: 1 })).json.error).toBe('invalid_body');
      expect(JSON.parse(readFileSync(join(e.config, 'local.json'), 'utf8')).provider.model).toBe('my-model');
    } finally { await s.close(); }
  });

  it('provider write keeps custom tuning fields of an existing valid local.json', async () => {
    const e = mk('provider-keep');
    writeLocal(e, JSON.stringify({ provider: { ...DEFAULT_PROVIDER_CONFIG, timeoutMs: 77_000, maxTokens: 321, temperature: 0.3, maxRetries: 3 } }));
    const s = await boot(e);
    try {
      const ok = await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:4321/v1', model: 'kept-model' });
      expect(ok.status).toBe(200);
      const p = providerConfigSchema.parse(JSON.parse(readFileSync(join(e.config, 'local.json'), 'utf8')).provider);
      expect(p).toMatchObject({ baseUrl: 'http://127.0.0.1:4321/v1', model: 'kept-model', timeoutMs: 77_000, maxTokens: 321, temperature: 0.3, maxRetries: 3 });
    } finally { await s.close(); }
  });

  it('setup write failures are a path-free 500 setup_write_failed and leave no temp files', async () => {
    const e = mk('write-fail');
    mkdirSync(e.dir, { recursive: true });
    writeFileSync(e.config, 'not a directory'); // configDir is a file: mkdir/write must fail
    const s = await boot(e);
    try {
      const r = await api(s, 'POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:4321/v1', model: 'm' });
      expect(r.status).toBe(500);
      expect(r.json.error).toBe('setup_write_failed');
      expect(r.json.message).toBe('Could not write settings. Check that the data folder is writable.');
      pathFree(r.text);
      expect(readFileSync(e.config, 'utf8')).toBe('not a directory');
    } finally { await s.close(); }
    // setup/complete: setup.json path is a directory, so the final rename fails; the temp file must be removed
    const e2 = mk('write-fail2');
    const s2 = await boot(e2);
    try {
      mkdirSync(join(e2.data, 'setup.json'));
      const r = await api(s2, 'POST', '/api/setup/complete', { mode: 'demo' });
      expect(r.status).toBe(500);
      expect(r.json.error).toBe('setup_write_failed');
      pathFree(r.text);
      expect(readdirSync(e2.data).filter((f) => f.includes('.tmp-'))).toEqual([]);
    } finally { await s2.close(); }
  });

  it('setup/complete persists across restart; malformed setup.json is not completed', async () => {
    const e = mk('complete');
    let s = await boot(e);
    try {
      expect((await api(s, 'POST', '/api/setup/complete', { mode: 'bogus' })).status).toBe(400);
      const c = await api(s, 'POST', '/api/setup/complete', { mode: 'demo' });
      expect(c.status).toBe(200);
      expect(c.json).toMatchObject({ completed: true, mode: 'demo' });
    } finally { await s.close(); }
    s = await boot(e);
    try {
      expect((await api(s, 'GET', '/api/setup')).json).toMatchObject({ completed: true, mode: 'demo' });
    } finally { await s.close(); }
    writeFileSync(join(e.data, 'setup.json'), '{ garbage');
    s = await boot(e);
    try {
      expect((await api(s, 'GET', '/api/setup')).json).toMatchObject({ completed: false, mode: null });
    } finally { await s.close(); }
    writeFileSync(join(e.data, 'setup.json'), JSON.stringify({ completed: true, mode: 'weird', at: 'x' }));
    s = await boot(e);
    try {
      expect((await api(s, 'GET', '/api/setup')).json.completed).toBe(false);
    } finally { await s.close(); }
  });

  it('setup routes enforce session token, Host and Origin like other POST routes', async () => {
    const e = mk('security');
    const s = await boot(e);
    try {
      const routes: [string, string, unknown][] = [
        ['GET', '/api/setup', undefined],
        ['POST', '/api/setup/provider', { baseUrl: 'http://127.0.0.1:1/v1', model: 'm' }],
        ['POST', '/api/setup/repair', {}],
        ['POST', '/api/setup/complete', { mode: 'demo' }],
      ];
      for (const [method, path, body] of routes) {
        const opts = { method, path, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) };
        const noTok = await raw(s, opts);
        expect(noTok.status, `${path} no token`).toBe(403);
        expect(JSON.parse(noTok.text).error).toBe('bad_session_token');
        const badOrigin = await raw(s, { ...opts, headers: { 'x-blackwall-session': s.token, origin: 'http://evil.example' } });
        expect(JSON.parse(badOrigin.text).error).toBe('bad_origin');
        const badHost = await raw(s, { ...opts, host: 'evil.example', headers: { 'x-blackwall-session': s.token } });
        expect(JSON.parse(badHost.text).error).toBe('bad_host');
      }
      expect(existsSync(join(e.config, 'local.json'))).toBe(false);
      expect(existsSync(join(e.data, 'setup.json'))).toBe(false);
    } finally { await s.close(); }
  });
});

describe('clean shutdown', () => {
  it('close() mid-inference resolves quickly, is idempotent, and the data dir reopens', async () => {
    const e = mk('shutdown');
    const s = await boot(e, { mockDelayMs: 4000 });
    const id = (await api(s, 'POST', '/api/runs', { seed: 42, defender: 'model', mockProvider: true })).json.id as string;
    await api(s, 'POST', `/api/runs/${id}/begin-incident`, {});
    expect((await api(s, 'POST', `/api/runs/${id}/step`, {})).status).toBe(202);
    await sleep(300);
    const view = await api(s, 'GET', `/api/runs/${id}?view=defender`);
    expect(view.json.activity).not.toBe('idle');
    const t0 = Date.now();
    const first = s.close();
    const second = s.close();
    await Promise.all([first, second]);
    expect(Date.now() - t0).toBeLessThan(5000);
    await s.close(); // idempotent after completion
    const store = new Store(e.data);
    try { expect(store.listLessons()).toBeDefined(); } finally { store.close(); }
    const again = await boot(e);
    await again.close();
  }, 20000);
});
