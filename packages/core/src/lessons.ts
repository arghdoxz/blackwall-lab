import { z } from 'zod';
import { adaptivePolicy, nonePolicy } from './policies';
import { Run, type RunRecord } from './run';
import type { Decision, DefenderProjection, Metrics } from './types';

export const LESSON_VERSION = 'lesson/1';
export const PROPOSAL_SEEDS = [1101, 1102, 1103] as const;
export const TRAINING_SEEDS = [2101, 2102, 2103] as const;
export const HOLDOUT_SEEDS = [3101, 3102, 3103] as const;
export const lessonSchema = z.strictObject({
  failed: z.enum(['restrict', 'quarantine', 'suspend']),
  counter: z.enum(['integrity', 'availability']),
  prefer: z.enum(['inspect', 'quarantine', 'suspend', 'release']),
}).refine((lesson) => lesson.failed !== lesson.prefer, 'Use a different action after failure');
export type Lesson = z.infer<typeof lessonSchema>;
export interface LessonTrial { seed: number; baseline: LessonScore; candidate: LessonScore }
type LessonScore = { completed: number; verified: number; disruption: number; harm: number };
export interface LessonValidation { version: typeof LESSON_VERSION; lesson: Lesson; trials: LessonTrial[]; passed: boolean }
export interface LessonSnapshot extends LessonValidation { id: string; createdAt: string }

/** Proposals depend on recorded observable failures and subsequent verified decisions. */
export function proposeLessons(record: RunRecord): Lesson[] {
  if (record.status !== 'complete' || !PROPOSAL_SEEDS.some((seed) => seed === record.seed)) return [];
  const choices = new Map<number, Decision>();
  const proposals = new Map<string, Lesson>();
  for (const decision of record.decisions) if (decision.status === 'accepted' && decision.candidate) choices.set(decision.tick, decision.candidate);
  for (const event of record.events) {
    if (event.type !== 'verification_failed') continue;
    const prior = record.events.findLast((candidate) => candidate.seq < event.seq && candidate.type === 'evidence' && candidate.data.assetId === event.data.targetId && ['integrity_drop', 'availability_drop', 'availability_decline'].includes(String(candidate.data.kind)));
    if (!prior) continue;
    for (const next of record.events) {
      if (next.seq <= event.seq || next.type !== 'verification_passed' || next.tick > event.tick + 12 || !['quarantine', 'suspend', 'release'].includes(String(next.data.action))) continue;
      const related = [...choices].some(([tick, decision]) => tick >= event.tick && decision.verifyByTick === next.tick && decision.action === next.data.action && decision.targetId === next.data.targetId &&
        (decision.targetId === prior.data.assetId || record.events.some((evidence) => evidence.type === 'evidence' && evidence.data.assetId === prior.data.assetId && decision.evidenceIds.includes(String(evidence.data.id)))));
      if (!related) continue;
      const parsed = lessonSchema.safeParse({ failed: event.data.action, counter: prior.data.kind === 'integrity_drop' ? 'integrity' : 'availability', prefer: next.data.action });
      if (parsed.success) proposals.set(JSON.stringify(parsed.data), parsed.data);
    }
  }
  return [...proposals.values()];
}

function withLesson(p: DefenderProjection, lesson: Lesson): Decision {
  const fallback = trainingPolicy(p);
  const adaptive = adaptivePolicy(p);
  if (lesson.prefer === 'release') {
    if (adaptive.action !== 'release' || !p.failedApproaches.some((failed) => failed.targetId === adaptive.targetId && failed.action === lesson.failed)) return fallback;
    const targetId = adaptive.targetId;
    const evidenceKinds = lesson.counter === 'integrity' ? ['integrity_drop'] : ['availability_drop', 'availability_decline'];
    if (!p.evidence.some((event) => event.assetId === targetId && evidenceKinds.includes(event.kind))) return fallback;
    return adaptive;
  }
  const issue = p.unresolvedIssues.find((value) => value.counter === lesson.counter && p.failedApproaches.some((failed) => failed.targetId === value.targetId && failed.action === lesson.failed));
  if (!issue || p.pendingVerifications.some((pending) => pending.targetId === issue.targetId)) return fallback;
  const observed = p.evidence.filter((evidence) => evidence.assetId === issue.targetId);
  if (lesson.prefer === 'inspect' && (fallback.action !== 'wait' || observed.some((e) => e.kind === 'inspect_report'))) return fallback;
  const target = lesson.prefer !== 'suspend' ? issue.targetId : adaptive.action === 'suspend' ? adaptive.targetId : undefined;
  if (!target || !observed.length || !p.legalTargets[lesson.prefer].includes(target) || p.pendingVerifications.some((pending) => pending.targetId === target) || p.failedApproaches.some((failed) => failed.action === lesson.prefer && failed.targetId === target)) return fallback;
  if (fallback.action === lesson.prefer && fallback.targetId === target) return fallback;
  return { action: lesson.prefer, targetId: target, expectedEffect: lesson.prefer === 'inspect' ? 'gather_info' : 'stop_loss', evidenceIds: observed.slice(-3).map((evidence) => evidence.id), verifyByTick: p.tick + 3 };
}

// The training control leaves restored assets in containment until a recovery lesson qualifies them for release.
function trainingPolicy(p: DefenderProjection): Decision {
  const normal = adaptivePolicy(p);
  return normal.action === 'release' ? nonePolicy(p) : normal;
}

export function lessonPolicy(lesson?: Lesson) {
  return { origin: 'rules:lesson', source: 'rules', decide: (p: DefenderProjection) => ({ ok: true, decision: lesson ? withLesson(p, lesson) : trainingPolicy(p), latencyMs: 0, attempts: 1 }) };
}

const score = (metrics: Metrics): LessonScore => ({ completed: metrics.jobs.completed, verified: metrics.verification.passed, disruption: metrics.disruptionJobTicks, harm: metrics.compromisedAssetTicks });

export async function validateLesson(raw: Lesson): Promise<LessonValidation> {
  const lesson = lessonSchema.parse(raw);
  const trials: LessonTrial[] = [];
  for (const seed of TRAINING_SEEDS) {
    const baseline = new Run({ seed, decider: lessonPolicy(), incidentAt: 5 });
    const candidate = new Run({ seed, decider: lessonPolicy(lesson), incidentAt: 5 });
    await baseline.runToEnd();
    await candidate.runToEnd();
    trials.push({ seed, baseline: score(baseline.record().metrics), candidate: score(candidate.record().metrics) });
  }
  const safe = trials.every(({ baseline, candidate }) => candidate.harm <= baseline.harm && candidate.disruption <= baseline.disruption);
  const sum = (field: 'completed' | 'verified') => trials.reduce((total, { baseline, candidate }) => total + candidate[field] - baseline[field], 0);
  return { version: LESSON_VERSION, lesson, trials, passed: safe && sum('completed') >= 0 && sum('verified') >= 0 && (sum('completed') > 0 || sum('verified') > 0) };
}

export function exportTransitions(record: RunRecord) {
  return record.decisions.flatMap((decision) => (decision.roles ?? []).map((role) => ({
    tick: decision.tick, role: role.role, input: role.input, choice: role.output ?? null,
    status: decision.status, origin: decision.origin,
    effects: role.status !== 'chosen' || decision.status !== 'accepted' ? [] : record.events.filter((event) => event.origin === decision.origin && event.tick === decision.candidate?.verifyByTick &&
      event.data.action === decision.candidate?.action && event.data.targetId === decision.candidate?.targetId && ['verification_passed', 'verification_failed'].includes(event.type)),
  })));
}
