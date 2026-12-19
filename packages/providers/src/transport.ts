import { z } from 'zod';
import { providerId, type HarnessConfig, type ModelRole, type RoleAudit, type TokenUsage } from '@blackwall/core';
import { assertLoopbackUrl } from './config';

export const routeSchema = z.strictObject({
  id: providerId,
  kind: z.enum(['compatible', 'openai', 'anthropic']),
  baseUrl: z.string().max(350).optional(),
  model: z.string().regex(/^[A-Za-z0-9_./:@-]{1,120}$/),
  timeoutMs: z.number().int().min(50).max(120_000).default(30_000),
  maxOutputTokens: z.number().int().min(32).max(4096).default(200),
  temperature: z.number().min(0).max(1).default(0.2),
  retries: z.number().int().min(0).max(2).default(1),
  requestsPerMinute: z.number().int().min(1).max(600).default(60),
  inputMicrosPerMillion: z.number().int().min(0).max(1_000_000_000).optional(),
  outputMicrosPerMillion: z.number().int().min(0).max(1_000_000_000).optional(),
  compatibleOutputLimit: z.enum(['max_tokens', 'max_completion_tokens']).default('max_tokens'),
});
export type RouteSettings = z.infer<typeof routeSchema>;
export type Reservation = NonNullable<RoleAudit['reservation']>;
export interface ProviderRoute {
  settings: RouteSettings;
  destination: URL;
  remote: boolean;
  source: 'live' | 'mock';
  credential?: string;
  consent: boolean;
  reasoningEffort?: string;
}
export interface CompletionInput { system: string; user: string; name: string; schema: Record<string, unknown> }
interface CompletionResult {
  content?: string;
  reason?: string;
  usage?: TokenUsage;
  model?: string;
  reservation?: Reservation;
}

export function providerRoute(settings: RouteSettings, keys: { credential?: string; consent?: boolean; source?: 'live' | 'mock'; reasoningEffort?: string } = {}): ProviderRoute {
  if (settings.kind !== 'compatible' && settings.baseUrl) throw new Error('Native provider endpoints are fixed');
  const raw = settings.kind === 'openai' ? 'https://api.openai.com/v1' : settings.kind === 'anthropic' ? 'https://api.anthropic.com/v1' : settings.baseUrl;
  if (!raw) throw new Error('A compatible provider needs a base URL');
  let destination: URL;
  try { destination = new URL(raw); } catch { throw new Error('Provider endpoint is invalid'); }
  if (destination.username || destination.password || destination.search || destination.hash) throw new Error('Use a provider URL without credentials, query or fragment');
  let remote = true;
  try { assertLoopbackUrl(destination.href); remote = false; } catch { /* Remote endpoints are validated below. */ }
  if (remote && destination.protocol !== 'https:') throw new Error('Remote providers require HTTPS');
  if (remote && (settings.inputMicrosPerMillion === undefined || settings.outputMicrosPerMillion === undefined)) throw new Error('Set both input and output prices for remote inference');
  if (keys.credential && !/^[!-~]{1,1000}$/.test(keys.credential)) throw new Error('Provider credential format is invalid');
  return {
    settings, destination, remote, source: keys.source ?? 'live', consent: keys.consent ?? false,
    ...(keys.credential ? { credential: keys.credential } : {}), ...(keys.reasoningEffort ? { reasoningEffort: keys.reasoningEffort } : {}),
  };
}

export class RunBudget {
  private ledger: Reservation;
  constructor(private limits: Reservation, used: Reservation = { requests: 0, tokens: 0, spendMicros: 0 }) { this.ledger = { ...used }; }

  reserve(amount: Reservation): boolean {
    const next = { requests: this.ledger.requests + amount.requests, tokens: this.ledger.tokens + amount.tokens, spendMicros: this.ledger.spendMicros + amount.spendMicros };
    if (next.requests > this.limits.requests || next.tokens > this.limits.tokens || next.spendMicros > this.limits.spendMicros) return false;
    this.ledger = next;
    return true;
  }

  reconcile(reserved: Reservation, actual: Reservation): void {
    this.ledger.tokens += actual.tokens - reserved.tokens;
    this.ledger.spendMicros += actual.spendMicros - reserved.spendMicros;
  }
}

export function existingReservations(roles: readonly RoleAudit[]): Reservation {
  const used = { requests: 0, tokens: 0, spendMicros: 0 };
  for (const role of roles) {
    if (!role.reservation) continue;
    used.requests += role.reservation.requests;
    used.tokens += role.reservation.tokens;
    used.spendMicros += role.reservation.spendMicros;
  }
  return used;
}

export function runBudget(config: HarnessConfig, used?: Reservation): RunBudget {
  return new RunBudget({ requests: config.maxRequests, tokens: config.maxTokens, spendMicros: config.maxSpendMicros }, used);
}

interface Waiter { order: number; signal: AbortSignal; resolve: (release?: () => void) => void; onAbort: () => void }
export class ProviderScheduler {
  private waiting = new Map<ModelRole, Waiter[]>();
  private ticket = 0;
  private active = false;
  private recent = new Map<string, number[]>();
  constructor(private lease?: (signal: AbortSignal) => Promise<() => void>) {}

  private handoff(): void {
    if (this.active) return;
    const queue = [...this.waiting.values()].filter((entries) => entries.length).sort((a, b) => a[0]!.order - b[0]!.order)[0];
    const next = queue?.shift();
    if (!next) return;
    next.signal.removeEventListener('abort', next.onAbort);
    this.active = true;
    next.resolve(() => { this.active = false; this.handoff(); });
  }

  private acquire(role: ModelRole, signal: AbortSignal): Promise<(() => void) | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const queue = this.waiting.get(role) ?? [];
      this.waiting.set(role, queue);
      const waiter = { signal, resolve, order: ++this.ticket, onAbort: () => {
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
        resolve(undefined);
      } };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      queue.push(waiter);
      this.handoff();
    });
  }

  async complete(role: ModelRole, route: ProviderRoute, input: CompletionInput, budget: RunBudget, cancel: AbortSignal, f: typeof fetch = fetch): Promise<CompletionResult> {
    if (route.remote && (!route.consent || !route.credential)) return { reason: 'remote_consent_or_credential_required' };
    const deadline = AbortSignal.timeout(route.settings.timeoutMs);
    const signal = AbortSignal.any([cancel, deadline]);
    const release = await this.acquire(role, signal);
    if (!release) return { reason: cancel.aborted ? 'cancelled' : 'timeout' };
    let releaseShared: (() => void) | undefined;
    try {
      if (this.lease) {
        try { releaseShared = await this.lease(signal); } catch { return { reason: cancel.aborted ? 'cancelled' : 'timeout' }; }
      }
      if (signal.aborted) return { reason: cancel.aborted ? 'cancelled' : 'timeout' };
      const { settings } = route;
      const key = `${route.destination.origin}${route.destination.pathname}`;
      const now = Date.now();
      const recent = (this.recent.get(key) ?? []).filter((time) => time > now - 60_000);
      if (recent.length >= settings.requestsPerMinute) return { reason: 'rate_limit' };
      const { body, path, headers } = requestFor(route, input);
      const inputBound = Buffer.byteLength(body) + 512;
      const reserve = usageCost(settings, inputBound, settings.maxOutputTokens);
      if (!budget.reserve(reserve)) return { reason: 'budget_exhausted' };
      this.recent.set(key, [...recent, now]);
      try {
        const res = await f(`${route.destination.href.replace(/\/+$/, '')}/${path}`, { method: 'POST', headers, body, signal, redirect: 'error' });
        if (!res.ok) {
          await res.body?.cancel();
          return { reason: `http_${res.status}`, reservation: reserve };
        }
        const data = await readReply(res);
        if (signal.aborted) return { reason: cancel.aborted ? 'cancelled' : 'timeout', reservation: reserve };
        const reply = decodeReply(data, settings.kind);
        const actual = reply.usage ? usageCost(settings, reply.usage.promptTokens ?? 0, reply.usage.completionTokens ?? 0) : reserve;
        budget.reconcile(reserve, actual);
        return { ...reply, reservation: actual };
      } catch {
        return { reason: cancel.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : 'provider_unavailable', reservation: reserve };
      }
    } finally {
      releaseShared?.();
      release();
    }
  }
}

function usageCost(settings: RouteSettings, input: number, output: number): Reservation {
  const charge = (tokens: number, rate = 0) => Math.ceil(tokens * rate / 1_000_000);
  return { requests: 1, tokens: input + output, spendMicros: charge(input, settings.inputMicrosPerMillion) + charge(output, settings.outputMicrosPerMillion) };
}

function requestFor(route: ProviderRoute, input: CompletionInput): { body: string; path: string; headers: Record<string, string> } {
  const { settings } = route;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const user = { role: 'user', content: input.user };
  if (settings.kind === 'anthropic') {
    headers['anthropic-version'] = '2026-10-21';
    if (route.credential) headers['x-api-key'] = route.credential;
    return { path: 'messages', headers, body: JSON.stringify({
      model: settings.model, max_tokens: settings.maxOutputTokens, temperature: settings.temperature, system: input.system, messages: [user],
      output_config: { format: { type: 'json_schema', schema: input.schema } },
    }) };
  }
  if (route.credential) headers.authorization = `Bearer ${route.credential}`;
  return { path: 'chat/completions', headers, body: JSON.stringify({
    model: settings.model, messages: [{ role: 'system', content: input.system }, user], stream: false,
    [settings.kind === 'openai' ? 'max_completion_tokens' : settings.compatibleOutputLimit]: settings.maxOutputTokens,
    ...(settings.kind === 'compatible' ? { temperature: settings.temperature, ...(route.reasoningEffort ? { reasoning_effort: route.reasoningEffort } : {}) } : {}),
    response_format: { type: 'json_schema', json_schema: { name: input.name, strict: true, schema: input.schema } },
  }) };
}

async function readReply(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return JSON.parse(text + decoder.decode());
      bytes += part.value.byteLength;
      if (bytes > 256 * 1024) throw new Error('Provider reply too large');
      text += decoder.decode(part.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const count = z.number().int().min(0).max(10_000_000);
const replySchema = z.object({
  model: z.string().regex(/^[A-Za-z0-9_./:@-]{1,120}$/).optional().catch(undefined),
  usage: z.object({ prompt_tokens: count.optional(), completion_tokens: count.optional(), input_tokens: count.optional(), output_tokens: count.optional(), cache_creation_input_tokens: count.optional(), cache_read_input_tokens: count.optional() }).optional().catch(undefined),
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }).optional() })).optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
});
function decodeReply(raw: unknown, kind: RouteSettings['kind']): CompletionResult {
  const parsed = replySchema.safeParse(raw);
  if (!parsed.success) return { reason: 'invalid_provider_reply' };
  const r = parsed.data;
  const content = kind === 'anthropic' ? r.content?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('') : r.choices?.[0]?.message?.content;
  const prompt = kind === 'anthropic' ? r.usage?.input_tokens : r.usage?.prompt_tokens;
  const completion = kind === 'anthropic' ? r.usage?.output_tokens : r.usage?.completion_tokens;
  const input = prompt === undefined ? undefined : prompt + (r.usage?.cache_creation_input_tokens ?? 0) + (r.usage?.cache_read_input_tokens ?? 0);
  return {
    ...(content ? { content } : { reason: 'empty_provider_reply' }), ...(r.model ? { model: r.model } : {}),
    ...(input === undefined || completion === undefined ? {} : { usage: { promptTokens: input, completionTokens: completion, totalTokens: input + completion } }),
  };
}
