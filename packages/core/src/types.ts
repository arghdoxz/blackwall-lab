export const ENGINE_VERSION = '0.3.0';
export const RULES_VERSION = 'rules/3';
export const RECORD_SCHEMA = 'blackwall.run/2';

export const ACTIONS = ['wait', 'inspect', 'restrict', 'quarantine', 'suspend', 'restore', 'release', 'request_review'] as const;
export type ActionType = (typeof ACTIONS)[number];
export const EFFECTS = ['stop_loss', 'restore_integrity', 'resume_jobs', 'gather_info', 'none'] as const;
export type ExpectedEffect = (typeof EFFECTS)[number];

/** Actions that change world state (everything except wait/inspect/request_review). */
export const INTERVENTIONS: readonly ActionType[] = ['restrict', 'quarantine', 'suspend', 'restore', 'release'];
export const NEEDS_EVIDENCE: readonly ActionType[] = INTERVENTIONS;

export interface Decision {
  action: ActionType;
  targetId: string;
  evidenceIds: string[];
  expectedEffect: ExpectedEffect;
  verifyByTick: number;
  explanation?: string | undefined;
}

export interface Envelope {
  runId: string;
  tick: number;
  revision: number;
}

/** "rules:playbook" | "rules:adaptive" | "rules:none" | "model:<id>" | "harness" | "replay" */
export type Origin = string;

export type AssetKind = 'service' | 'records' | 'backup' | 'workstation' | 'worker' | 'session' | 'device' | 'process' | 'file' | 'dataset';

export interface AssetState {
  id: string;
  kind: AssetKind;
  label: string;
  owner?: string;
  integrity: number;
  availability: number;
  restricted: boolean;
  quarantined: boolean;
  suspended: boolean;
  restoreAt: number | null;
}

export interface Staff {
  id: string;
  name: string;
  role: string;
}

export interface JobDef {
  id: string;
  name: string;
  ownerId: string;
  deps: string[];
  period: number;
  offset: number;
  slack: number;
  weight: number;
}

export interface JobInstance {
  id: string;
  jobId: string;
  due: number;
  status: 'pending' | 'completed' | 'dropped';
  blocked: boolean;
}

export interface Evidence {
  id: string;
  tick: number;
  kind: 'integrity_drop' | 'availability_drop' | 'availability_decline' | 'session_activity' | 'inspect_report' | 'recovered' | 'maintenance_notice';
  assetId?: string;
  sessionId?: string;
  sessions?: string[];
  value?: number;
  /** maintenance_notice: planned window end tick (exclusive). */
  until?: number;
}

export type IssueState = 'new' | 'persisting' | 'prolonged';
export type Counter = 'integrity' | 'availability';
export interface Issue {
  key: string;
  targetId: string;
  counter: Counter;
  sinceTick: number;
  state: IssueState;
  trend: 'falling' | 'steady' | 'recovering';
}

export interface Outcome {
  id: string;
  tick: number;
  result: 'passed' | 'failed';
  action: ActionType;
  targetId: string;
  decidedAtTick: number;
  verifyByTick: number;
  detail: string;
}

export interface Expectation {
  id: string;
  action: ActionType;
  targetId: string;
  decidedAtTick: number;
  verifyByTick: number;
  evidenceIds: string[];
  origin: Origin;
  scope: { id: string; integrity: number; availability: number }[];
}

export interface SimEvent {
  seq: number;
  tick: number;
  type: string;
  origin?: Origin;
  data: Record<string, unknown>;
}

// ---- Defender projection (the ONLY thing a defender/model may see) ----
export interface AssetView {
  id: string;
  kind: AssetKind;
  label: string;
  owner?: string;
  integrity: number;
  availability: number;
  restricted: boolean;
  quarantined: boolean;
  suspended: boolean;
}
export interface ChangeView {
  tick: number;
  assetId: string;
  what: string;
  from: number | boolean;
  to: number | boolean;
}
export interface IssueView extends Issue {
  evidenceIds: string[];
}
export interface FailedApproach {
  action: ActionType;
  targetId: string;
  decidedAtTick: number;
  failedAtTick: number;
  detail: string;
}
export interface PendingView {
  action: ActionType;
  targetId: string;
  verifyByTick: number;
}
export interface DefenderProjection {
  runId: string;
  tick: number;
  revision: number;
  episodeLength: number;
  objective: string;
  budget: { remaining: number; total: number };
  verifyWindow: { min: number; max: number };
  /** Per-action earliest legal verifyByTick (restore completes after a delay, so it cannot be verified sooner). */
  minVerifyByTick: Record<ActionType, number>;
  inventory: AssetView[];
  legalTargets: Record<ActionType, string[]>;
  availableActions: ActionType[];
  evidence: Evidence[];
  recentChanges: ChangeView[];
  recentOutcomes: Outcome[];
  unresolvedIssues: IssueView[];
  failedApproaches: FailedApproach[];
  pendingVerifications: PendingView[];
  work: { completed: number; blocked: number; dropped: number };
  /** Requests served per asset this tick (observable load). */
  traffic: Record<string, number>;
  organizationGraph?: { assetId: string; upstream: string[] }[];
  episodeHistory?: { tick: number; result: 'passed' | 'failed'; action: ActionType; targetId: string }[];
  operatorHint?: import('./operations').OperatorHint;
}

// ---- Decider contract (shared by rule policies, model providers, replay) ----
export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}
export interface DecisionResult {
  ok: boolean;
  decision?: Decision;
  error?: { code: string; message: string };
  latencyMs: number;
  usage?: TokenUsage;
  estimatedPromptTokens?: number;
  sanitizedRequest?: unknown;
  sanitizedResponse?: unknown;
  attempts: number;
  reportedModel?: string;
  origin?: Origin;
  roles?: import('./harness').RoleAudit[];
}
export interface Decider {
  origin: Origin;
  promptVersion?: string;
  /** 'live' | 'mock' | 'rules' | 'replay' */
  source: string;
  decide(projection: DefenderProjection, signal: AbortSignal, debug?: unknown, options?: { inferenceUnavailable: true }): Promise<DecisionResult> | DecisionResult;
}

export interface Metrics {
  jobs: { completed: number; blocked: number; dropped: number; lateCompleted: number; scheduled: number; pending: number };
  decisions: { accepted: number; waits: number; rejected: number; missed: number; cancelled: number };
  verification: { passed: number; failed: number; unverified: number };
  adaptation: boolean;
  falsePositiveActions: number;
  disruptionJobTicks: number;
  compromisedAssetTicks: number;
  firstContainmentTick: number | null;
  budgetUsed: number;
}
