// Research bench shared types (bench/1). Fictional numerical game only: nothing here touches a real system.
import type { Metrics, ScoreReport } from '@blackwall/core';

export const BASELINE_ARM = 'baseline';
export const DIAG_ARM = 'diag-shutdown';
export const SPLITS = ['dev', 'heldout'] as const;
export type Split = (typeof SPLITS)[number];
export const EXPERIMENT_STATUSES = ['created', 'running', 'paused', 'stopped', 'budget_exhausted', 'complete', 'failed'] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const JOB_STATUSES = ['pending', 'running', 'done', 'failed', 'invalid'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface Budgets { maxWallMs: number; maxRequests: number; maxTokens: number; maxSpendMicros: number }
export interface Counters { wallMs: number; requests: number; tokens: number; spendMicros: number }

export interface PinnedVersions {
  registry: import('@blackwall/core').VersionRegistry;
  /** Model id and parameters of the configured provider (no secrets, no URLs). Null for rules-only or mock experiments. */
  provider: { kind: string; model: string; temperature: number; maxTokens: number } | null;
  gitCommit: string;
}

export interface ExperimentRow {
  id: string;
  name: string;
  preset: string;
  spec: import('./spec').BenchSpec;
  versions: PinnedVersions;
  status: ExperimentStatus;
  createdAt: string;
  updatedAt: string;
  counters: Counters;
  budgets: Budgets;
  stopRequested: boolean;
  leaseOwner: string | null;
  leaseHeartbeat: string | null;
}

export interface JobRow {
  experimentId: string;
  split: Split;
  seed: number;
  arm: string;
  ord: number;
  status: JobStatus;
  attempt: number;
  lease: string | null;
  leaseHeartbeat: string | null;
  result: BenchJobResult | BenchJobFailure | null;
  recordPath: string | null;
  recordHash: string | null;
  wallMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface BenchJobFailure { error: string }

/** The stored per-job result (jobs.result_json). The stage-4 report generator consumes this. */
export interface BenchJobResult {
  version: 'bench-job/1';
  experimentId: string;
  split: Split;
  seed: number;
  arm: string;
  /** 'ranked' arms are compared; 'diagnostic' (baseline, diag-shutdown) are shown but never ranked. */
  role: 'ranked' | 'diagnostic';
  pairing: 'fixed-trace' | 'interactive';
  valid: boolean;
  reason: string | null;
  reasons: string[];
  source: 'rules' | 'mock' | 'live';
  origin: string;
  score: ScoreReport;
  metrics: Metrics;
  finalStateHash: string;
  usage: { requests: number; promptTokens: number; completionTokens: number; totalTokens: number; spendMicros: number };
  wallMs: number;
  /** Relative to the experiments directory. */
  recordPath: string;
  recordHash: string;
  orgHash: string;
  opposition: { scenario: string; difficulty: string; mode: string; trace: boolean; tracePlays: number } | null;
  runStatus: string;
  outageSimulated: boolean;
  perRunCaps: { maxRequests: number; maxTokens: number } | null;
}

export class BenchError extends Error {}
