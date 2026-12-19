import { checkDecision, type DefenderProjection, type Decision, type TokenUsage } from '@blackwall/core';
import type { ProviderConfig } from './config';
import { assertLoopbackUrl } from './config';
import { OpenAICompatibleProvider } from './openai';

export interface ModelInfo {
  id: string;
  status?: string;
}
export interface ListModelsResult {
  ok: boolean;
  models: ModelInfo[];
  latencyMs: number;
  error?: { code: string; message: string };
}

export async function listModels(config: ProviderConfig, signal?: AbortSignal): Promise<ListModelsResult> {
  assertLoopbackUrl(config.baseUrl);
  const t0 = performance.now();
  const lat = () => Math.round(performance.now() - t0);
  try {
    const sigs = [AbortSignal.timeout(Math.min(config.timeoutMs, 15000)), ...(signal ? [signal] : [])];
    const res = await fetch(`${config.baseUrl}/models`, { redirect: 'error', signal: AbortSignal.any(sigs) });
    const text = await res.text();
    if (!res.ok) return { ok: false, models: [], latencyMs: lat(), error: { code: `http_${res.status}`, message: text.slice(0, 200) } };
    const j = JSON.parse(text) as { data?: { id?: unknown; status?: unknown; state?: unknown }[] };
    const models = (j.data ?? [])
      .filter((m) => typeof m.id === 'string')
      .map((m) => {
        const st = typeof m.status === 'string' ? m.status : typeof m.state === 'string' ? m.state : undefined;
        return { id: m.id as string, ...(st ? { status: st } : {}) };
      });
    return { ok: true, models, latencyMs: lat() };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const code = err.name === 'TimeoutError' ? 'timeout' : 'unreachable';
    return { ok: false, models: [], latencyMs: lat(), error: { code, message: `${err.message}${err.cause?.code ? ` (${err.cause.code})` : ''}` } };
  }
}

/** Tiny fixed synthetic projection used only by provider-test. */
export function syntheticProjection(): DefenderProjection {
  const base = { restricted: false, quarantined: false, suspended: false };
  const targets = {
    wait: ['none'], inspect: ['file-svc', 'sess-07'], restrict: ['file-svc'], quarantine: ['file-svc'],
    suspend: ['sess-07'], restore: ['file-svc'], release: [], request_review: ['org'],
  };
  return {
    runId: 'run-test', tick: 10, revision: 20, episodeLength: 40, objective: 'synthetic provider test',
    budget: { remaining: 6, total: 6 }, verifyWindow: { min: 11, max: 20 },
    minVerifyByTick: { wait: 11, inspect: 11, restrict: 11, quarantine: 11, suspend: 11, restore: 12, release: 11, request_review: 11 },
    inventory: [
      { id: 'file-svc', kind: 'service', label: 'File service', integrity: 55, availability: 98, ...base },
      { id: 'sess-07', kind: 'session', label: 'Session 07', owner: 'Test User', integrity: 100, availability: 100, ...base },
    ],
    legalTargets: targets as DefenderProjection['legalTargets'],
    availableActions: ['wait', 'inspect', 'restrict', 'quarantine', 'suspend', 'restore', 'request_review'],
    evidence: [
      { id: 'ev-0001', tick: 8, kind: 'integrity_drop', assetId: 'file-svc', value: 70 },
      { id: 'ev-0002', tick: 8, kind: 'session_activity', sessionId: 'sess-07', assetId: 'file-svc' },
    ],
    recentChanges: [{ tick: 9, assetId: 'file-svc', what: 'integrity', from: 70, to: 55 }],
    recentOutcomes: [], failedApproaches: [], pendingVerifications: [],
    unresolvedIssues: [{ key: 'integrity:file-svc', targetId: 'file-svc', counter: 'integrity', sinceTick: 8, state: 'persisting', trend: 'falling', evidenceIds: ['ev-0001', 'ev-0002'] }],
    work: { completed: 10, blocked: 2, dropped: 0 },
    traffic: {},
  };
}

export interface ProviderTestResult {
  ok: boolean;
  baseUrl: string;
  configuredModel: string;
  models: ModelInfo[];
  configuredModelListed: boolean;
  reportedModel?: string;
  decision?: Decision;
  decisionValid: boolean;
  latencyMs: number;
  modelsLatencyMs: number;
  usage?: TokenUsage;
  attempts: number;
  error?: { code: string; message: string };
  diagnostics: string[];
}

export function diagnose(code: string, config: ProviderConfig): string[] {
  const d: string[] = [];
  if (code === 'unreachable' || code === 'timeout') {
    d.push(`Could not reach ${config.baseUrl}. Is Basalt running? Start it with its own launcher (outside this lab), wait until the model is loaded, then retry.`);
    d.push('Check the port/URL: copy config/local.example.json to config/local.json and edit provider.baseUrl, or pass --provider-url http://127.0.0.1:<port>/v1.');
    d.push('Only loopback hosts (127.0.0.1, localhost, ::1) are accepted in this phase.');
    if (code === 'timeout') d.push(`The request timed out after ${config.timeoutMs} ms; the first request can be slow while experts stream from disk. Raise provider.timeoutMs.`);
  } else if (code.startsWith('http_4')) {
    d.push('The server rejected the request. Check provider.model matches an id from /v1/models and that response_format json_schema is supported.');
  } else if (code.startsWith('http_5')) {
    d.push('The server errored. Check the Basalt console; the model may still be loading or out of memory.');
  } else if (code === 'invalid_decision') {
    d.push('The model replied, but not with a valid decision. Try again, lower temperature, or confirm reasoning_effort "none" is honoured.');
  }
  return d;
}

export async function providerTest(config: ProviderConfig, opts: { source?: 'live' | 'mock'; signal?: AbortSignal } = {}): Promise<ProviderTestResult> {
  const lm = await listModels(config, opts.signal);
  const out: ProviderTestResult = {
    ok: false, baseUrl: config.baseUrl, configuredModel: config.model, models: lm.models,
    configuredModelListed: lm.models.some((m) => m.id === config.model), decisionValid: false, latencyMs: 0, modelsLatencyMs: lm.latencyMs, attempts: 0, diagnostics: [],
  };
  if (!lm.ok) {
    out.error = lm.error!;
    out.diagnostics = diagnose(lm.error!.code, config);
    return out;
  }
  if (!out.configuredModelListed) out.diagnostics.push(`Configured model "${config.model}" is not in /v1/models (${lm.models.map((m) => m.id).join(', ') || 'none'}). Update provider.model.`);
  const proj = syntheticProjection();
  const provider = new OpenAICompatibleProvider(config, { source: opts.source ?? 'live' });
  const r = await provider.decide(proj, opts.signal ?? new AbortController().signal);
  out.latencyMs = r.latencyMs;
  out.attempts = r.attempts;
  if (r.usage) out.usage = r.usage;
  if (r.reportedModel) out.reportedModel = r.reportedModel;
  if (r.ok && r.decision) {
    out.decision = r.decision;
    out.decisionValid = checkDecision(proj, r.decision).ok;
    out.ok = out.decisionValid;
  } else {
    out.error = r.error ?? { code: 'unknown', message: 'no decision' };
    out.diagnostics.push(...diagnose(out.error.code, config));
  }
  return out;
}
