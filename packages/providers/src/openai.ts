import { checkDecision, type Decider, type DecisionResult, type DefenderProjection, type TokenUsage } from '@blackwall/core';
import { assertLoopbackUrl, type ProviderConfig } from './config';
import { PROMPT_VERSION, buildPrompt, extractJson } from './prompt';

export type DefenderProvider = Decider;

export interface ProviderOptions {
  /** Evidence label carried into run records: 'live' for a real endpoint, 'mock' for the in-process fake. */
  source?: 'live' | 'mock';
  fetchImpl?: typeof fetch;
}

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

export class OpenAICompatibleProvider implements DefenderProvider {
  readonly origin: string;
  readonly source: string;
  readonly promptVersion = PROMPT_VERSION;
  private f: typeof fetch;

  constructor(readonly config: ProviderConfig, opts: ProviderOptions = {}) {
    assertLoopbackUrl(config.baseUrl);
    this.origin = `model:${config.model}`;
    this.source = opts.source ?? 'live';
    this.f = opts.fetchImpl ?? fetch;
  }

  async decide(p: DefenderProjection, signal: AbortSignal): Promise<DecisionResult> {
    const { system, user, schema, estimatedPromptTokens } = buildPrompt(p);
    const t0 = performance.now();
    const messages: Msg[] = [{ role: 'system', content: system }, { role: 'user', content: user }];
    const usage: TokenUsage = {};
    let lastBody: unknown;
    let lastResponse: unknown;
    let reportedModel: string | undefined;
    let error = { code: 'no_attempt', message: 'no attempt made' };
    const max = this.config.maxRetries + 1;
    const done = (r: Partial<DecisionResult> & { ok: boolean }, attempts: number): DecisionResult => ({
      latencyMs: Math.round(performance.now() - t0), attempts, estimatedPromptTokens,
      ...(Object.keys(usage).length ? { usage } : {}), sanitizedRequest: lastBody, sanitizedResponse: lastResponse,
      ...(reportedModel ? { reportedModel } : {}), ...r,
    });

    for (let attempt = 1; attempt <= max; attempt++) {
      const body = {
        model: this.config.model, messages, stream: false,
        max_tokens: this.config.maxTokens, temperature: this.config.temperature,
        ...(this.config.reasoningEffort ? { reasoning_effort: this.config.reasoningEffort } : {}),
        response_format: { type: 'json_schema', json_schema: { name: 'defender_decision', strict: true, schema } },
      };
      lastBody = body;
      let res: Response;
      try {
        res = await this.f(`${this.config.baseUrl}/chat/completions`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)]),
        });
      } catch (e) {
        const code = signal.aborted ? 'aborted' : (e as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable';
        const cause = (e as { cause?: { code?: string } }).cause?.code;
        return done({ ok: false, error: { code, message: `${(e as Error).message}${cause ? ` (${cause})` : ''}` } }, attempt);
      }
      let text: string;
      try {
        text = await res.text();
      } catch (e) {
        return done({ ok: false, error: { code: signal.aborted ? 'aborted' : 'read_failed', message: (e as Error).message } }, attempt);
      }
      if (!res.ok) {
        lastResponse = { status: res.status };
        return done({ ok: false, error: { code: `http_${res.status}`, message: 'provider returned an HTTP error' } }, attempt);
      }
      let content = '';
      try {
        const j = JSON.parse(text) as { model?: string; choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: Record<string, number> };
        content = j.choices?.[0]?.message?.content ?? '';
        reportedModel = j.model ?? reportedModel;
        if (j.usage) {
          usage.promptTokens = (usage.promptTokens ?? 0) + (j.usage.prompt_tokens ?? 0);
          usage.completionTokens = (usage.completionTokens ?? 0) + (j.usage.completion_tokens ?? 0);
          usage.totalTokens = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
        }
        lastResponse = { model: j.model, finish_reason: j.choices?.[0]?.finish_reason, usage: j.usage };
      } catch {
        lastResponse = { invalid: true };
      }
      const ex = extractJson(content);
      let reason: string;
      if (!ex.ok) reason = ex.reason;
      else {
        const chk = checkDecision(p, ex.value);
        if (chk.ok) {
          if (chk.decision.explanation?.includes('<think>')) delete chk.decision.explanation;
          return done({ ok: true, decision: chk.decision }, attempt);
        }
        reason = chk.reason;
      }
      error = { code: 'invalid_decision', message: reason };
      messages.push({ role: 'user', content: 'The previous reply was invalid. Reply with one valid JSON object only.' });
    }
    return done({ ok: false, error }, max);
  }
}
