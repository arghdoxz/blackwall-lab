import type { ActionType, ClockSettings, DefenderKind, Envelope, Evidence, ExpectedEffect, HarnessConfig, Lesson, LessonSnapshot, OperatorHint, OperatorOperation, OppositionDecisionRecord, RoleAudit, TokenUsage } from '@blackwall/core';
import type { RouteSettings } from '@blackwall/providers';

export type { ClockSettings, DefenderKind, HarnessConfig, Lesson, LessonSnapshot, RoleAudit, RouteSettings };
export type View = 'defender' | 'observer';
export type Difficulty = 'easy' | 'normal' | 'hard' | 'progressive';
export type Opponent = 'scripted' | 'random' | 'adaptive' | 'model';
export interface ScenarioOptions {
  scenarios: { id: string }[];
  difficulties: Difficulty[];
  opponents: Opponent[];
}
export interface OppositionSelection {
  scenario: string;
  difficulty?: Difficulty;
  opponent?: Opponent;
  coordinated?: boolean;
  player?: boolean;
  withComputer?: boolean;
}
export interface OppositionSummary {
  label: string;
  difficulty: Difficulty;
  mode: 'independent' | 'coordinated';
  actors: { id: string; policy: Opponent | 'fixed-trace' | 'player'; budget: number; spent: number; plays: number; harmDealt: number; neutralized: number }[];
  team?: { budget: number; spent: number };
  plays: { tick: number; actorId: string; cardId: string; zoneId: string; targetId: string; cost: number; reward: number | null; neutralized: boolean }[];
  refused: number;
  harmDealt: number;
}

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
  assets: { id: string; deptId?: string; label: string; kind: string; integrity: number; availability: number; restricted: boolean; quarantined: boolean; suspended: boolean }[];
  graph?: GraphNode[];
  staffOnShift?: string[];
  work: { completed: number; blocked: number; dropped: number };
  budgetRemaining: number;
  traffic?: Record<string, number>;
  adaptationVerified?: boolean;
  stateHash?: string;
  opposition?: OppositionSummary;
}
export interface OrgStaff { id: string; name: string; role: string; deptId: string; shift: { start: number; end: number }; onShift: boolean }
export interface OrgJob { id: string; name: string; ownerId: string; deps: string[]; period: number; offset: number; due: boolean; completed: boolean; blocked: boolean }
export interface OrgSummary {
  name: string; kind: string; template: string; orgHash: string;
  departments: { id: string; name: string }[]; staff: OrgStaff[]; jobs: OrgJob[];
  counts: { departments: number; staff: number; assets: number; jobs: number; edges: number };
}
export interface GraphNode { id: string; upstream: string[]; downstream: string[]; status: 'ok' | 'flag' | 'degraded'; cause: string | null }
export interface Lineage { parentRunId?: string; branchTick?: number; [k: string]: unknown }
export type OrgChoice = { preset: 'first-contact' } | { preset: 'generated'; seed: number; size: number; template: string };
export interface OrgPreview {
  name: string; kind: string; template: string; orgHash: string;
  range: { sizeMin: number; sizeMax: number; templates: string[] };
  departments: number; staff: number; assets: number; assetsByKind: Record<string, number>; jobs: number; edges: number; sessions: number; maintenanceWindows: number;
}
export interface SaveSummary { id: string; label?: string; provenance?: 'local' | 'imported'; source?: string; defender?: string; parentId?: string; tick?: number; [k: string]: unknown }
export interface FixtureStatus { supported: boolean; reason?: string; last: { status: 'passed' | 'failed' | 'blocked'; reason?: string; durationMs: number; nodeVersion: string } | null }
export interface FixtureReport {
  status: 'passed' | 'failed' | 'blocked'; reason?: string; nodeVersion: string; durationMs: number;
  probe: { name: string; denied: boolean; detail: string }[]; routines: { name: string; ok: boolean; detail: string }[];
}
export interface SandboxPlay { cardId: string; zoneId: string; targetId?: string }
export interface SandboxDeck {
  envelope: Envelope;
  cards: { id: string; label: string; family: string; duration: number; damaging: boolean; needsCarrier: boolean }[];
  zones: { id: string }[];
  eligible: Record<string, Record<string, string[]>>;
  queued: { index: number; play: SandboxPlay }[];
  available: boolean;
}

export interface RunView {
  sandbox?: true;
  playerPlays?: { tick: number; cardId: string; zoneId: string; targetId: string | null; outcome: string }[];

  id: string; seed: number; view: View; status: 'ready' | 'running' | 'complete' | 'stopped'; tick: number; episodeLength: number;
  incidentStarted: boolean; defenderKind: DefenderKind; source: 'rules' | 'live' | 'mock' | 'imported'; provenance: 'local' | 'imported'; origin: string; originLabel: string;
  activity: 'idle' | 'step' | 'run' | 'retry' | 'play'; decisionInFlight: boolean; decisionElapsedMs: number; lastLatencyMs: number | null; canRetry: boolean;
  defenderDecisionInFlight?: boolean;
  clock: ClockSettings; pausePending: boolean; inferenceUnavailable: boolean; assisted: boolean;
  operator?: {
    envelope: Envelope; actions: ActionType[]; targets: Record<ActionType, string[]>; evidence: Evidence[];
    effects: Record<ActionType, ExpectedEffect>; needsEvidence: ActionType[];
    minVerifyByTick: Record<ActionType, number>; assets: { id: string; label: string }[]; canHint: boolean; pendingHint?: OperatorHint;
  };
  metrics: Metrics; events: TimelineEvent[];
  /** Only the latest snapshot; older ones come from api.snapshot(). */
  snapshots: Snapshot[]; snapshotTicks: number[];
  decisions: { tick: number; status: string; latencyMs: number; reason?: string; usage?: TokenUsage }[];
  harness?: HarnessConfig;
  projection?: { objective: string; budget: { remaining: number; total: number }; unresolvedIssues: { key: string; targetId: string; state: string; trend: string }[]; failedApproaches: { action: string; targetId: string; detail: string }[] };
  spectator?: { hidden: unknown };
  opposition?: OppositionSummary | null;
  binding?: unknown;
  org: OrgSummary; graph: GraphNode[]; traffic: Record<string, number>;
  lineage: Lineage | null; parentId: string | null; loadedFrom: string | null;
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
export interface ListedRoute { id: string; kind: RouteSettings['kind']; model: string; remote: boolean }
export interface RoutePreview { previewId: string; destination: string; remote: boolean; sample: unknown }
export interface RoleReport {
  decisions: { tick: number; status: string; origin: string; roles?: RoleAudit[]; reason?: string; candidate?: unknown; sanitizedRequest?: unknown; sanitizedResponse?: unknown }[];
  transitions: { effects: TimelineEvent[] }[];
  opposition?: OppositionDecisionRecord[];
  effects?: OppositionSummary['plays'];
  refusals?: TimelineEvent[];
}
export interface Lessons { active: string | null; snapshots: LessonSnapshot[] }

const token = document.querySelector<HTMLMetaElement>('meta[name="blackwall-session"]')?.content ?? '';

export type SetupMode = 'demo' | 'local' | 'cloud';
export interface SetupState {
  completed: boolean; mode: SetupMode | null; desktop: boolean;
  config: { state: 'ok' | 'default' | 'malformed'; source: 'local' | 'example' | 'builtin'; file: string; reason?: string; baseUrl: string; model: string };
}
export interface DesktopBridge { getInfo(): Promise<{ version: string; isDesktop: true; dataFolder: string }>; openDataFolder(): Promise<void>; quit(): Promise<void> }
declare global { interface Window { blackwallDesktop?: DesktopBridge } }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const sendBody = method === 'POST' || body !== undefined;
  const res = await fetch(path, {
    method,
    headers: { 'x-blackwall-session': token, ...(sendBody ? { 'content-type': 'application/json' } : {}) },
    ...(sendBody ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const text = await res.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  if (!res.ok) {
    const j = json as { error?: string; message?: string; reason?: string } | undefined;
    throw new ApiError(res.status, j?.message ?? (j?.reason ? `${j.error}: ${j.reason}` : undefined) ?? j?.error ?? `HTTP ${res.status}`);
  }
  return json as T;
}

export const api = {
  status: () => call<Status>('GET', '/api/status'),
  providerTest: (mockProvider: boolean) => call<ProviderTestResult>('POST', '/api/provider/test', { mockProvider }),
  setupState: () => call<SetupState>('GET', '/api/setup'),
  setupProvider: (baseUrl: string, model: string) => call<SetupState>('POST', '/api/setup/provider', { baseUrl, model }),
  setupRepair: () => call<{ backup: string; setup: SetupState }>('POST', '/api/setup/repair', {}),
  setupComplete: (mode: SetupMode) => call<SetupState>('POST', '/api/setup/complete', { mode }),
  scenarios: () => call<ScenarioOptions>('GET', '/api/scenarios'),
  createRun: (seed: number, defender: DefenderKind, mockProvider: boolean, org?: OrgChoice, opposition?: OppositionSelection, harness?: HarnessConfig, clock?: ClockSettings) => call<{ id: string; sandbox?: true }>('POST', '/api/runs', { seed, defender, mockProvider, ...(org ? { org } : {}), ...(opposition ? { opposition } : {}), ...(harness ? { harness } : {}), ...(clock ? { clock } : {}) }),
  routes: () => call<{ routes: ListedRoute[] }>('GET', '/api/providers'),
  previewRoute: (settings: unknown) => call<RoutePreview>('POST', '/api/providers/preview', settings),
  activateRoute: (previewId: string, consent: boolean, credential: string) => call<{ id: string }>('POST', '/api/providers/activate', { previewId, consent, ...(credential ? { credential } : {}) }),
  removeRoute: (id: string) => call<{ ok: boolean }>('DELETE', `/api/providers/${encodeURIComponent(id)}`),
  testRoute: (id: string) => call<{ ok: boolean; roles?: RoleAudit[] }>('POST', `/api/providers/${encodeURIComponent(id)}/test`, {}),
  roles: (id: string, tick: number, view: View) => call<RoleReport>('GET', `/api/runs/${id}/roles?tick=${tick}&view=${view}`),
  lessons: () => call<Lessons>('GET', '/api/lessons'),
  propose: (id: string) => call<{ proposals: Lesson[] }>('GET', `/api/runs/${id}/lessons`),
  validateLesson: (lesson: Lesson) => call<LessonSnapshot>('POST', '/api/lessons/validate', { lesson }),
  promoteLesson: (id: string) => call<Lessons>('POST', '/api/lessons/promote', { id }),
  orgPreview: (c: OrgChoice) => call<OrgPreview>('GET', `/api/orgs/preview?preset=${c.preset}${c.preset === 'generated' ? `&seed=${c.seed}&size=${c.size}&template=${encodeURIComponent(c.template)}` : ''}`),
  save: (id: string, label?: string) => call<{ id: string }>('POST', `/api/runs/${id}/save`, label ? { label } : {}),
  saves: () => call<{ saves: SaveSummary[] }>('GET', '/api/saves'),
  load: (saveId: string) => call<{ id: string; sandbox?: true }>('POST', `/api/saves/${saveId}/load`),
  branch: (id: string, atTick: number, defender: DefenderKind, mockProvider: boolean) => call<{ id: string; parentId: string; sandbox?: true }>('POST', `/api/runs/${id}/branch`, { atTick, defender, mockProvider }),
  exportBlob: async (id: string): Promise<Blob> => {
    const res = await fetch(`/api/runs/${id}/export`, { headers: { 'x-blackwall-session': token } });
    if (!res.ok) throw new ApiError(res.status, `Export failed (HTTP ${res.status})`);
    return res.blob();
  },
  importRecord: (record: unknown) => call<{ id: string; tick: number; status: string; orgHash: string }>('POST', '/api/import', record),
  fixtureStatus: () => call<FixtureStatus>('GET', '/api/fixture/status'),
  fixtureRun: () => call<FixtureReport>('POST', '/api/fixture/run'),
  action: (id: string, a: 'begin-incident' | 'step' | 'run-to-end' | 'stop' | 'retry' | 'play' | 'pause') => call<unknown>('POST', `/api/runs/${id}/${a}`),
  speed: (id: string, speed: ClockSettings['speed']) => call<unknown>('POST', `/api/runs/${id}/speed`, { speed }),
  outage: (id: string, unavailable: boolean) => call<unknown>('POST', `/api/runs/${id}/outage`, { unavailable }),
  operator: (id: string, envelope: Envelope, operation: OperatorOperation) => call<unknown>('POST', `/api/runs/${id}/operator`, { envelope, operation }),
  snapshot: (id: string, tick: number, view: View) => call<Snapshot>('GET', `/api/runs/${id}/snapshot?tick=${tick}&view=${view}`),
  deck: (id: string) => call<SandboxDeck>('GET', `/api/runs/${id}/deck`),
  queuePlay: (id: string, envelope: Envelope, play: SandboxPlay) => call<unknown>('POST', `/api/runs/${id}/plays`, { envelope, play }),
  cancelPlay: (id: string, envelope: Envelope, index: number) => call<unknown>('DELETE', `/api/runs/${id}/plays/${index}`, { envelope }),
  run: (id: string, view: View) => call<RunView>('GET', `/api/runs/${id}?view=${view}`),
  compare: () => call<{ rows: CompareRow[] }>('GET', '/api/compare'),
  recordUrl: (id: string) => `/api/runs/${id}/record`,
  record: (id: string) => call<unknown>('GET', `/api/runs/${id}/record`),
};

// ---- Research bench (phase 07). Shapes mirror apps/server/src/bench; only the fields the page reads are typed. ----
export interface BenchPreset { preset: string; description: string; arms: string[]; dev: number[]; heldout: number[]; jobs: number; needsScenario: boolean; modelArms: boolean }
export interface BenchPresets { presets: BenchPreset[]; arms: string[]; defaults: { budgets: BenchBudgets }; scenarios: string[] }
export interface BenchBudgets { maxWallMs: number; maxRequests: number; maxTokens: number; maxSpendMicros: number }
export interface BenchCounters { wallMs: number; requests: number; tokens: number; spendMicros: number }
export interface BenchExperiment {
  id: string; name: string; preset: string; status: string; createdAt: string; updatedAt: string;
  counts: Record<string, number>; total: number; done: number; counters: BenchCounters; budgets: BenchBudgets; stopRequested: boolean;
  active: 'here' | 'elsewhere' | null; mock: boolean; pairing: string; arms: string[]; seeds: { dev: number; heldout: number }; lastError: string | null;
  progress: { trial: number | null; startedAt: string; current: { split: string; seed: number; arm: string } | null; finished: number; total: number } | null;
}
export interface BenchSummary { n: number; mean: number; sd: number | null; median: number; min: number; max: number }
export interface BenchArmStats {
  arm: string; role: 'ranked' | 'diagnostic'; n: number; nInvalid: number; sources: Record<string, number>; score: BenchSummary | null; scoreNA: number;
  scores: { seed: number; score: number }[]; metrics: Record<string, BenchSummary | null>;
}
export interface BenchPaired { arm: string; role: 'ranked' | 'diagnostic'; reference: string; n: number; seeds: number[]; diffs: number[]; mean: number | null; ci: [number, number] | null; wins: number; ties: number; losses: number }
export interface BenchPairing {
  pairing: 'fixed-trace' | 'interactive'; label: string; seeds: number[]; reference: string | null; ranking: string[];
  arms: BenchArmStats[]; diagnostics: BenchArmStats[]; paired: BenchPaired[];
  refusedPairs: { count: number; rows: { arm: string; reference: string; seed: number; reason: string }[] };
  degeneracy: { applicable: boolean; bestArm: string | null; pass: boolean | null; checks: { arm: string; pass: boolean | null; statement: string }[]; statement: string };
}
export interface BenchHistorySplit {
  split: string; experiments: { id: string; name: string; label: string; createdAt: string }[];
  arms: { arm: string; points: ({ n: number; mean: number; lo: number | null; hi: number | null } | null)[] }[];
}
export interface BenchReportView {
  version: string; disclaimer: string; labels: string[];
  manifest: { experimentId: string; name: string; preset: string; createdAt: string; spec: { arms: string[]; pairing: string; scenario?: string; provider: { mock: boolean; mockOutage: boolean } };
    scoreDefinition: { version: string; healthyThreshold: number; recoveryDeadline: number; censoring: string; renormalization: string; weights: { id: string; label: string; weight: number; definition: string; na: string }[] } };
  status: { status: string; counts: Record<string, number>; total: number; counters: BenchCounters; budgets: BenchBudgets; usedFraction: { wallMs: number; requests: number; tokens: number; spendMicros: number } };
  splits: { split: 'dev' | 'heldout'; seedCount: number; seeds: number[]; pairings: BenchPairing[] }[];
  invalidRuns: { split: string; seed: number; arm: string; source: string; reasons: string[]; score: number | null }[];
  failedJobs: { split: string; seed: number; arm: string; attempt: number; error: string }[];
  failedPredictions: { total: number; shown: number; cap: number; rows: { split: string; seed: number; arm: string; valid: boolean; tick: number; action: string; target: string; detail: string }[] };
  history: { preset: string; note: string; splits: BenchHistorySplit[] };
}
export interface BenchCreate {
  preset: string; name?: string; scenario?: string; arms?: string[]; dev?: { from: number; to: number } | null; heldout?: { from: number; to: number } | null;
  budgets?: Partial<BenchBudgets>; mockProvider?: boolean; mockOutage?: boolean;
}
export interface ScoreTermView { id: string; weight: number; applicable: boolean; value: number | null; effectiveWeight: number; numerator: number | null; denominator: number | null; note: string }
export interface ScoreView {
  version: string; score: number | null; terms: ScoreTermView[]; censoredFailures: number;
  raw: { harm: number; baselineHarm: number; inferenceCoverage: number | null; latencyP50Ms: number | null; latencyP95Ms: number | null };
  failedPredictions: { tick: number; action: string; targetId: string; detail: string }[];
}
export const benchApi = {
  presets: () => call<BenchPresets>('GET', '/api/bench/presets'),
  list: () => call<{ experiments: BenchExperiment[] }>('GET', '/api/bench/experiments'),
  create: (body: BenchCreate) => call<BenchExperiment>('POST', '/api/bench/experiments', body),
  get: (id: string) => call<{ experiment: BenchExperiment; report: BenchReportView }>('GET', `/api/bench/experiments/${encodeURIComponent(id)}`),
  start: (id: string, body: { trial?: number; budgets?: Partial<BenchBudgets> } = {}) => call<BenchExperiment>('POST', `/api/bench/experiments/${encodeURIComponent(id)}/start`, body),
  stop: (id: string) => call<{ mode: string; experiment: BenchExperiment }>('POST', `/api/bench/experiments/${encodeURIComponent(id)}/stop`, {}),
  download: async (id: string, format: 'json' | 'csv' | 'html'): Promise<Blob> => {
    const res = await fetch(`/api/bench/experiments/${encodeURIComponent(id)}/report.${format}`, { headers: { 'x-blackwall-session': token } });
    if (!res.ok) throw new ApiError(res.status, `Download failed (HTTP ${res.status})`);
    return res.blob();
  },
  score: (runId: string) => call<ScoreView>('GET', `/api/runs/${encodeURIComponent(runId)}/score?view=observer`),
};
