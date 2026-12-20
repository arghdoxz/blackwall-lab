import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { clockSchema, clockSpeedSchema, operatorOperationSchema, playerPlaySchema } from '@blackwall/core';
import { DEFENDERS, DIFFICULTIES, ENGINE_VERSION, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES, SCENARIO_IDS, exportTransitions, firstContactOrg, generateOrg, harnessSchema, lessonSchema, orgHash, proposeLessons, resolveOpposition, validateLesson, type OrgSpec } from '@blackwall/core';
import { ConfigError, DEFAULT_PROVIDER_CONFIG, ProviderScheduler, assertLoopbackUrl, buildPrompt, createHarness, inspectConfig, loadConfig, providerRoute, providerTest, routeSchema, startMockProvider, syntheticProjection, type MockProvider, type ProviderConfig, type ProviderRoute } from '@blackwall/providers';
import { fixtureStatus, runAndCacheFixtureValidation } from './fixture/fixture.js';
import { ImportError, validateImport } from './importer';
import { BenchHttpError, BenchService, createExperimentBody, startExperimentBody } from './bench/service';
import { Mutex } from './mutex';
import { resolveConfigDir, resolveDataDir, resolveRunsDir, resolveWebDist } from './paths';
import { RunError, RunManager, type DefenderKind } from './runs';
import { SESSION_HEADER, checkRequest } from './security';
import { serveStatic } from './static';
import { QuotaError, Store } from './store';

export const DEFAULT_PORT = 5317;
const SETUP_MODES = ['demo', 'local', 'cloud'] as const;
const MAX_BODY = 16 * 1024;
/** Only POST /api/import may carry a large body (a full run record). */
export const MAX_IMPORT_BODY = 8 * 1024 * 1024;
const DRAIN_CAP = 64 * 1024 * 1024;

export interface ServerOptions {
  /** Preferred port (0 = any free). Falls back to a free port when busy. */
  port?: number;
  /** Static web build. Default: env BLACKWALL_WEB_DIST, else apps/web/dist in the repo. */
  webDist?: string;
  /** Default: env BLACKWALL_RUNS_DIR, ${BLACKWALL_HOME}/runs, else the repo's runs/. */
  runsDir?: string;
  /** Provider config folder. Default: env BLACKWALL_CONFIG_DIR, ${BLACKWALL_HOME}/config, else the repo's config/. */
  configDir?: string;
  /** Running inside the desktop shell (reported by /api/setup). Default: env BLACKWALL_DESKTOP === '1'. */
  desktop?: boolean;
  /** Directory for blackwall.sqlite. Default: env BLACKWALL_DATA_DIR, ${BLACKWALL_HOME}/data, else the repo's data/ folder. */
  dataDir?: string;
  /** Override provider baseUrl (e.g. a closed port in tests). */
  providerUrl?: string;
  /** Delay applied by the in-process mock provider (tests: makes in-flight decisions observable). */
  mockDelayMs?: number;
  token?: string;
}
export interface RunningServer {
  server: Server;
  port: number;
  url: string;
  token: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string) {
    super(message ?? code);
  }
}

const orgChoice = z.discriminatedUnion('preset', [
  z.strictObject({ preset: z.literal('first-contact') }),
  z.strictObject({
    preset: z.literal('generated'), seed: z.number().int().min(0).max(4294967295),
    size: z.number().int().min(ORG_MIN_SIZE, `size must be ${ORG_MIN_SIZE}..${ORG_MAX_SIZE}`).max(ORG_MAX_SIZE, `size must be ${ORG_MIN_SIZE}..${ORG_MAX_SIZE}`),
    template: z.enum(ORG_TEMPLATES),
  }),
]);
type OrgChoice = z.infer<typeof orgChoice>;
const orgFromChoice = (c: OrgChoice | undefined): OrgSpec => (!c || c.preset === 'first-contact' ? firstContactOrg() : generateOrg({ seed: c.seed, size: c.size, template: c.template }));
const previewQuery = z.object({
  preset: z.enum(['first-contact', 'generated']),
  seed: z.coerce.number().int().min(0).max(4294967295).optional(),
  size: z.coerce.number().int().min(ORG_MIN_SIZE).max(ORG_MAX_SIZE).optional(),
  template: z.enum(ORG_TEMPLATES).optional(),
}).strict();
const saveBody = z.object({ label: z.string().max(80).optional() }).strict();
const branchBody = z.object({
  atTick: z.number().int().min(0).max(100000),
  defender: z.enum(DEFENDERS),
  mockProvider: z.boolean().optional(),
}).strict();

const opponents = ['scripted', 'random', 'adaptive', 'model'] as const;
const createRunBody = z.object({
  org: orgChoice.optional(),
  opposition: z.strictObject({
    scenario: z.enum(SCENARIO_IDS), difficulty: z.enum(DIFFICULTIES).optional(),
    opponent: z.enum(opponents).optional(), coordinated: z.boolean().optional(),
    player: z.boolean().optional(), withComputer: z.boolean().optional(),
  }).optional(),
  seed: z.number().int().min(0).max(4294967295),
  defender: z.enum(DEFENDERS),
  mockProvider: z.boolean().optional(),
  harness: harnessSchema.optional(),
  clock: clockSchema.optional(),
}).strict();
const testBody = z.object({ mockProvider: z.boolean().optional() }).strict();
const emptyBody = z.object({}).strict();
const envelope = z.strictObject({ runId: z.string().min(1).max(200), tick: z.number().int().nonnegative(), revision: z.number().int().nonnegative() });
const operatorBody = z.strictObject({ envelope, operation: operatorOperationSchema });
const playerBody = z.strictObject({ envelope, play: playerPlaySchema });
const cancelPlayerBody = z.strictObject({ envelope });
const playerIndex = z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.number().int().nonnegative());
const viewQuery = z.enum(['defender', 'observer']);
const snapshotQuery = z.object({ tick: z.coerce.number().int().min(0).max(100000), view: viewQuery.optional() }).strict();

export async function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const webDist = resolveWebDist({ explicit: opts.webDist });
  const runsDir = resolveRunsDir({ explicit: opts.runsDir });
  const configDir = resolveConfigDir({ explicit: opts.configDir });
  const token = opts.token ?? randomBytes(32).toString('hex');
  const lock = new Mutex();
  const scheduler = new ProviderScheduler((signal) => lock.acquire(signal));
  const providers = new Map<string, ProviderRoute>();
  const previews = new Map<string, { route: ProviderRoute; expires: number }>();
  let mock: MockProvider | null = null;
  let mockStarting: Promise<MockProvider> | null = null;
  let port = 0;

  const loadProvider = (): { config: ProviderConfig; source: 'local' | 'example' | 'builtin'; file: string } => {
    const l = loadConfig({ configDir, ...(opts.providerUrl ? { providerUrl: opts.providerUrl } : {}) });
    return { config: l.provider, source: l.source, file: l.file };
  };
  const getMock = async (): Promise<MockProvider> => {
    if (mock) return mock;
    mockStarting ??= startMockProvider({ ...(opts.mockDelayMs ? { delayMs: opts.mockDelayMs } : {}) }).then((m) => (mock = m));
    return mockStarting;
  };
  const providerFor = async (useMock: boolean): Promise<{ config: ProviderConfig; source: 'live' | 'mock' }> => {
    let l;
    try {
      l = loadProvider();
    } catch (e) {
      throw new HttpError(400, 'provider_config', (e as Error).message);
    }
    if (!useMock) return { config: l.config, source: 'live' };
    const m = await getMock();
    return { config: { ...l.config, baseUrl: m.baseUrl, model: m.modelId }, source: 'mock' };
  };
  const dataDir = resolveDataDir({ explicit: opts.dataDir });
  const store = new Store(dataDir);
  const desktop = opts.desktop ?? process.env.BLACKWALL_DESKTOP === '1';

  // ---- first-run setup state (no secrets are ever written) ----
  const setupFile = join(dataDir, 'setup.json');
  const setupSchema = z.strictObject({ completed: z.literal(true), mode: z.enum(SETUP_MODES), at: z.string().max(40) });
  const readSetup = (): { completed: boolean; mode: (typeof SETUP_MODES)[number] | null } => {
    try {
      const r = setupSchema.safeParse(JSON.parse(readFileSync(setupFile, 'utf8')));
      return r.success ? { completed: true, mode: r.data.mode } : { completed: false, mode: null };
    } catch { return { completed: false, mode: null }; }
  };
  const inspect = () => inspectConfig({ configDir, ...(opts.providerUrl ? { providerUrl: opts.providerUrl } : {}) });
  /** Health of the file itself, ignoring URL overrides. */
  const fileHealth = () => inspectConfig({ configDir, env: {} });
  const setupBody = () => {
    const c = inspect();
    return { ...readSetup(), desktop, config: { state: c.state, source: c.source, file: c.file, ...(c.reason ? { reason: c.reason } : {}), baseUrl: c.provider.baseUrl, model: c.provider.model } };
  };
  const manager = new RunManager({ runsDir, lock, store, providerFor, scheduler, providers });
  const benchService = new BenchService(store, scheduler);

  async function readJson(req: IncomingMessage, maxBody: number): Promise<unknown> {
    if (req.method === 'GET' || req.method === 'HEAD') return undefined;
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      // Over the limit: stop buffering but drain (up to a cap) so the client can read the 413 instead of a reset.
      if (n > DRAIN_CAP) throw new HttpError(413, 'body_too_large');
      if (n <= maxBody) chunks.push(c as Buffer);
    }
    if (n > maxBody) throw new HttpError(413, 'body_too_large');
    const text = Buffer.concat(chunks).toString('utf8');
    if (text.trim() === '') return {};
    const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (ct !== 'application/json') throw new HttpError(415, 'content_type_must_be_json');
    try {
      return JSON.parse(text);
    } catch {
      throw new HttpError(400, 'invalid_json');
    }
  }
  function parse<T>(schema: z.ZodType<T>, v: unknown): T {
    const r = schema.safeParse(v ?? {});
    if (!r.success) throw new HttpError(400, 'invalid_body', r.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; ').slice(0, 300));
    return r.data;
  }

  const baseHeaders = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
    'cross-origin-resource-policy': 'same-origin',
  };
  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  }

  const SETUP_WRITE_MSG = 'Could not write settings. Check that the data folder is writable.';
  function writeAtomic(dir: string, tmp: string, target: string, text: string): void {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(tmp, text);
      renameSync(tmp, target);
    } catch {
      try { unlinkSync(tmp); } catch { /* nothing to clean */ }
      throw new HttpError(500, 'setup_write_failed', SETUP_WRITE_MSG);
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const body = await readJson(req, path === '/api/import' ? MAX_IMPORT_BODY : MAX_BODY);
    const seg = path.split('/').filter(Boolean); // ['api', ...]

    if (path === '/api/status' && method === 'GET') {
      const c = inspect();
      const provider = c.state === 'malformed'
        ? { error: c.reason ?? 'provider config unavailable', state: c.state, source: c.source, file: c.file, baseUrl: c.provider.baseUrl, model: c.provider.model }
        : { baseUrl: c.provider.baseUrl, model: c.provider.model, source: c.source, file: c.file, state: c.state };
      return sendJson(res, 200, { name: 'blackwall-lab', version: ENGINE_VERSION, scenario: 'First Contact', provider });
    }
    if (path === '/api/setup' && method === 'GET') return sendJson(res, 200, setupBody());
    if (path === '/api/setup/provider' && method === 'POST') {
      const b = parse(z.strictObject({ baseUrl: z.string().min(1).max(500), model: z.string().min(1).max(200) }), body);
      try { new URL(b.baseUrl); } catch { throw new HttpError(400, 'invalid_body', 'baseUrl: not a valid URL'); }
      try { assertLoopbackUrl(b.baseUrl); } catch (e) { throw new HttpError(400, 'not_loopback', (e as Error).message); }
      const health = fileHealth();
      if (health.state === 'malformed') throw new HttpError(409, 'config_malformed', 'config/local.json is malformed; repair it first');
      const base = health.state === 'ok' ? health.provider : DEFAULT_PROVIDER_CONFIG;
      const target = join(configDir, 'local.json');
      const tmp = join(configDir, `local.json.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
      writeAtomic(configDir, tmp, target, JSON.stringify({ provider: { ...base, baseUrl: b.baseUrl.trim().replace(/\/+$/, ''), model: b.model } }, null, 2) + '\n');
      return sendJson(res, 200, setupBody());
    }
    if (path === '/api/setup/repair' && method === 'POST') {
      parse(emptyBody, body);
      const h = fileHealth();
      if (h.state !== 'malformed' || h.source !== 'local') throw new HttpError(409, 'not_malformed');
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
      let name = `local.json.broken-${stamp}`;
      for (let n = 2; existsSync(join(configDir, name)); n++) name = `local.json.broken-${stamp}-${n}`;
      try { renameSync(join(configDir, 'local.json'), join(configDir, name)); } catch { throw new HttpError(500, 'setup_write_failed', SETUP_WRITE_MSG); }
      return sendJson(res, 200, { backup: name, setup: setupBody() });
    }
    if (path === '/api/setup/complete' && method === 'POST') {
      const b = parse(z.strictObject({ mode: z.enum(SETUP_MODES) }), body);
      const tmp = `${setupFile}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
      writeAtomic(dirname(setupFile), tmp, setupFile, JSON.stringify({ completed: true, mode: b.mode, at: new Date().toISOString() }) + '\n');
      return sendJson(res, 200, setupBody());
    }
    if (path === '/api/provider/test' && method === 'POST') {
      const b = parse(testBody, body);
      const p = await providerFor(!!b.mockProvider);
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const release = await lock.acquire(ac.signal).catch(() => null);
      if (!release) return;
      try {
        const r = await providerTest(p.config, { source: p.source, signal: ac.signal });
        return sendJson(res, 200, { ...r, label: p.source === 'mock' ? 'MOCK' : 'live', source: p.source });
      } finally {
        release();
      }
    }
    if (path === '/api/providers' && method === 'GET') {
      return sendJson(res, 200, { routes: [...providers.values()].map(({ settings, remote }) => ({ id: settings.id, kind: settings.kind, model: settings.model, remote })) });
    }
    if (path === '/api/providers/preview' && method === 'POST') {
      const settings = parse(routeSchema, body);
      if (settings.id === 'basalt') throw new HttpError(400, 'reserved_route');
      let route: ProviderRoute;
      try { route = providerRoute(settings); } catch (error) { throw new HttpError(400, 'provider_config', (error as Error).message); }
      const previewId = randomBytes(12).toString('hex');
      if (previews.size >= 20) previews.delete(previews.keys().next().value!);
      previews.set(previewId, { route, expires: Date.now() + 300_000 });
      const sample = buildPrompt(syntheticProjection());
      return sendJson(res, 200, { previewId, destination: route.destination.href, remote: route.remote, sample: {
        defender: { system: sample.system, observations: JSON.parse(sample.user) },
        analystAndCoordinator: 'The same typed defender information with a role instruction and an optional validated recommendation',
        opposition: { tick: 6, episodeLength: 40, budgetRemaining: 25, zoneIds: ['zone:operations'], legalPlays: [{ cardId: 'noise_burst', zoneId: 'zone:operations', cost: 2 }], history: [] },
      } });
    }
    if (path === '/api/providers/activate' && method === 'POST') {
      const b = parse(z.strictObject({ previewId: z.string().regex(/^[a-f0-9]{24}$/), consent: z.boolean(), credential: z.string().max(1000).optional() }), body);
      const preview = previews.get(b.previewId);
      if (!preview || preview.expires < Date.now()) throw new HttpError(409, 'preview_expired');
      if (preview.route.remote && (!b.consent || !b.credential)) throw new HttpError(400, 'remote_consent_or_credential_required');
      if (providers.size >= 16 && !providers.has(preview.route.settings.id)) throw new HttpError(409, 'provider_quota');
      let route: ProviderRoute;
      try { route = providerRoute(preview.route.settings, { consent: b.consent, ...(b.credential ? { credential: b.credential } : {}) }); }
      catch (error) { throw new HttpError(400, 'provider_config', (error as Error).message); }
      const previous = providers.get(route.settings.id);
      if (previous) { previous.consent = false; delete previous.credential; }
      providers.set(route.settings.id, route);
      previews.delete(b.previewId);
      return sendJson(res, 201, { id: route.settings.id, remote: route.remote });
    }
    if (seg[1] === 'providers' && seg[2] && method === 'DELETE') {
      const route = providers.get(seg[2]);
      if (route) { route.consent = false; delete route.credential; providers.delete(seg[2]); }
      return sendJson(res, 200, { ok: true });
    }
    if (seg[1] === 'providers' && seg[2] && seg[3] === 'test' && method === 'POST') {
      const route = providers.get(seg[2]);
      if (!route) throw new HttpError(404, 'provider_not_found');
      const b = parse(z.strictObject({ authorizeRemoteTest: z.boolean().default(false), maxSpendMicros: z.number().int().min(0).max(1_000_000_000).default(0) }), body);
      if (route.remote && (!route.consent || !b.authorizeRemoteTest || !b.maxSpendMicros)) throw new HttpError(403, 'billable_test_requires_approval');
      const config = harnessSchema.parse({ routes: { defender: route.settings.id }, maxSpendMicros: b.maxSpendMicros, maxRequests: 1 });
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const result = await createHarness({ kind: 'model', config, providers, scheduler }).decider.decide(syntheticProjection(), ac.signal);
      if (ac.signal.aborted) return;
      return sendJson(res, 200, result);
    }
    if (path === '/api/lessons' && method === 'GET') return sendJson(res, 200, store.listLessons());
    if (path === '/api/lessons/validate' && method === 'POST') {
      const { lesson } = parse(z.strictObject({ lesson: lessonSchema }), body);
      return sendJson(res, 201, store.saveLesson(await validateLesson(lesson)));
    }
    if (path === '/api/lessons/promote' && method === 'POST') {
      const { id } = parse(z.strictObject({ id: z.string().regex(/^[a-f0-9]{24}$/) }), body);
      if (!store.promoteLesson(id)) throw new HttpError(409, 'lesson_not_validated');
      return sendJson(res, 200, store.listLessons());
    }
    if (path === '/api/runs' && method === 'POST') {
      const b = parse(createRunBody, body);
      const m = await manager.create(b.seed, b.defender as DefenderKind, !!b.mockProvider, orgFromChoice(b.org), b.opposition ? resolveOpposition(b.opposition) : undefined, b.harness, b.clock);
      return sendJson(res, 201, { id: m.id, seed: m.seed, defender: m.defender, source: m.source, originLabel: m.originLabel(), orgHash: m.run.engine.orgHash, ...(m.run.sandbox ? { sandbox: true } : {}) });
    }
    if (path === '/api/scenarios' && method === 'GET') {
      return sendJson(res, 200, { scenarios: SCENARIO_IDS.map((id) => ({ id })), difficulties: DIFFICULTIES, opponents });
    }
    if (path === '/api/orgs/preview' && method === 'GET') {
      const q = parse(previewQuery, Object.fromEntries(url.searchParams));
      if (q.preset === 'generated' && (q.seed === undefined || q.size === undefined || !q.template)) throw new HttpError(400, 'invalid_query', `generated needs seed, size (${ORG_MIN_SIZE}..${ORG_MAX_SIZE}) and template`);
      const org = orgFromChoice(q.preset === 'generated' ? { preset: 'generated', seed: q.seed!, size: q.size!, template: q.template! } : { preset: 'first-contact' });
      return sendJson(res, 200, orgPreview(org));
    }
    if (path === '/api/saves' && method === 'GET') return sendJson(res, 200, { saves: store.list() });
    if (seg[0] === 'api' && seg[1] === 'saves' && seg[2] && seg[3] === 'load' && method === 'POST') {
      parse(emptyBody, body);
      const m = await manager.load(seg[2]);
      return sendJson(res, 201, { id: m.id, tick: m.run.tick, status: m.run.status, defender: m.defender, source: m.source, originLabel: m.originLabel(), ...(m.run.sandbox ? { sandbox: true } : {}) });
    }
    if (path === '/api/import' && method === 'POST') {
      const { record, tick } = await validateImport(body);
      // Replay verifies the decisions, events and hashes; telemetry and defender.source are the sender's claim, so the save is 'imported' and never 'live'.
      let id: string;
      try {
        id = store.save(record, { label: 'imported', source: 'imported', defender: record.defender.kind.slice(0, 40), tick, provenance: 'imported' });
      } catch (e) {
        if (e instanceof QuotaError) throw new HttpError(409, 'saves_quota', e.message);
        throw e;
      }
      return sendJson(res, 201, { id, tick, status: record.status, orgHash: record.orgHash });
    }
    if (path === '/api/fixture/status' && method === 'GET') return sendJson(res, 200, fixtureStatus());
    if (path === '/api/fixture/run' && method === 'POST') {
      parse(emptyBody, body);
      const r = await runAndCacheFixtureValidation();
      if (r.status === 'blocked') return sendJson(res, 409, { error: 'isolation_unavailable', reason: r.reason ?? 'isolation unavailable' });
      return sendJson(res, 200, r);
    }
    if (seg[0] === 'api' && seg[1] === 'bench') {
      if (seg[2] === 'presets' && !seg[3] && method === 'GET') return sendJson(res, 200, benchService.presets());
      if (seg[2] === 'experiments' && !seg[3]) {
        if (method === 'GET') return sendJson(res, 200, { experiments: benchService.list() });
        if (method === 'POST') return sendJson(res, 201, benchService.create(parse(createExperimentBody, body)));
      }
      if (seg[2] === 'experiments' && seg[3] && /^[a-z0-9][a-z0-9-]{2,39}$/.test(seg[3])) {
        const id = seg[3];
        const action = seg[4];
        if (!action && method === 'GET') return sendJson(res, 200, benchService.detail(id));
        if (action === 'start' && method === 'POST') return sendJson(res, 202, await benchService.start(id, parse(startExperimentBody, body)));
        if (action === 'stop' && method === 'POST') { parse(emptyBody, body); return sendJson(res, 202, benchService.stop(id)); }
        if (method === 'GET' && action === 'report.json') {
          const text = JSON.stringify(benchService.report(id), null, 2);
          res.writeHead(200, { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'content-disposition': `inline; filename="report-${id}.json"` });
          return void res.end(text);
        }
        if (method === 'GET' && action === 'report.csv') {
          const text = benchService.csv(id);
          res.writeHead(200, { ...baseHeaders, 'content-type': 'text/csv; charset=utf-8', 'content-length': Buffer.byteLength(text), 'content-disposition': `attachment; filename="results-${id}.csv"` });
          return void res.end(text);
        }
        if (method === 'GET' && action === 'report.html') {
          const text = benchService.html(id);
          res.writeHead(200, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(text), 'content-disposition': `attachment; filename="summary-${id}.html"`,
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox" });
          return void res.end(text);
        }
      }
      throw new HttpError(404, 'not_found');
    }
    if (path === '/api/compare' && method === 'GET') return sendJson(res, 200, { rows: manager.compare() });

    if (seg[0] === 'api' && seg[1] === 'runs' && seg[2]) {
      const m = manager.get(seg[2]);
      if (!m) throw new HttpError(404, 'run_not_found');
      const action = seg[3];
      if (action === 'deck' && method === 'GET' && seg.length === 4) {
        if (!m.run.sandbox) throw new HttpError(409, 'not_sandbox');
        return sendJson(res, 200, m.run.playerDeck());
      }
      if (action === 'plays') {
        if (method === 'POST' && seg.length === 4) {
          const b = parse(playerBody, body);
          const result = m.run.queuePlayerPlay(b.envelope, b.play);
          if (!result.accepted) throw new HttpError(409, result.reason);
          return sendJson(res, 200, result);
        }
        if (method === 'DELETE' && seg.length === 5) {
          const b = parse(cancelPlayerBody, body);
          const result = m.run.cancelPlayerPlay(b.envelope, parse(playerIndex, seg[4]));
          if (!result.accepted) throw new HttpError(409, result.reason);
          return sendJson(res, 200, result);
        }
        throw new HttpError(404, 'not_found');
      }
      if (action === 'roles' && method === 'GET') {
        const query = parse(z.strictObject({ tick: z.coerce.number().int().min(0), view: viewQuery.default('defender') }), Object.fromEntries(url.searchParams));
        const record = m.record();
        const debug = record.config.harness?.visibility === 'debug';
        const selected = debug && query.view === 'defender' ? [] : record.decisions.filter((decision) => decision.tick === query.tick);
        return sendJson(res, 200, {
          decisions: selected, transitions: exportTransitions({ ...record, decisions: selected }),
          ...(query.view === 'observer' ? { opposition: record.oppositionDecisions?.filter((decision) => decision.tick === query.tick) ?? [],
            effects: record.opposition?.plays.filter((play) => play.tick === query.tick) ?? [],
            ...(record.sandbox ? { playerPlays: record.playerPlays?.filter((play) => play.tick === query.tick) } : {}),
            refusals: record.events.filter((event) => event.tick === query.tick && event.type === 'opposition_refused'),
          } : {}),
        });
      }
      if (action === 'score' && method === 'GET') {
        // Scoring labels live outside the defender projection: observer view of a completed run only.
        const q = parse(z.strictObject({ view: z.string().optional() }), Object.fromEntries(url.searchParams));
        if (q.view !== 'observer') throw new HttpError(403, 'observer_only', 'the score is available in the observer view only');
        if (m.busy) throw new HttpError(409, 'run_busy', `run is busy (${m.activity})`);
        if (m.run.status !== 'complete') throw new HttpError(409, 'run_not_complete', 'the score is available once the run is complete');
        return sendJson(res, 200, await benchService.score(m.record()));
      }
      if (action === 'transitions' && method === 'GET') {
        if (m.busy) throw new HttpError(409, 'run_busy');
        return sendJson(res, 200, { transitions: exportTransitions(m.record()) });
      }
      if (action === 'lessons' && method === 'GET') {
        const record = m.record();
        return sendJson(res, 200, { proposals: m.provenance === 'local' && !m.run.assisted && record.config.harness?.memory === 'learning' ? proposeLessons(record) : [] });
      }
      if (!action && method === 'GET') {
        const v = viewQuery.safeParse(url.searchParams.get('view') ?? 'defender');
        if (!v.success) throw new HttpError(400, 'invalid_view');
        return sendJson(res, 200, m.view(v.data));
      }
      if (action === 'snapshot' && method === 'GET') {
        const q = parse(snapshotQuery, Object.fromEntries(url.searchParams));
        const s = m.snapshotAt(q.view ?? 'defender', q.tick);
        if (!s) throw new HttpError(404, 'snapshot_not_found');
        return sendJson(res, 200, s);
      }
      if ((action === 'record' || action === 'export') && method === 'GET' && m.busy) throw new HttpError(409, 'run_busy', `run is busy (${m.activity})`);
      if (action === 'record' && method === 'GET') return sendJson(res, 200, m.record());
      if (action === 'export' && method === 'GET') {
        const text = JSON.stringify(m.record());
        res.writeHead(200, { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'content-disposition': `attachment; filename="blackwall-run-${m.id}.json"` });
        return void res.end(text);
      }
      if (action === 'save' && method === 'POST') {
        const b = parse(saveBody, body);
        return sendJson(res, 201, { id: manager.save(m, b.label) });
      }
      if (action === 'branch' && method === 'POST') {
        const b = parse(branchBody, body);
        const c = await manager.branch(m, b.atTick, b.defender as DefenderKind, !!b.mockProvider);
        return sendJson(res, 201, { id: c.id, parentId: m.id, tick: c.run.tick, defender: c.defender, source: c.source, originLabel: c.originLabel(), runId: c.run.engine.runId, ...(c.run.sandbox ? { sandbox: true } : {}) });
      }
      if (method === 'POST') {
        if (action === 'operator') {
          const b = parse(operatorBody, body);
          m.applyOperator(b.envelope, b.operation);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'speed') {
          const b = parse(z.strictObject({ speed: clockSpeedSchema }), body);
          if (m.finished) throw new HttpError(409, 'run_finished');
          m.setSpeed(b.speed);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'outage') {
          const b = parse(z.strictObject({ unavailable: z.boolean() }), body);
          if (m.busy || m.finished) throw new HttpError(409, m.busy ? 'run_busy' : 'run_finished');
          m.run.setInferenceUnavailable(b.unavailable);
          return sendJson(res, 200, { ok: true });
        }
        parse(emptyBody, body);
        if (action === 'pause') {
          m.pause();
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'stop') {
          m.stop();
          return sendJson(res, 200, { ok: true, status: m.run.status });
        }
        if (action === 'begin-incident' || action === 'step' || action === 'run-to-end' || action === 'retry' || action === 'play') {
          if (m.busy) throw new HttpError(409, 'run_busy', `run is busy (${m.activity})`);
          if (m.finished) throw new HttpError(409, 'run_finished', `run is ${m.run.status}`);
          if (action === 'begin-incident') {
            if (m.run.incidentStarted) throw new HttpError(409, 'incident_already_begun');
            m.run.beginIncident();
            m.snapshot();
            return sendJson(res, 200, { ok: true, tick: m.run.tick });
          }
          if (action === 'step') m.startStep();
          else if (action === 'play') m.startPlayback();
          else if (action === 'run-to-end') m.startRunToEnd();
          else {
            if (!m.run.canRetry) throw new HttpError(409, 'nothing_to_retry');
            m.startRetry();
          }
          return sendJson(res, 202, { ok: true, started: action });
        }
      }
    }
    throw new HttpError(404, 'not_found');
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
        const denied = checkRequest(req, port, token, isApi);
        if (denied) return sendJson(res, 403, { error: denied });
        if (isApi) return await api(req, res, url);
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
        const s = serveStatic(webDist, url.pathname, token);
        const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        res.writeHead(s.status, { ...baseHeaders, 'content-type': s.type, ...(s.isIndex ? { 'content-security-policy': csp } : {}) });
        res.end(req.method === 'HEAD' ? undefined : s.body);
      } catch (e) {
        if (res.headersSent) return void res.end();
        if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, message: e.message });
        if (e instanceof BenchHttpError) return sendJson(res, e.status, { error: e.code, message: e.message });
        if (e instanceof RunError) return sendJson(res, e.status, { error: e.code, message: e.message });
        if (e instanceof ImportError) return sendJson(res, 400, { error: e.code, message: e.message });
        sendJson(res, 500, { error: 'internal_error' });
      }
    })();
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 60000;

  const listen = (p: number) => new Promise<void>((resolve, reject) => {
    const onErr = (e: Error) => reject(e);
    server.once('error', onErr);
    server.listen(p, '127.0.0.1', () => { server.off('error', onErr); resolve(); });
  });
  try {
    await listen(opts.port ?? DEFAULT_PORT);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' && (e as NodeJS.ErrnoException).code !== 'EACCES') throw e;
    await listen(0);
  }
  port = (server.address() as AddressInfo).port;
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => (closing ??= (async () => {
    manager.stopAll(); // emergency stop: aborts in-flight inference, late results are discarded
    await benchService.shutdown(); // aborts in-process bench runners, releases their leases
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
    await mock?.close();
    store.close();
  })());
  return { server, port, url: `http://127.0.0.1:${port}/`, token, close };
}

export { SESSION_HEADER };

function orgPreview(org: OrgSpec) {
  const assetsByKind: Record<string, number> = {};
  for (const a of org.assets) assetsByKind[a.kind] = (assetsByKind[a.kind] ?? 0) + 1;
  return {
    name: org.name, kind: org.kind, template: org.template, source: org.source, orgHash: orgHash(org),
    range: { sizeMin: ORG_MIN_SIZE, sizeMax: ORG_MAX_SIZE, templates: ORG_TEMPLATES },
    departments: org.departments.length, staff: org.staff.length, assets: org.assets.length, assetsByKind,
    jobs: org.jobs.length, edges: org.edges.length, sessions: assetsByKind.session ?? 0, maintenanceWindows: org.maintenance.length,
  };
}
