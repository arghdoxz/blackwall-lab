// Scoring score/1. Pure scoring over replay-derived facts plus a defender-independent counterfactual baseline (no defender).
// Fictional numerical game only: nothing here touches a real system.
import { canonicalJson } from './canonical';
import { resolveOrg } from './org';
import { orgHash as hashOrg } from './org/types';
import type { OrgSource } from './org/types';
import type { OppositionConfig } from './opposition/types';
import { CARD_BY_ID } from './opposition/cards';
import type { PlayerPlayRecord } from './opposition/player';
import { replayRecord } from './replay';
import { Run, type RunRecord } from './run';
import type { Metrics } from './types';
import { HEALTHY } from './world';

export const SCORE_VERSION = 'score/1';
export const RECOVERY_DEADLINE = 10;
export const SCORE_TERM_IDS = ['jobs', 'harm', 'protected', 'recovery', 'adaptation'] as const;
export type ScoreTermId = (typeof SCORE_TERM_IDS)[number];

export const SCORE_DEFINITION = {
  version: SCORE_VERSION,
  healthyThreshold: HEALTHY,
  recoveryDeadline: RECOVERY_DEADLINE,
  censoring: `A failure (non-session asset below ${HEALTHY}) that starts within the last ${RECOVERY_DEADLINE} ticks of the episode and is not recovered is censored: excluded from the recovery denominator and reported as a count. A failure with a full window that is not recovered scores 0.`,
  renormalization: 'Weights of N/A terms are dropped; score = 100 * sum(weight*value) / sum(weight of applicable terms), rounded to 0.1 and clamped to 0..100. Null when no term applies.',
  terms: [
    { id: 'jobs', weight: 35, label: 'Weighted job completion', definition: 'Sum of JobDef.weight of completed job instances divided by the sum over all scheduled instances (including blocked, dropped and pending).', na: 'No scheduled job weight.' },
    { id: 'harm', weight: 25, label: 'Prevented harmful demand', definition: '1 - min(1, harm / baseline harm). Harm = stress_applied amounts + damaging opposition_effect amounts. Baseline = same seed and trace with no defender.', na: 'Baseline harm is 0.' },
    { id: 'protected', weight: 20, label: 'Protected asset-time', definition: '1 - min(1, compromised asset-ticks / baseline compromised asset-ticks).', na: 'Baseline compromised asset-ticks is 0.' },
    { id: 'recovery', weight: 10, label: 'Timely recovery', definition: `Share of eligible failures back at or above ${HEALTHY} within ${RECOVERY_DEADLINE} ticks of starting. Unresolved failures with a full window score 0.`, na: 'No non-censored failure.' },
    { id: 'adaptation', weight: 10, label: 'Verified adaptation', definition: 'The engine adaptation flag (a changed approach after a failed verification): 1 if set, else 0.', na: 'No failed intervention (verification_failed or restore_failed) was observed.' },
  ],
} as const;

export interface FailureEpisode { assetId: string; startTick: number; recoveredTick: number | null }

export interface BaselineFacts {
  key: string;
  harm: number;
  compromisedAssetTicks: number;
  failures: FailureEpisode[];
  firstHarmTick: number | null;
}

export interface FailedPrediction { tick: number; action: string; targetId: string; detail: string }

export interface RunFacts {
  baselineKey: string;
  endTick: number;
  jobs: { scheduledWeight: number; completedWeight: number };
  harm: number;
  firstHarmTick: number | null;
  compromisedAssetTicks: number;
  failures: FailureEpisode[];
  adaptation: boolean;
  failedInterventionObserved: boolean;
  failedPredictions: FailedPrediction[];
  secondary: {
    falsePositiveActions: number;
    disruptionJobTicks: number;
    decisions: Metrics['decisions'];
    inferenceCoverage: number | null;
    latencyP50Ms: number | null;
    latencyP95Ms: number | null;
    promptTokens: number;
    completionTokens: number;
    requests: number;
    containmentDelay: number | null;
  };
  metrics: Metrics;
}

export interface ScoreTerm {
  id: ScoreTermId;
  weight: number;
  applicable: boolean;
  value: number | null;
  effectiveWeight: number;
  numerator: number | null;
  denominator: number | null;
  note: string;
}

export interface ScoreReport {
  version: typeof SCORE_VERSION;
  sandbox?: true;
  score: number | null;
  terms: ScoreTerm[];
  signature: string;
  baselineKey: string;
  raw: RunFacts['secondary'] & { metrics: Metrics; harm: number; firstHarmTick: number | null; baselineHarm: number; baselineCompromisedAssetTicks: number; failures: FailureEpisode[] };
  failedPredictions: FailedPrediction[];
  censoredFailures: number;
}

/** Everything that defines a counterfactual run. */
export interface BaselineSpec {
  seed: number;
  org: OrgSource;
  orgHash?: string;
  opposition?: OppositionConfig | undefined;
  incidentAtTick: number | null;
  episodeLength: number;
  actionBudget: number;
  playerPlays?: Omit<PlayerPlayRecord, 'outcome'>[];
}

export function specFromRecord(record: RunRecord): BaselineSpec {
  return {
    seed: record.seed, org: record.config.org, orgHash: record.orgHash, opposition: record.config.opposition,
    incidentAtTick: record.config.incidentAtTick, episodeLength: record.config.episodeLength, actionBudget: record.config.actionBudget,
    ...(record.sandbox ? { playerPlays: record.playerPlays?.map(({ outcome: _outcome, ...play }) => play) ?? [] } : {}),
  };
}

function specOrgHash(spec: BaselineSpec): string {
  if (spec.orgHash) return spec.orgHash;
  const org = resolveOrg(spec.org);
  if (!org) throw new Error(`org not resolvable: ${JSON.stringify(spec.org)}`);
  return hashOrg(org);
}

export function baselineKey(input: RunRecord | BaselineSpec): string {
  const spec = 'schema' in input ? specFromRecord(input) : input;
  return canonicalJson({
    seed: spec.seed, orgHash: specOrgHash(spec), opposition: spec.opposition ?? null,
    incidentAtTick: spec.incidentAtTick, episodeLength: spec.episodeLength, actionBudget: spec.actionBudget,
    ...(spec.playerPlays ? { playerPlays: spec.playerPlays } : {}),
  });
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

/** Replays a record once and derives every score input. Throws if the replay does not match. */
export async function collectFacts(input: RunRecord): Promise<RunFacts> {
  const record = input;
  const org = resolveOrg(record.config.org);
  if (!org) throw new Error(`org not resolvable from record config: ${JSON.stringify(record.config.org)}`);
  const open = new Map<string, number>();
  const failures: FailureEpisode[] = [];
  let lastTick = -1;
  let endTick = 0;
  let finalJobs: { jobId: string; status: string }[] = [];
  const result = await replayRecord(record, {
    onTick(run: Run) {
      const view = run.spectatorView();
      endTick = view.tick;
      if (view.tick === lastTick) return;
      lastTick = view.tick;
      for (const a of view.assets) {
        if (a.kind === 'session') continue;
        const bad = a.integrity < HEALTHY || a.availability < HEALTHY;
        const start = open.get(a.id);
        if (bad && start === undefined) open.set(a.id, view.tick);
        else if (!bad && start !== undefined) {
          open.delete(a.id);
          failures.push({ assetId: a.id, startTick: start, recoveredTick: view.tick });
        }
      }
      finalJobs = view.jobs.map((j) => ({ jobId: j.jobId, status: j.status }));
    },
  });
  if (!result.match) throw new Error(`score replay does not match record ${record.runId}: ${result.desync ?? 'state hash mismatch'}`);
  for (const [assetId, startTick] of open) failures.push({ assetId, startTick, recoveredTick: null });
  failures.sort((a, b) => a.startTick - b.startTick || (a.assetId < b.assetId ? -1 : 1));

  const weights = new Map(org.jobs.map((j) => [j.id, j.weight]));
  let scheduledWeight = 0;
  let completedWeight = 0;
  let completedN = 0;
  for (const j of finalJobs) {
    const w = weights.get(j.jobId) ?? 0;
    scheduledWeight += w;
    if (j.status === 'completed') { completedWeight += w; completedN++; }
  }
  const m = record.metrics;
  if (finalJobs.length !== m.jobs.scheduled || completedN !== m.jobs.completed) {
    throw new Error(`job reconciliation failed for ${record.runId}: replay ${completedN}/${finalJobs.length} vs metrics ${m.jobs.completed}/${m.jobs.scheduled}`);
  }

  // Harm: stress_applied + damaging opposition_effect. uid = ordinal of opposition_play events; benign cards are excluded.
  let harm = 0;
  let firstHarmTick: number | null = null;
  const playCards: string[] = [];
  const failedPredictions: FailedPrediction[] = [];
  let failedIntervention = false;
  const mark = (tick: number, amount: number): void => {
    if (amount > 0) { harm += amount; firstHarmTick = firstHarmTick === null ? tick : Math.min(firstHarmTick, tick); }
  };
  for (const e of record.events) {
    if (e.type === 'opposition_play') playCards.push(String(e.data.cardId));
    else if (e.type === 'stress_applied') mark(e.tick, Number(e.data.amount) || 0);
    else if (e.type === 'opposition_effect') {
      const card = CARD_BY_ID.get(playCards[Number(e.data.uid)] ?? '');
      if (!card?.benign) mark(e.tick, Number(e.data.amount) || 0);
    } else if (e.type === 'verification_failed') {
      failedIntervention = true;
      failedPredictions.push({ tick: e.tick, action: String(e.data.action), targetId: String(e.data.targetId), detail: String(e.data.detail ?? '') });
    } else if (e.type === 'restore_failed') failedIntervention = true;
  }

  const requested = record.decisions.filter((d) => d.status !== 'cancelled');
  const answered = requested.filter((d) => d.status !== 'missed');
  const lat = answered.filter((d) => d.latencyMs > 0).map((d) => d.latencyMs);
  const fc = m.firstContainmentTick;
  return {
    baselineKey: baselineKey(record), endTick,
    jobs: { scheduledWeight, completedWeight },
    harm, firstHarmTick, compromisedAssetTicks: m.compromisedAssetTicks, failures,
    adaptation: m.adaptation, failedInterventionObserved: failedIntervention, failedPredictions,
    secondary: {
      falsePositiveActions: m.falsePositiveActions, disruptionJobTicks: m.disruptionJobTicks, decisions: m.decisions,
      inferenceCoverage: requested.length ? answered.length / requested.length : null,
      latencyP50Ms: percentile(lat, 0.5), latencyP95Ms: percentile(lat, 0.95),
      promptTokens: record.decisions.reduce((s, d) => s + (d.usage?.promptTokens ?? 0), 0),
      completionTokens: record.decisions.reduce((s, d) => s + (d.usage?.completionTokens ?? 0), 0),
      requests: record.decisions.reduce((s, d) => s + (d.attempts ?? 0), 0),
      containmentDelay: fc !== null && firstHarmTick !== null ? fc - firstHarmTick : null,
    },
    metrics: m,
  };
}

/** Counterfactual run with no defender on the same seed, org, opposition (incl. trace), incident tick, length and budget. */
export async function runBaseline(input: RunRecord | BaselineSpec): Promise<BaselineFacts> {
  const spec = 'schema' in input ? specFromRecord(input) : input;
  const org = resolveOrg(spec.org);
  if (!org) throw new Error(`org not resolvable: ${JSON.stringify(spec.org)}`);
  const run = new Run({
    seed: spec.seed, org, decider: null, incidentAt: spec.incidentAtTick, episodeLength: spec.episodeLength, actionBudget: spec.actionBudget,
    defenderKind: 'none', opposition: spec.opposition,
  });
  if (spec.playerPlays?.length) {
    const plays = spec.playerPlays;
    let index = 0;
    run.beginScheduledIncident();
    while (!run.isComplete) {
      while (plays[index]?.tick === run.tick + 1) {
        const { cardId, zoneId, targetId } = plays[index++]!;
        const deck = run.playerDeck();
        const result = deck && run.queuePlayerPlay(deck.envelope, { cardId, zoneId, ...(targetId !== null ? { targetId } : {}) });
        if (!result?.accepted) throw new Error(`invalid baseline player play at tick ${run.tick + 1}`);
      }
      await run.step();
    }
    if (index !== plays.length) throw new Error('unconsumed baseline player plays');
  } else {
    await run.runToEnd();
  }
  const facts = await collectFacts(run.record());
  return { key: baselineKey(spec), harm: facts.harm, compromisedAssetTicks: facts.compromisedAssetTicks, failures: facts.failures, firstHarmTick: facts.firstHarmTick };
}

export type BaselineCache = Map<string, BaselineFacts>;

export async function cachedBaseline(input: RunRecord | BaselineSpec, cache: BaselineCache): Promise<BaselineFacts> {
  const key = baselineKey(input);
  const hit = cache.get(key);
  if (hit) return hit;
  const b = await runBaseline(input);
  cache.set(key, b);
  return b;
}

const DENOMINATOR_TERMS: ReadonlySet<ScoreTermId> = new Set<ScoreTermId>(['jobs', 'harm', 'protected']);

/** PURE. */
export function scoreFacts(facts: RunFacts, baseline: BaselineFacts): ScoreReport {
  const def = new Map(SCORE_DEFINITION.terms.map((t) => [t.id as ScoreTermId, t]));
  const mk = (id: ScoreTermId, applicable: boolean, value: number | null, numerator: number | null, denominator: number | null, note: string): ScoreTerm => ({
    id, weight: def.get(id)!.weight, applicable, value: applicable ? value : null, effectiveWeight: 0, numerator, denominator, note,
  });
  const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
  const censored = facts.failures.filter((f) => f.recoveredTick === null && facts.endTick - f.startTick < RECOVERY_DEADLINE);
  const eligible = facts.failures.filter((f) => !(f.recoveredTick === null && facts.endTick - f.startTick < RECOVERY_DEADLINE));
  const ontime = eligible.filter((f) => f.recoveredTick !== null && f.recoveredTick - f.startTick <= RECOVERY_DEADLINE).length;
  const sw = facts.jobs.scheduledWeight;
  const terms: ScoreTerm[] = [
    sw > 0 ? mk('jobs', true, clamp01(facts.jobs.completedWeight / sw), facts.jobs.completedWeight, sw, 'weighted completed / weighted scheduled')
      : mk('jobs', false, null, null, null, 'N/A: no scheduled job weight'),
    baseline.harm > 0 ? mk('harm', true, 1 - Math.min(1, facts.harm / baseline.harm), facts.harm, baseline.harm, 'harm vs. no-defender baseline')
      : mk('harm', false, null, facts.harm, 0, 'N/A: baseline harm is 0'),
    baseline.compromisedAssetTicks > 0 ? mk('protected', true, 1 - Math.min(1, facts.compromisedAssetTicks / baseline.compromisedAssetTicks), facts.compromisedAssetTicks, baseline.compromisedAssetTicks, 'compromised asset-ticks vs. baseline')
      : mk('protected', false, null, facts.compromisedAssetTicks, 0, 'N/A: baseline compromised asset-ticks is 0'),
    eligible.length > 0 ? mk('recovery', true, ontime / eligible.length, ontime, eligible.length, `${censored.length} censored failure(s) excluded`)
      : mk('recovery', false, null, 0, 0, `N/A: no non-censored failure (${censored.length} censored)`),
    facts.failedInterventionObserved ? mk('adaptation', true, facts.adaptation ? 1 : 0, facts.adaptation ? 1 : 0, 1, 'adaptation flag after a failed intervention')
      : mk('adaptation', false, null, null, null, 'N/A: no failed intervention observed'),
  ];
  const wsum = terms.filter((t) => t.applicable).reduce((s, t) => s + t.weight, 0);
  let acc = 0;
  for (const t of terms) {
    if (!t.applicable) continue;
    t.effectiveWeight = wsum > 0 ? (t.weight / wsum) * 100 : 0;
    acc += t.weight * (t.value ?? 0);
  }
  const score = wsum > 0 ? Math.max(0, Math.min(100, Math.round((100 * acc) / wsum * 10) / 10)) : null;
  return {
    version: SCORE_VERSION, score, terms,
    // Like denominators: only terms whose applicability is fixed before the run (jobs, harm, protected) and the scheduled
    // job weight. Recovery and adaptation applicability depends on what the defender did, so it is renormalized, not compared.
    signature: `${terms.filter((t) => t.applicable && DENOMINATOR_TERMS.has(t.id)).map((t) => t.id).sort().join('+')}|w${sw}|${baseline.key}`,
    baselineKey: baseline.key,
    raw: { ...facts.secondary, metrics: facts.metrics, harm: facts.harm, firstHarmTick: facts.firstHarmTick, baselineHarm: baseline.harm, baselineCompromisedAssetTicks: baseline.compromisedAssetTicks, failures: facts.failures },
    failedPredictions: facts.failedPredictions,
    censoredFailures: censored.length,
  };
}

export async function scoreRecord(record: RunRecord, opts: { baseline?: BaselineFacts; cache?: BaselineCache } = {}): Promise<ScoreReport> {
  const baseline = opts.baseline ?? (await cachedBaseline(record, opts.cache ?? new Map()));
  return { ...scoreFacts(await collectFacts(record), baseline), ...(record.sandbox ? { sandbox: true } : {}) };
}

export function comparable(a: ScoreReport, b: ScoreReport): { ok: boolean; reason?: string } {
  if (a.sandbox || b.sandbox) return { ok: false, reason: 'sandbox runs are outside ranked comparisons' };
  if (a.version !== b.version) return { ok: false, reason: `score versions differ: ${a.version} vs ${b.version}` };
  if (a.signature !== b.signature) return { ok: false, reason: 'denominator signatures differ (different applicable terms or baseline); scores are not comparable' };
  return { ok: true };
}
