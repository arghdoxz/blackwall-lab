import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ENGINE_VERSION } from '@blackwall/core';
import { ConfigError, loadConfig, providerTest, startMockProvider, type MockProvider, type ProviderConfig } from '@blackwall/providers';
import { Mutex } from './mutex';
import { RunManager, type DefenderKind } from './runs';
import { SESSION_HEADER, checkRequest } from './security';
import { serveStatic } from './static';

export const DEFAULT_PORT = 5317;
const MAX_BODY = 16 * 1024;

export interface ServerOptions {
  /** Preferred port (0 = any free). Falls back to a free port when busy. */
  port?: number;
  webDist?: string;
  runsDir?: string;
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

const createRunBody = z.object({
  seed: z.number().int().min(0).max(4294967295),
  defender: z.enum(['none', 'playbook', 'adaptive', 'model']),
  mockProvider: z.boolean().optional(),
}).strict();
const testBody = z.object({ mockProvider: z.boolean().optional() }).strict();
const emptyBody = z.object({}).strict();
const viewQuery = z.enum(['defender', 'observer']);

export async function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const webDist = opts.webDist ?? fileURLToPath(new URL('../../web/dist', import.meta.url));
  const runsDir = opts.runsDir ?? fileURLToPath(new URL('../../../runs', import.meta.url));
  const token = opts.token ?? randomBytes(32).toString('hex');
  const lock = new Mutex();
  let mock: MockProvider | null = null;
  let mockStarting: Promise<MockProvider> | null = null;
  let port = 0;

  const loadProvider = (): { config: ProviderConfig; source: 'local' | 'example'; file: string } => {
    const l = loadConfig(opts.providerUrl ? { providerUrl: opts.providerUrl } : {});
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
  const manager = new RunManager({ runsDir, lock, providerFor });

  async function readJson(req: IncomingMessage): Promise<unknown> {
    if (req.method === 'GET' || req.method === 'HEAD') return undefined;
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > MAX_BODY) throw new HttpError(413, 'body_too_large');
      chunks.push(c as Buffer);
    }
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

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const body = await readJson(req);
    const seg = path.split('/').filter(Boolean); // ['api', ...]

    if (path === '/api/status' && method === 'GET') {
      let provider: unknown;
      try {
        const l = loadProvider();
        provider = { baseUrl: l.config.baseUrl, model: l.config.model, source: l.source, file: l.file };
      } catch (e) {
        provider = { error: e instanceof ConfigError ? e.message : 'provider config unavailable' };
      }
      return sendJson(res, 200, { name: 'blackwall-lab', version: ENGINE_VERSION, scenario: 'First Contact', provider });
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
    if (path === '/api/runs' && method === 'POST') {
      const b = parse(createRunBody, body);
      const m = await manager.create(b.seed, b.defender as DefenderKind, !!b.mockProvider);
      return sendJson(res, 201, { id: m.id, seed: m.seed, defender: m.defender, source: m.source, originLabel: m.originLabel() });
    }
    if (path === '/api/compare' && method === 'GET') return sendJson(res, 200, { rows: manager.compare() });

    if (seg[0] === 'api' && seg[1] === 'runs' && seg[2]) {
      const m = manager.get(seg[2]);
      if (!m) throw new HttpError(404, 'run_not_found');
      const action = seg[3];
      if (!action && method === 'GET') {
        const v = viewQuery.safeParse(url.searchParams.get('view') ?? 'defender');
        if (!v.success) throw new HttpError(400, 'invalid_view');
        return sendJson(res, 200, m.view(v.data));
      }
      if (action === 'record' && method === 'GET') return sendJson(res, 200, m.record());
      if (method === 'POST') {
        parse(emptyBody, body);
        if (action === 'stop') {
          m.stop();
          return sendJson(res, 200, { ok: true, status: m.run.status });
        }
        if (action === 'begin-incident' || action === 'step' || action === 'run-to-end' || action === 'retry') {
          if (m.busy) throw new HttpError(409, 'run_busy', `run is busy (${m.activity})`);
          if (m.finished) throw new HttpError(409, 'run_finished', `run is ${m.run.status}`);
          if (action === 'begin-incident') {
            if (m.run.incidentStarted) throw new HttpError(409, 'incident_already_begun');
            m.run.beginIncident();
            m.snapshot();
            return sendJson(res, 200, { ok: true, tick: m.run.tick });
          }
          if (action === 'step') m.startStep();
          else if (action === 'run-to-end') m.startRunToEnd();
          else {
            if (!m.view('defender').canRetry) throw new HttpError(409, 'nothing_to_retry');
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
  return {
    server, port, url: `http://127.0.0.1:${port}/`, token,
    close: async () => {
      manager.stopAll();
      await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
      await mock?.close();
    },
  };
}

export { SESSION_HEADER };
