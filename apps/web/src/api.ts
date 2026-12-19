export type DefenderKind = 'none' | 'playbook' | 'adaptive' | 'model';
export type View = 'defender' | 'observer';

export interface Metrics {
  jobs: { completed: number; blocked: number; dropped: number; lateCompleted: number; scheduled: number; pending: number };
  decisions: { accepted: number; waits: number; rejected: number; missed: number; cancelled: number };
  verification: { passed: number; failed: number; unverified: number };
  adaptation: boolean;
  firstContainmentTick: number | null;
  budgetUsed: number;
}
export interface TimelineEvent {
  seq: number; tick: number; type: string; origin?: string; data: Record<string, unknown>; latencyMs?: number; attempts?: number;
}
export interface Snapshot {
  tick: number;
  assets: { id: string; label: string; kind: string; integrity: number; availability: number; restricted: boolean; quarantined: boolean; suspended: boolean }[];
  work: { completed: number; blocked: number; dropped: number };
  budgetRemaining: number;
}
export interface RunView {
  id: string; seed: number; view: View; status: 'ready' | 'running' | 'complete' | 'stopped'; tick: number; episodeLength: number;
  incidentStarted: boolean; defenderKind: DefenderKind; source: 'rules' | 'live' | 'mock'; origin: string; originLabel: string;
  activity: 'idle' | 'step' | 'run' | 'retry'; decisionInFlight: boolean; decisionElapsedMs: number; lastLatencyMs: number | null; canRetry: boolean;
  metrics: Metrics; events: TimelineEvent[]; snapshots: Snapshot[];
  decisions: { tick: number; status: string; latencyMs: number; reason?: string }[];
  projection?: { objective: string; budget: { remaining: number; total: number }; unresolvedIssues: { key: string; targetId: string; state: string; trend: string }[]; failedApproaches: { action: string; targetId: string; detail: string }[] };
  spectator?: { hidden: unknown };
  error: string | null; savedAs: string | null;
}
export interface CompareRow {
  defender: DefenderKind; runId: string; seed: number; source: string; label: string; origin: string; metrics: Metrics; savedAs: string | null;
}
export interface ProviderTestResult {
  ok: boolean; label: string; baseUrl: string; configuredModel: string; reportedModel?: string; configuredModelListed: boolean;
  decisionValid: boolean; latencyMs: number; modelsLatencyMs: number; attempts: number; diagnostics: string[];
  error?: { code: string; message: string }; usage?: { promptTokens?: number; completionTokens?: number };
}
export interface Status {
  name: string; version: string; scenario: string; provider: { baseUrl?: string; model?: string; source?: string; file?: string; error?: string };
}

const token = document.querySelector<HTMLMetaElement>('meta[name="blackwall-session"]')?.content ?? '';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'x-blackwall-session': token, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const text = await res.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  if (!res.ok) {
    const j = json as { error?: string; message?: string } | undefined;
    throw new ApiError(res.status, j?.message ?? j?.error ?? `HTTP ${res.status}`);
  }
  return json as T;
}

export const api = {
  status: () => call<Status>('GET', '/api/status'),
  providerTest: (mockProvider: boolean) => call<ProviderTestResult>('POST', '/api/provider/test', { mockProvider }),
  createRun: (seed: number, defender: DefenderKind, mockProvider: boolean) => call<{ id: string }>('POST', '/api/runs', { seed, defender, mockProvider }),
  action: (id: string, a: 'begin-incident' | 'step' | 'run-to-end' | 'stop' | 'retry') => call<unknown>('POST', `/api/runs/${id}/${a}`),
  run: (id: string, view: View) => call<RunView>('GET', `/api/runs/${id}?view=${view}`),
  compare: () => call<{ rows: CompareRow[] }>('GET', '/api/compare'),
  recordUrl: (id: string) => `/api/runs/${id}/record`,
  record: (id: string) => call<unknown>('GET', `/api/runs/${id}/record`),
};
