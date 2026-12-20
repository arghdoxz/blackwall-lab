import { describe, expect, it } from 'vitest';
import { Run, harnessSchema, resolveOpposition, replayRecord, scopedProjection, type Decision } from '@blackwall/core';
import { ProviderScheduler, buildPrompt, createHarness, providerRoute, routeSchema, startMockProvider, syntheticProjection } from '../src';

const wait: Decision = { action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: 11 };
const response = (value: unknown) => Response.json({ model: 'test-model', choices: [{ message: { content: `<think>PRIVATE_REASONING</think>${JSON.stringify(value)}` } }], usage: { prompt_tokens: 35, completion_tokens: 12 } });
const localRoute = (id = 'basalt') => providerRoute(routeSchema.parse({ id, kind: 'compatible', baseUrl: 'http://127.0.0.1:12345/v1', model: 'test-model', retries: 0 }), { source: 'mock' });

describe('role harness', () => {
  it.each(['sensors', 'debug'] as const)('keeps the sandbox play sentinel out of %s defender projections and model requests', async (visibility) => {
    const config = harnessSchema.parse({ visibility });
    const requests: string[] = [];
    const projections: string[] = [];
    const legacyPrompts: string[] = [];
    const { decider } = createHarness({
      kind: 'specialists', config, providers: new Map([['basalt', localRoute()]]), scheduler: new ProviderScheduler(),
      fetchImpl: async (_url, init) => { requests.push(String(init?.body)); return response(wait); },
    });
    const run = new Run({ seed: 42, opposition: resolveOpposition({ scenario: 'first-contact', player: true }), harness: config,
      decider: { ...decider, decide: (p, signal, debug, options) => {
        projections.push(JSON.stringify(p));
        legacyPrompts.push(JSON.stringify(buildPrompt(p)));
        expect(debug).toBeUndefined();
        return decider.decide(p, signal, debug, options);
      } },
    });
    run.beginIncident();
    const play = { cardId: 'availability_drop', zoneId: 'zone:operations', targetId: 'file-svc' };
    const sentinel = 'sandbox-hidden-target-sentinel';
    const { envelope } = run.playerDeck()!;
    expect(run.queuePlayerPlay(envelope, play).accepted).toBe(true);
    expect(run.queuePlayerPlay(envelope, { ...play, targetId: sentinel }).accepted).toBe(true);
    expect(JSON.stringify(run.playerDeck()!.queued)).toContain(sentinel);
    const before = run.roleProjection();
    projections.push(JSON.stringify(before));
    legacyPrompts.push(JSON.stringify(buildPrompt(before)));
    for (let i = 0; i < 5; i++) await run.step();

    expect(run.record().playerPlays).toEqual([
      { ...play, outcome: 'played', tick: 1 }, { ...play, targetId: sentinel, outcome: 'bad_target', tick: 1 },
    ]);
    expect(run.spectatorView().hidden.opposition?.plays).toContainEqual(expect.objectContaining({ ...play, actorId: 'player' }));
    expect(run.roleProjection().evidence).toContainEqual(expect.objectContaining({ assetId: play.targetId, kind: 'availability_decline' }));
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const payload of [...requests, ...projections, ...legacyPrompts]) {
      expect(payload).not.toMatch(/\bplayer\b|actorId|playerPlays|queued/);
      expect(payload).not.toContain(play.cardId);
      expect(payload).not.toContain(sentinel);
    }
  });

  it('serializes role calls across runs and audits the exact messages delivered', async () => {
    const route = localRoute();
    const scheduler = new ProviderScheduler();
    const captured: { messages: { role: string; content: string }[] }[] = [];
    let active = 0;
    let max = 0;
    const fake: typeof fetch = async (_url, init) => {
      captured.push(JSON.parse(String(init?.body)));
      max = Math.max(max, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return response(wait);
    };
    const config = harnessSchema.parse({ visibility: 'current' });
    const providers = new Map([['basalt', route]]);
    const p = scopedProjection(syntheticProjection(), config, []);
    const first = createHarness({ kind: 'specialists', config, providers, scheduler, fetchImpl: fake }).decider;
    const second = createHarness({ kind: 'specialists', config, providers, scheduler, fetchImpl: fake }).decider;
    const [a, b] = await Promise.all([first.decide(p, new AbortController().signal), second.decide(p, new AbortController().signal)]);
    expect(a.ok && b.ok).toBe(true);
    expect(max).toBe(1);
    expect(a.roles?.map((role) => role.status)).toEqual(['proposed', 'chosen']);
    expect(a.origin).toBe('model:coordinator:basalt');
    const input = a.roles?.[0]?.input as { user: string; system: string };
    expect(captured[0]?.messages.map((message) => message.content)).toEqual([input.system, input.user]);
    const seen = JSON.parse(input.user);
    expect(seen.evidence).toEqual([]);
    expect(seen).not.toHaveProperty('recentOutcomes');
    expect(seen).not.toHaveProperty('failedApproaches');
    expect(seen).not.toHaveProperty('scenarioId');
    expect(JSON.parse((a.roles?.[1]?.input as { user: string }).user).legalTargets).toEqual(seen.legalTargets);
    expect(JSON.stringify([a, b])).not.toContain('PRIVATE_REASONING');
  });

  it('rejects unshown evidence, instructions and wrong effects before the engine can act', async () => {
    const providers = new Map([['basalt', localRoute()]]);
    const config = harnessSchema.parse({ visibility: 'current' });
    const p = scopedProjection(syntheticProjection(), config, []);
    for (const value of [{ ...wait, shell: 'sentinel' }, { ...wait, expectedEffect: 'stop_loss' }, { ...wait, evidenceIds: ['ev-0001'] }]) {
      const { decider } = createHarness({ kind: 'model', config, providers, scheduler: new ProviderScheduler(), fetchImpl: async () => response(value) });
      const result = await decider.decide(p, new AbortController().signal);
      expect(result).toMatchObject({ ok: false, roles: [{ status: 'invalid' }] });
      expect(JSON.stringify(result)).not.toContain('sentinel');
    }
  });

  it('uses native provider contracts, denies unpaid consent bypass and redacts echoes', async () => {
    const keys = { credential: 'synthetic-secret-sentinel', consent: true };
    const config = harnessSchema.parse({ routes: { analyst: 'a', coordinator: 'b' }, maxSpendMicros: 1_000_000 });
    const a = routeSchema.parse({ id: 'a', model: 'model-a', kind: 'openai', inputMicrosPerMillion: 500_000, outputMicrosPerMillion: 500_000 });
    const b = routeSchema.parse({ ...a, id: 'b', model: 'model-b', kind: 'anthropic' });
    const providers = new Map([['a', providerRoute(a, keys)], ['b', providerRoute(b, keys)]]);
    const requests: { url: string; init?: RequestInit }[] = [];
    const fake: typeof fetch = async (url, init) => {
      requests.push({ url: String(url), ...(init ? { init } : {}) });
      if (String(url).includes('anthropic')) return Response.json({ model: keys.credential, content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: JSON.stringify({ ...wait, explanation: keys.credential }) }], usage: { input_tokens: 20, output_tokens: 10 } });
      return response(wait);
    };
    const make = () => createHarness({ kind: 'multi-provider', config, providers, scheduler: new ProviderScheduler(), fetchImpl: fake }).decider;
    const result = await make().decide(syntheticProjection(), new AbortController().signal);
    expect(result.ok).toBe(true);
    expect(requests.map((request) => request.url)).toEqual(['https://api.openai.com/v1/chat/completions', 'https://api.anthropic.com/v1/messages']);
    expect(requests.every((request) => request.init?.redirect === 'error')).toBe(true);
    expect(JSON.parse(String(requests[0]?.init?.body))).toHaveProperty('max_completion_tokens');
    expect(JSON.parse(String(requests[1]?.init?.body))).toHaveProperty('output_config.format');
    expect(new Headers(requests[1]?.init?.headers).get('x-api-key')).toBe(keys.credential);
    expect(JSON.stringify(result)).not.toContain(keys.credential);
    expect(JSON.stringify(result)).not.toContain('hidden');
    providers.set('b', providerRoute(b));
    const denied = await make().decide(syntheticProjection(), new AbortController().signal);
    expect(denied.error?.message).toBe('remote_consent_or_credential_required');
    expect(requests).toHaveLength(3);
  });

  it('keeps queued cancellation, rate limits and cumulative request ceilings explicit', async () => {
    const scheduler = new ProviderScheduler();
    const config = harnessSchema.parse({ maxRequests: 1 });
    const settings = { ...localRoute().settings, requestsPerMinute: 1 };
    const providers = new Map([['basalt', providerRoute(settings, { source: 'mock' })]]);
    let release!: () => void;
    let started!: () => void;
    let calls = 0;
    const startedRequest = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake: typeof fetch = async () => { calls++; started(); await gate; return response(wait); };
    const make = () => createHarness({ kind: 'model', config, providers, scheduler, fetchImpl: fake }).decider;
    const first = make();
    const pending = first.decide(syntheticProjection(), new AbortController().signal);
    await startedRequest;
    const cancel = new AbortController();
    const queued = make().decide(syntheticProjection(), cancel.signal);
    cancel.abort();
    expect((await queued).error?.message).toBe('cancelled');
    release();
    await pending;
    expect((await make().decide(syntheticProjection(), new AbortController().signal)).error?.message).toBe('rate_limit');
    providers.set('basalt', localRoute());
    expect((await first.decide(syntheticProjection(), new AbortController().signal)).error?.message).toBe('budget_exhausted');
    expect(calls).toBe(1);
  });

  it('uses a fake HTTP server for numerical card selection and replays without it', async () => {
    const fake = await startMockProvider();
    try {
      const route = providerRoute(routeSchema.parse({ id: 'basalt', kind: 'compatible', model: fake.modelId, baseUrl: fake.baseUrl }), { source: 'mock' });
      const config = harnessSchema.parse({ visibility: 'investigation' });
      const { decider, opposition } = createHarness({ kind: 'specialists', config, providers: new Map([['basalt', route]]), scheduler: new ProviderScheduler() });
      const run = new Run({ seed: 41, episodeLength: 20, incidentAt: 5, decider, harness: config, oppositionDecider: opposition, opposition: resolveOpposition({ scenario: 'adaptive-duel', opponent: 'model' }) });
      await run.runToEnd();
      const record = run.record();
      expect(record.oppositionDecisions?.[0]).toMatchObject({ tick: 6, result: { status: 'choice', play: { cardId: 'integrity_drain' } } });
      expect(record.opposition?.harmDealt).toBeGreaterThan(0);
      expect(record.decisions.some((decision) => decision.roles?.length === 2)).toBe(true);
      expect(JSON.stringify(record.oppositionDecisions)).not.toContain('carrierTruth');
      const calls = fake.requests.length;
      expect((await replayRecord(record)).match).toBe(true);
      expect(fake.requests).toHaveLength(calls);
      expect((await replayRecord({ ...record, oppositionDecisions: [] })).match).toBe(false);
    } finally {
      await fake.close();
    }
  });

  it('freezes before applying a slow numerical model choice', async () => {
    const config = harnessSchema.parse({});
    let ready!: () => void;
    let result!: () => void;
    const received = new Promise<void>((resolve) => { ready = resolve; });
    const reply = new Promise<void>((resolve) => { result = resolve; });
    const run = new Run({ seed: 41, incidentAt: 0, decider: null, harness: config, opposition: resolveOpposition({ scenario: 'adaptive-duel', opponent: 'model' }), oppositionDecider: {
      async choose(_actorId, observation) { ready(); await reply; return { result: { status: 'choice', play: observation.legalPlays[0]! } }; },
    } });
    const pending = run.step();
    await received;
    run.stop();
    expect((await pending).outcome).toBe('cancelled');
    result();
    await Promise.resolve();
    expect(run.tick).toBe(0);
    expect(run.record().opposition?.plays).toEqual([]);
    expect(run.record().oppositionDecisions).toEqual([]);
  });
});
