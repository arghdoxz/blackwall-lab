import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { Run, replayRecord } from '@blackwall/core';
import {
  ConfigError, OpenAICompatibleProvider, assertLoopbackUrl, buildPrompt, extractJson, listModels, loadConfig, providerConfigSchema,
  providerTest, startMockProvider, syntheticProjection, type MockBehavior, type ProviderConfig,
} from '../src/index';

const cfg = (baseUrl: string, extra: Partial<ProviderConfig> = {}): ProviderConfig =>
  providerConfigSchema.parse({ kind: 'openai-compatible', baseUrl, model: 'test-model', timeoutMs: 5000, ...extra });
const never = () => new AbortController().signal;

async function closedPort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

describe('model unavailable', () => {
  it('closed port: missed_decision events, run completes, no rule substitution', async () => {
    const port = await closedPort();
    const provider = new OpenAICompatibleProvider(cfg(`http://127.0.0.1:${port}/v1`));
    const run = new Run({ seed: 42, decider: provider, incidentAt: 5, defenderKind: 'model' });
    await run.runToEnd();
    const rec = run.record();
    expect(rec.status).toBe('complete');
    const missed = rec.events.filter((e) => e.type === 'missed_decision');
    expect(missed.length).toBeGreaterThan(0);
    expect(rec.events.filter((e) => e.type === 'decision_accepted')).toHaveLength(0);
    expect(rec.events.some((e) => e.origin?.startsWith('rules:'))).toBe(false);
    expect(rec.metrics.decisions.accepted + rec.metrics.decisions.waits).toBe(0);
    expect(rec.metrics.decisions.missed).toBe(missed.length);
    expect(rec.metrics.jobs.dropped).toBeGreaterThan(0); // world kept running
    expect((await replayRecord(rec)).match).toBe(true); // missed decisions replay too
  });
  it('providerTest reports actionable diagnostics when unreachable', async () => {
    const r = await providerTest(cfg(`http://127.0.0.1:${await closedPort()}/v1`));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('unreachable');
    expect(r.diagnostics.join(' ')).toMatch(/Is Basalt running/);
  });
});

describe('malformed model replies', () => {
  const cases: MockBehavior[] = ['junk', 'unknown_keys', 'illegal_target', 'bad_evidence'];
  for (const behavior of cases) {
    it(`${behavior}: rejected, retried once (2 attempts), then missed`, async () => {
      const mock = await startMockProvider({ behavior });
      try {
        const provider = new OpenAICompatibleProvider(cfg(mock.baseUrl), { source: 'mock' });
        const r = await provider.decide(syntheticProjection(), never());
        expect(r.ok).toBe(false);
        expect(r.attempts).toBe(2);
        expect(mock.requests).toHaveLength(2);
        expect(r.error?.code).toBe('invalid_decision');
        const run = new Run({ seed: 42, decider: new OpenAICompatibleProvider(cfg(mock.baseUrl), { source: 'mock' }), incidentAt: 5 });
        await run.runToEnd();
        const rec = run.record();
        expect(rec.metrics.decisions.missed).toBeGreaterThan(0);
        expect(rec.metrics.decisions.accepted + rec.metrics.decisions.waits).toBe(0);
        expect(rec.decisions.every((d) => d.attempts === 2)).toBe(true);
      } finally {
        await mock.close();
      }
    });
  }
  it('maxRetries=0 makes a single attempt', async () => {
    const mock = await startMockProvider({ behavior: 'junk' });
    try {
      const r = await new OpenAICompatibleProvider(cfg(mock.baseUrl, { maxRetries: 0 })).decide(syntheticProjection(), never());
      expect(r.attempts).toBe(1);
      expect(mock.requests).toHaveLength(1);
    } finally { await mock.close(); }
  });
  it('tolerates a leading <think> block and a single json fence, but nothing else', () => {
    const j = '{"a":1}';
    expect(extractJson(`<think>hmm</think>\n${j}`)).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('```json\n' + j + '\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson(`Sure! ${j}`).ok).toBe(false);
    expect(extractJson(`${j} thanks`).ok).toBe(false);
    expect(extractJson('<think>unclosed ' + j).ok).toBe(false);
    expect(extractJson('[1]').ok).toBe(false);
  });
  for (const behavior of ['think_prefix', 'fenced'] as const) {
    it(`accepts ${behavior} replies on the first attempt`, async () => {
      const mock = await startMockProvider({ behavior });
      try {
        const p = syntheticProjection();
        const r = await new OpenAICompatibleProvider(cfg(mock.baseUrl)).decide(p, never());
        expect(r.attempts).toBe(1);
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
      } finally { await mock.close(); }
    });
  }
});

describe('prompt, request hygiene, mock end-to-end', () => {
  it('request body carries the strict schema, reasoning_effort and no auth headers/hidden data', async () => {
    const mock = await startMockProvider();
    try {
      const run = new Run({ seed: 42, decider: new OpenAICompatibleProvider(cfg(mock.baseUrl, { reasoningEffort: 'none' }), { source: 'mock' }), incidentAt: 5 });
      await run.runToEnd();
      expect(mock.requests.length).toBeGreaterThan(5);
      const all = JSON.stringify(mock.requests.map((r) => r.body)) + JSON.stringify(run.record().decisions);
      for (const f of ['SENTINEL', 'first-contact', 'First Contact', 'integrity_loss', 'identity_anomaly', 'benign_load_spike', 'carrierTruth', 'scenario']) expect(all, f).not.toContain(f);
      expect(all.toLowerCase()).not.toContain('authorization');
      const body = mock.requests[0]!.body as { reasoning_effort: string; response_format: { type: string; json_schema: { strict: boolean; schema: { additionalProperties: boolean } } }; max_tokens: number };
      expect(body.reasoning_effort).toBe('none');
      expect(body.response_format.type).toBe('json_schema');
      expect(body.response_format.json_schema.strict).toBe(true);
      expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
      const rec = run.record();
      expect(rec.metrics.decisions.accepted).toBeGreaterThan(0);
      expect(rec.defender.source).toBe('mock');
      expect(rec.versions.promptVersion).toBeTruthy();
      expect(rec.decisions[0]!.usage?.promptTokens).toBeGreaterThan(0);
      expect(buildPrompt(syntheticProjection()).estimatedPromptTokens).toBeLessThan(2000);
    } finally { await mock.close(); }
  });
  it('provider-test and listModels against the mock server', async () => {
    const mock = await startMockProvider({ modelId: 'mock-x' });
    try {
      const c = cfg(mock.baseUrl, { model: 'mock-x' });
      expect((await listModels(c)).models[0]!.id).toBe('mock-x');
      const r = await providerTest(c, { source: 'mock' });
      expect(r.ok).toBe(true);
      expect(r.reportedModel).toBe('mock-x');
      expect(r.decisionValid).toBe(true);
    } finally { await mock.close(); }
  });
});

describe('loopback-only policy', () => {
  it('refuses non-loopback hosts', () => {
    for (const u of ['http://example.com/v1', 'https://api.openai.com/v1', 'http://10.0.0.5:8080/v1', 'http://127.0.0.1.evil.com/v1', 'ftp://127.0.0.1/v1', 'http://user:pw@127.0.0.1/v1']) {
      expect(() => assertLoopbackUrl(u), u).toThrow(ConfigError);
    }
    for (const u of ['http://127.0.0.1:8080/v1', 'http://localhost:8080/v1', 'http://[::1]:8080/v1']) expect(() => assertLoopbackUrl(u), u).not.toThrow();
  });
  it('config loader and adapter refuse non-loopback overrides', () => {
    expect(() => loadConfig({ providerUrl: 'http://example.com/v1' })).toThrow(/non-loopback/);
    expect(() => loadConfig({ env: { BLACKWALL_PROVIDER_URL: 'https://api.example.com/v1' } })).toThrow(ConfigError);
    expect(() => new OpenAICompatibleProvider(cfg('http://example.com/v1'))).toThrow(ConfigError);
    expect(loadConfig({ env: { BLACKWALL_PROVIDER_URL: 'http://localhost:9999/v1/' } }).provider.baseUrl).toBe('http://localhost:9999/v1');
    const def = loadConfig({ env: {} }).provider;
    expect(def.model).toBe('qwen4-35b-a3b-ud-iq2_xs');
    expect(def.reasoningEffort).toBe('none');
  });
});
