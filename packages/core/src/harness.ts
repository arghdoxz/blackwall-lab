import { z } from 'zod';
import { checkDecision } from './decision';
import type { ModelPlay, OpponentObservation } from './opposition/types';
import type { ActionType, Decision, DefenderProjection, Envelope, ExpectedEffect, SimEvent } from './types';

export const HARNESS_VERSION = 'harness/1';
export const VISIBILITIES = ['current', 'sensors', 'investigation', 'debug'] as const;
export const MEMORY_MODES = ['cold', 'frozen', 'learning', 'ablation'] as const;
export const DEFENDERS = ['none', 'playbook', 'adaptive', 'model', 'specialists', 'multi-provider', 'hybrid'] as const;
export type DefenderKind = typeof DEFENDERS[number];
export type Visibility = typeof VISIBILITIES[number];
export type MemoryMode = typeof MEMORY_MODES[number];
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const harnessSchema = z.strictObject({
  visibility: z.enum(VISIBILITIES).default('sensors'),
  memory: z.enum(MEMORY_MODES).default('cold'),
  snapshot: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  routes: z.strictObject({ defender: providerId.optional(), analyst: providerId.optional(), coordinator: providerId.optional(), opposition: providerId.optional() }).default({}),
  maxRequests: z.number().int().min(1).max(5000).default(160),
  maxTokens: z.number().int().min(256).max(10_000_000).default(500_000),
  maxSpendMicros: z.number().int().min(0).max(1_000_000_000).default(0),
}).superRefine((config, ctx) => {
  if ((config.memory === 'frozen') !== Boolean(config.snapshot)) ctx.addIssue({ code: 'custom', path: ['snapshot'], message: 'Frozen memory requires a snapshot and other modes use no snapshot' });
  if (config.visibility === 'current' && config.memory !== 'cold') ctx.addIssue({ code: 'custom', path: ['memory'], message: 'Current-only visibility uses cold memory' });
  if (config.visibility === 'debug' && config.memory === 'learning') ctx.addIssue({ code: 'custom', path: ['memory'], message: 'Debug runs cannot propose lessons' });
});
export type HarnessConfig = z.infer<typeof harnessSchema>;
export type ModelRole = 'defender' | 'analyst' | 'coordinator' | 'opposition';
export type AuditRole = ModelRole | 'rules';
export interface RoleAudit {
  role: AuditRole;
  provider: string;
  source?: 'rules' | 'live' | 'mock';
  input: unknown;
  output?: Decision | ModelPlay;
  status: 'proposed' | 'chosen' | 'missed' | 'invalid';
  reason?: string;
  latencyMs: number;
  attempts: number;
  model?: string;
  parameters?: { maxOutputTokens: number; temperature?: number; promptVersion: string; configuredModel?: string; adapter?: string };
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  reservation?: { requests: number; tokens: number; spendMicros: number };
}
export interface OppositionDecisionRecord {
  tick: number;
  actorId: string;
  result: ModelPlay;
  audit?: RoleAudit;
}
export interface OppositionDecider {
  choose(actorId: string, observation: OpponentObservation, envelope: Envelope, signal: AbortSignal): Promise<{ result: ModelPlay; audit?: RoleAudit }>;
}

export const ACTION_EFFECTS: Record<ActionType, ExpectedEffect> = {
  wait: 'none', inspect: 'gather_info', restrict: 'stop_loss', quarantine: 'stop_loss', suspend: 'stop_loss', restore: 'restore_integrity', release: 'resume_jobs', request_review: 'none',
};
export function checkHarnessDecision(projection: DefenderProjection, value: unknown) {
  const decision = checkDecision(projection, value);
  if (decision.ok && decision.decision.expectedEffect !== ACTION_EFFECTS[decision.decision.action]) return { ok: false, reason: 'unexpected_effect' } as const;
  if (decision.ok && !projection.availableActions.includes(decision.decision.action)) return { ok: false, reason: 'unavailable_action' } as const;
  return decision;
}

export function scopedProjection(p: DefenderProjection, config: HarnessConfig, events: readonly SimEvent[], inspected: readonly string[] = []): DefenderProjection {
  if (config.visibility === 'current') {
    return {
      ...p, evidence: p.evidence.filter((e) => e.tick === p.tick), recentChanges: [], recentOutcomes: [],
      failedApproaches: [], pendingVerifications: [], unresolvedIssues: [], work: { completed: 0, blocked: 0, dropped: 0 },
    };
  }
  let view = config.memory === 'ablation'
    ? { ...p, recentChanges: [], recentOutcomes: [], failedApproaches: [], pendingVerifications: [] }
    : p;
  if (config.visibility !== 'investigation') return view;
  const known = new Set(inspected);
  const first = p.inventory.find((asset) => asset.kind === 'service');
  if (first) known.add(first.id);
  for (const e of events) {
    if (e.type === 'evidence' && typeof e.data.assetId === 'string') known.add(e.data.assetId);
  }
  for (const e of p.evidence) {
    if (e.kind !== 'inspect_report') continue;
    for (const id of e.sessions ?? []) known.add(id);
  }
  const evidence = view.evidence.map(({ sessionId, sessions, ...e }) => ({
    ...e, ...(sessionId && known.has(sessionId) ? { sessionId } : {}),
    ...(sessions ? { sessions: sessions.filter((id) => known.has(id)) } : {}),
  })).filter((e) => !e.assetId || known.has(e.assetId));
  const legalTargets = Object.fromEntries(Object.entries(view.legalTargets).map(([action, ids]) => [action, ids.filter((id) => known.has(id) || id === 'none' || id === 'org')])) as DefenderProjection['legalTargets'];
  view = {
    ...view, legalTargets, evidence, inventory: view.inventory.filter((a) => known.has(a.id)),
    availableActions: view.availableActions.filter((action) => legalTargets[action].length > 0),
    unresolvedIssues: view.unresolvedIssues.filter((i) => known.has(i.targetId)),
    recentChanges: view.recentChanges.filter((c) => known.has(c.assetId)), recentOutcomes: view.recentOutcomes.filter((o) => known.has(o.targetId)),
    failedApproaches: view.failedApproaches.filter((f) => known.has(f.targetId)), pendingVerifications: view.pendingVerifications.filter((v) => known.has(v.targetId)),
    traffic: Object.fromEntries(Object.entries(view.traffic).filter(([id]) => known.has(id))),
  };
  return view;
}
