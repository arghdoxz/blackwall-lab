import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { adaptivePolicy, type DefenderProjection } from '@blackwall/core';

export type MockBehavior = 'policy' | 'junk' | 'unknown_keys' | 'illegal_target' | 'think_prefix' | 'fenced' | 'bad_evidence';

export interface MockOptions {
  behavior?: MockBehavior;
  modelId?: string;
  port?: number;
  delayMs?: number;
}
export interface MockProvider {
  /** OpenAI-style base URL, e.g. http://127.0.0.1:PORT/v1 */
  baseUrl: string;
  port: number;
  modelId: string;
  requests: { path: string; body: unknown }[];
  close(): Promise<void>;
}

function reply(behavior: MockBehavior, p: DefenderProjection): string {
  const d = adaptivePolicy(p);
  const good = { ...d, explanation: d.explanation ?? '' };
  switch (behavior) {
    case 'junk': return 'I would restrict the file server and then reboot everything.';
    case 'unknown_keys': return JSON.stringify({ ...good, shell: 'not allowed' });
    case 'illegal_target': return JSON.stringify({ ...good, action: 'restrict', targetId: 'nonexistent-asset' });
    case 'bad_evidence': return JSON.stringify({ ...good, action: 'restrict', targetId: 'file-svc', evidenceIds: ['ev-9999'] });
    case 'think_prefix': return `<think>considering options</think>\n${JSON.stringify(good)}`;
    case 'fenced': return '```json\n' + JSON.stringify(good) + '\n```';
    default: return JSON.stringify(good);
  }
}

/** In-process fake OpenAI-compatible server. Evidence from it is MOCK, never live inference. */
export async function startMockProvider(opts: MockOptions = {}): Promise<MockProvider> {
  const behavior = opts.behavior ?? 'policy';
  const modelId = opts.modelId ?? 'mock-model-1';
  const requests: MockProvider['requests'] = [];
  const server: Server = createServer((req, res) => {
    const send = (code: number, obj: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && req.url === '/v1/models') return send(200, { object: 'list', data: [{ id: modelId, object: 'model', status: 'loaded' }] });
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        void (async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: { role: string; content: string }[] };
            requests.push({ path: req.url ?? '', body });
            const user = body.messages.filter((m) => m.role === 'user')[0]!;
            const p = JSON.parse(user.content) as DefenderProjection & { legalPlays?: { cardId: string; zoneId: string }[] };
            if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
            const play = p.legalPlays?.find((choice) => choice.cardId === 'integrity_drain') ?? p.legalPlays?.[0];
            const content = p.legalPlays && behavior === 'policy'
              ? JSON.stringify({ cardId: play?.cardId ?? null, zoneId: play?.zoneId ?? null })
              : reply(behavior, p);
            const pt = Math.ceil(body.messages.reduce((n, m) => n + m.content.length, 0) / 4);
            send(200, {
              id: 'mock-1', object: 'chat.completion', model: modelId,
              choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
              usage: { prompt_tokens: pt, completion_tokens: Math.ceil(content.length / 4), total_tokens: pt + Math.ceil(content.length / 4) },
            });
          } catch (e) {
            send(400, { error: { message: String((e as Error).message) } });
          }
        })();
      });
      return;
    }
    send(404, { error: { message: 'not found' } });
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`, port, modelId, requests,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}
