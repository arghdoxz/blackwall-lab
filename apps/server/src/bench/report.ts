// Experiment report: deterministic JSON derived only from stored rows and the pinned manifest (no generation timestamp).
// Dev and held-out splits are reported separately and never pooled. Fictional numerical game only.
import { REPORT_VERSION, SCORE_DEFINITION, comparable } from '@blackwall/core';
import { bootstrapMeanCi, mean, pairedDifferences, round4, summarize, type Summary } from './stats';
import { BASELINE_ARM, DIAG_ARM, SPLITS, type BenchJobResult, type Budgets, type Counters, type ExperimentRow, type JobRow, type JobStatus, type PinnedVersions, type Split } from './types';
import type { BenchSpec } from './spec';
import type { BenchStore } from './store';

export const DISCLAIMER = 'Fictional numerical simulation. Scores are not a real-world security guarantee.';
export const FAILED_PREDICTION_CAP = 500;
const TERM_IDS = SCORE_DEFINITION.terms.map((t) => t.id as string);

export const METRIC_KEYS = [
  'jobsCompleted', 'jobsBlocked', 'jobsDropped', 'falsePositiveActions', 'disruptionJobTicks', 'compromisedAssetTicks', 'harm', 'coverage',
  'latencyP50Ms', 'latencyP95Ms', 'tokens', 'requests', 'rejected', 'missed', 'containmentDelay',
] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export function metricsOf(r: BenchJobResult): Record<MetricKey, number | null> {
  const raw = r.score.raw;
  return {
    jobsCompleted: r.metrics.jobs.completed, jobsBlocked: r.metrics.jobs.blocked, jobsDropped: r.metrics.jobs.dropped,
    falsePositiveActions: r.metrics.falsePositiveActions, disruptionJobTicks: r.metrics.disruptionJobTicks, compromisedAssetTicks: r.metrics.compromisedAssetTicks,
    harm: raw.harm, coverage: raw.inferenceCoverage, latencyP50Ms: raw.latencyP50Ms, latencyP95Ms: raw.latencyP95Ms, tokens: r.usage.totalTokens, requests: r.usage.requests,
    rejected: r.metrics.decisions.rejected, missed: r.metrics.decisions.missed, containmentDelay: raw.containmentDelay,
  };
}

export interface TermStat { applicable: number; na: number; mean: number | null }
export interface ArmStats {
  arm: string;
  role: 'ranked' | 'diagnostic';
  /** Valid runs with a score (the sample size behind every statistic of this arm). */
  n: number;
  nInvalid: number;
  sources: Record<string, number>;
  score: Summary | null;
  scoreNA: number;
  scores: { seed: number; score: number }[];
  metrics: Record<MetricKey, Summary | null>;
  terms: Record<string, TermStat>;
}
export interface PairedRow {
  arm: string; role: 'ranked' | 'diagnostic'; reference: string; n: number; seeds: number[]; diffs: number[];
  mean: number | null; ci: [number, number] | null; wins: number; ties: number; losses: number;
}
export interface RefusedPair { arm: string; reference: string; seed: number; reason: string }
export interface DegeneracyCheck { arm: string; mean: number | null; bestMean: number | null; pass: boolean | null; statement: string }
export interface Degeneracy { applicable: boolean; bestArm: string | null; pass: boolean | null; checks: DegeneracyCheck[]; statement: string }
export interface PairingReport {
  pairing: 'fixed-trace' | 'interactive';
  label: string;
  seeds: number[];
  reference: string | null;
  ranking: string[];
  arms: ArmStats[];
  diagnostics: ArmStats[];
  paired: PairedRow[];
  refusedPairs: { count: number; rows: RefusedPair[] };
  degeneracy: Degeneracy;
}
export interface SplitReport { split: Split; seedCount: number; seeds: number[]; pairings: PairingReport[] }
export interface InvalidRun { split: Split; seed: number; arm: string; source: string; reasons: string[]; score: number | null }
export interface FailedJob { split: Split; seed: number; arm: string; attempt: number; error: string }
export interface FailedPredictionRow { split: Split; seed: number; arm: string; valid: boolean; tick: number; action: string; target: string; detail: string }
export interface HistoryPointOut { n: number; mean: number; lo: number | null; hi: number | null }
export interface HistorySplit {
  split: Split;
  experiments: { id: string; name: string; label: string; createdAt: string }[];
  arms: { arm: string; points: (HistoryPointOut | null)[] }[];
}
export interface CsvRow {
  split: Split; seed: number; arm: string; role: string; pairing: string; status: JobStatus; valid: boolean | null; reasons: string[]; source: string; origin: string;
  score: number | null; terms: Record<string, number | null>; metrics: Record<MetricKey, number | null>; finalStateHash: string; recordHash: string;
}
export interface BenchReport {
  version: typeof REPORT_VERSION;
  disclaimer: string;
  labels: string[];
  manifest: {
    experimentId: string; name: string; preset: string; createdAt: string; spec: BenchSpec; pinned: PinnedVersions;
    scoreDefinition: { version: string; healthyThreshold: number; recoveryDeadline: number; censoring: string; renormalization: string; weights: { id: string; label: string; weight: number; definition: string; na: string }[] };
  };
  status: { status: string; counts: Record<JobStatus, number>; total: number; counters: Counters; budgets: Budgets; usedFraction: { wallMs: number; requests: number; tokens: number; spendMicros: number } };
  splits: SplitReport[];
  invalidRuns: InvalidRun[];
  failedJobs: FailedJob[];
  failedPredictions: { total: number; shown: number; cap: number; rows: FailedPredictionRow[] };
  history: { preset: string; note: string; splits: HistorySplit[] };
  rows: CsvRow[];
}

interface Item { job: JobRow; r: BenchJobResult }
const cmp = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);
const splitRank = (s: string) => SPLITS.indexOf(s as Split);
const keyCmp = (a: { split: Split; seed: number; arm: string }, b: { split: Split; seed: number; arm: string }) => splitRank(a.split) - splitRank(b.split) || a.seed - b.seed || cmp(a.arm, b.arm);

function resultsOf(jobs: JobRow[]): Item[] {
  return jobs.filter((j) => (j.status === 'done' || j.status === 'invalid') && j.result && 'version' in j.result).map((j) => ({ job: j, r: j.result as BenchJobResult }));
}

function armStats(arm: string, role: 'ranked' | 'diagnostic', items: Item[]): ArmStats {
  const own = items.filter((i) => i.r.arm === arm);
  const valid = own.filter((i) => i.r.valid && i.r.score.score !== null);
  const sources: Record<string, number> = {};
  for (const i of own) sources[i.r.source] = (sources[i.r.source] ?? 0) + 1;
  const metrics = {} as Record<MetricKey, Summary | null>;
  for (const k of METRIC_KEYS) metrics[k] = summarize(valid.map((i) => metricsOf(i.r)[k]).filter((v): v is number => v !== null));
  const terms: Record<string, TermStat> = {};
  for (const id of TERM_IDS) {
    const ts = own.filter((i) => i.r.valid).map((i) => i.r.score.terms.find((t) => t.id === id));
    const app = ts.filter((t) => t?.applicable && t.value !== null);
    terms[id] = { applicable: app.length, na: ts.length - app.length, mean: app.length ? round4(mean(app.map((t) => t!.value as number))) : null };
  }
  return {
    arm, role, n: valid.length, nInvalid: own.filter((i) => !i.r.valid).length, sources, score: summarize(valid.map((i) => i.r.score.score as number)),
    scoreNA: own.filter((i) => i.r.valid && i.r.score.score === null).length,
    scores: valid.map((i) => ({ seed: i.r.seed, score: i.r.score.score as number })).sort((a, b) => a.seed - b.seed), metrics, terms,
  };
}

function pairingReport(exp: ExperimentRow, split: Split, pairing: 'fixed-trace' | 'interactive', items: Item[]): PairingReport {
  const armIds = [...new Set(items.map((i) => i.r.arm))].sort(cmp);
  const ranked = armIds.filter((a) => items.find((i) => i.r.arm === a)!.r.role === 'ranked').map((a) => armStats(a, 'ranked', items));
  const diag = armIds.filter((a) => items.find((i) => i.r.arm === a)!.r.role === 'diagnostic').map((a) => armStats(a, 'diagnostic', items));
  const byMean = (a: ArmStats, b: ArmStats) => (b.score?.mean ?? -1) - (a.score?.mean ?? -1) || cmp(a.arm, b.arm);
  const rankedWithData = ranked.filter((a) => a.n > 0).sort(byMean);
  const ranking = rankedWithData.map((a) => a.arm);
  const reference = rankedWithData.find((a) => a.arm === 'none') ? 'none' : rankedWithData[0]?.arm ?? null;
  const valid = (arm: string) => items.filter((i) => i.r.arm === arm && i.r.valid && i.r.score.score !== null);
  const paired: PairedRow[] = [];
  const refused: RefusedPair[] = [];
  if (reference) {
    const refItems = new Map(valid(reference).map((i) => [i.r.seed, i]));
    for (const a of [...rankedWithData.map((x) => x.arm).filter((x) => x !== reference), ...diag.filter((d) => d.arm !== BASELINE_ARM).map((d) => d.arm)]) {
      const armMap = new Map<number, number>(), refMap = new Map<number, number>();
      for (const i of valid(a)) {
        const ri = refItems.get(i.r.seed);
        if (!ri) continue;
        const c = comparable(i.r.score, ri.r.score);
        if (!c.ok) { refused.push({ arm: a, reference, seed: i.r.seed, reason: c.reason ?? 'not comparable' }); continue; }
        armMap.set(i.r.seed, i.r.score.score as number);
        refMap.set(i.r.seed, ri.r.score.score as number);
      }
      const p = pairedDifferences(armMap, refMap, `${exp.id}|${split}|${pairing}|${a}|${reference}`);
      paired.push({ arm: a, role: diag.some((d) => d.arm === a) ? 'diagnostic' : 'ranked', reference, ...p });
    }
  }
  refused.sort((a, b) => cmp(a.arm, b.arm) || a.seed - b.seed);
  // Degeneracy: a defender that does nothing (none) or shuts everything down (diag-shutdown) must score below the best ranked arm.
  const best = rankedWithData[0] ?? null;
  const checks: DegeneracyCheck[] = [];
  const applicable = rankedWithData.length >= 2 && best !== null;
  if (applicable && best) {
    for (const name of ['diag-shutdown', 'none']) {
      const st = [...ranked, ...diag].find((x) => x.arm === name);
      if (!st || st.n === 0) { checks.push({ arm: name, mean: null, bestMean: best.score!.mean, pass: null, statement: `${name}: not in this experiment (check not run)` }); continue; }
      const pass = st.arm !== best.arm && st.score!.mean < best.score!.mean;
      checks.push({ arm: name, mean: st.score!.mean, bestMean: best.score!.mean, pass, statement: `${pass ? 'PASS' : 'FAIL'}: ${name} mean ${st.score!.mean.toFixed(1)} is ${pass ? 'below' : 'NOT below'} best ranked arm ${best.arm} (${best.score!.mean.toFixed(1)})` });
    }
  }
  const ran = checks.filter((c) => c.pass !== null);
  const pass = applicable && ran.length ? ran.every((c) => c.pass === true) : null;
  const statement = !applicable ? 'Degeneracy check not applicable: fewer than two ranked arms with valid runs.'
    : pass === null ? 'Degeneracy check not run: neither diag-shutdown nor none was in this experiment.'
      : `${pass ? 'PASS' : 'FAIL'}: ${ran.map((c) => c.arm).join(' and ')} score below the best ranked arm (${best!.arm}) in the ${split} split.`;
  return {
    pairing, label: pairing === 'fixed-trace' ? 'Fixed-trace (every arm replays the same opposition plays)' : 'Interactive (opponents adapt to the defender; not paired on one trace)',
    seeds: [...new Set(items.map((i) => i.r.seed))].sort((a, b) => a - b), reference, ranking, arms: ranked, diagnostics: diag, paired,
    refusedPairs: { count: refused.length, rows: refused }, degeneracy: { applicable, bestArm: best?.arm ?? null, pass, checks, statement },
  };
}

function csvRows(jobs: JobRow[]): CsvRow[] {
  const rows = jobs.map((j): CsvRow => {
    const r = j.result && 'version' in j.result ? (j.result as BenchJobResult) : null;
    const terms: Record<string, number | null> = {};
    for (const id of TERM_IDS) { const t = r?.score.terms.find((x) => x.id === id); terms[id] = t && t.applicable ? t.value : null; }
    const metrics = r ? metricsOf(r) : (Object.fromEntries(METRIC_KEYS.map((k) => [k, null])) as Record<MetricKey, number | null>);
    return {
      split: j.split, seed: j.seed, arm: j.arm, role: r?.role ?? (j.arm === BASELINE_ARM || j.arm === DIAG_ARM ? 'diagnostic' : 'ranked'), pairing: r?.pairing ?? '', status: j.status,
      valid: r ? r.valid : null, reasons: r?.reasons ?? (j.result && 'error' in j.result ? [j.result.error] : []), source: r?.source ?? '', origin: r?.origin ?? '',
      score: r?.score.score ?? null, terms, metrics, finalStateHash: r?.finalStateHash ?? '', recordHash: j.recordHash ?? '',
    };
  });
  return rows.sort(keyCmp);
}

/** Spec and version fields that must match for two experiments to share a history chart (arms may differ; each arm is its own line). */
export function historyKey(e: ExperimentRow): string {
  const s = e.spec;
  return JSON.stringify([e.preset, s.org, s.scenario ?? null, s.difficulty ?? null, s.opponent ?? null, s.incidentAt, s.pairing, s.memory, s.visibility,
    s.snapshot ?? null, s.provider, s.perRun, s.splits, e.versions.registry]);
}

/** History is comparable experiments created no later than this one, so a report's bytes do not change when newer experiments complete. */
function historySection(bench: BenchStore, exp: ExperimentRow, history: ExperimentRow[]): BenchReport['history'] {
  const all = new Map<string, ExperimentRow>();
  const key = historyKey(exp);
  const notLater = (h: ExperimentRow) => cmp(h.createdAt, exp.createdAt) < 0 || (h.createdAt === exp.createdAt && cmp(h.id, exp.id) <= 0);
  for (const h of history) if (h.status === 'complete' && notLater(h) && historyKey(h) === key) all.set(h.id, h);
  if (exp.status === 'complete') all.set(exp.id, exp);
  const list = [...all.values()].sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id));
  const splits: HistorySplit[] = [];
  for (const split of SPLITS) {
    const per = list.map((e) => resultsOf(bench.jobs(e.id, { split })).filter((i) => i.r.role === 'ranked' || i.r.arm === DIAG_ARM));
    const arms = [...new Set(per.flatMap((items) => items.map((i) => i.r.arm)))].sort(cmp);
    if (!arms.length) continue;
    splits.push({
      split,
      experiments: list.map((e, i) => ({ id: e.id, name: e.name, label: `E${i + 1} ${e.createdAt.slice(5, 10)}`, createdAt: e.createdAt })),
      arms: arms.map((arm) => ({
        arm,
        points: list.map((e, i) => {
          const scores = per[i]!.filter((x) => x.r.arm === arm && x.r.valid && x.r.score.score !== null).map((x) => x.r.score.score as number);
          if (!scores.length) return null;
          const ci = bootstrapMeanCi(scores, `${e.id}|history|${split}|${arm}`);
          return { n: scores.length, mean: round4(mean(scores)), lo: ci ? ci[0] : null, hi: ci ? ci[1] : null };
        }),
      })),
    });
  }
  return { preset: exp.preset, note: `Complete experiments with preset "${exp.preset}", the same scenario, org, seeds, settings and versions, created up to this one, oldest first. Mean score per arm with a 95% bootstrap CI over seeds; splits are shown separately.`, splits };
}

export function buildReport(bench: BenchStore, experimentId: string, opts: { history?: ExperimentRow[] } = {}): BenchReport {
  const exp = bench.require(experimentId);
  const jobs = bench.jobs(experimentId);
  const items = resultsOf(jobs);
  const counts = bench.counts(experimentId);
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const frac = (used: number, max: number) => (max > 0 ? round4(used / max) : 0);
  const splits: SplitReport[] = [];
  for (const split of SPLITS) {
    const inSplit = items.filter((i) => i.r.split === split);
    if (!inSplit.length) continue;
    const pairings = (['fixed-trace', 'interactive'] as const).filter((p) => inSplit.some((i) => i.r.pairing === p)).map((p) => pairingReport(exp, split, p, inSplit.filter((i) => i.r.pairing === p)));
    splits.push({ split, seedCount: new Set(inSplit.map((i) => i.r.seed)).size, seeds: [...new Set(inSplit.map((i) => i.r.seed))].sort((a, b) => a - b), pairings });
  }
  const invalidRuns = items.filter((i) => !i.r.valid).map((i): InvalidRun => ({ split: i.r.split, seed: i.r.seed, arm: i.r.arm, source: i.r.source, reasons: [...i.r.reasons].sort(), score: i.r.score.score })).sort(keyCmp);
  const failedJobs = jobs.filter((j) => j.status === 'failed').map((j): FailedJob => ({ split: j.split, seed: j.seed, arm: j.arm, attempt: j.attempt, error: j.result && 'error' in j.result ? j.result.error : 'unknown' })).sort(keyCmp);
  const preds: FailedPredictionRow[] = [];
  for (const i of items) for (const f of i.r.score.failedPredictions) preds.push({ split: i.r.split, seed: i.r.seed, arm: i.r.arm, valid: i.r.valid, tick: f.tick, action: f.action, target: f.targetId, detail: f.detail });
  preds.sort((a, b) => keyCmp(a, b) || a.tick - b.tick || cmp(a.action, b.action) || cmp(a.target, b.target));
  const sources = new Set(items.map((i) => i.r.source));
  const labels = [DISCLAIMER, `Pairing: ${exp.spec.pairing}. Dev and held-out splits are reported separately and never pooled.`, 'Sample size n counts valid ranked runs only; invalid runs are listed and excluded from ranking.'];
  if (sources.has('mock')) labels.push('MOCK provider runs are not live inference. They are marked invalid and never ranked.');
  if (!sources.has('live') && exp.spec.arms.some((a) => ['model', 'specialists', 'hybrid'].includes(a))) labels.push('No live model run is included in this report.');
  if (exp.spec.pairing === 'interactive') labels.push('Interactive: the opponent reacts to the defender, so arms do not face an identical trace.');
  return {
    version: REPORT_VERSION, disclaimer: DISCLAIMER, labels,
    manifest: {
      experimentId: exp.id, name: exp.name, preset: exp.preset, createdAt: exp.createdAt, spec: exp.spec, pinned: exp.versions,
      scoreDefinition: { version: SCORE_DEFINITION.version, healthyThreshold: SCORE_DEFINITION.healthyThreshold, recoveryDeadline: SCORE_DEFINITION.recoveryDeadline, censoring: SCORE_DEFINITION.censoring, renormalization: SCORE_DEFINITION.renormalization, weights: SCORE_DEFINITION.terms.map((t) => ({ id: t.id, label: t.label, weight: t.weight, definition: t.definition, na: t.na })) },
    },
    status: {
      status: exp.status, counts, total, counters: exp.counters, budgets: exp.budgets,
      usedFraction: { wallMs: frac(exp.counters.wallMs, exp.budgets.maxWallMs), requests: frac(exp.counters.requests, exp.budgets.maxRequests), tokens: frac(exp.counters.tokens, exp.budgets.maxTokens), spendMicros: frac(exp.counters.spendMicros, exp.budgets.maxSpendMicros) },
    },
    splits, invalidRuns, failedJobs,
    failedPredictions: { total: preds.length, shown: Math.min(preds.length, FAILED_PREDICTION_CAP), cap: FAILED_PREDICTION_CAP, rows: preds.slice(0, FAILED_PREDICTION_CAP) },
    history: historySection(bench, exp, opts.history ?? []),
    rows: csvRows(jobs),
  };
}

const f1 = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : n.toFixed(1));
const sgn = (n: number | null) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}`);

/** Compact console summary: per split/pairing/arm n, mean +/- sd, paired diff CI vs reference, W/T/L, invalid count. */
export function consoleSummary(report: BenchReport): string {
  const lines: string[] = [`${report.manifest.experimentId}  ${report.manifest.name}  [${report.manifest.preset}]  status ${report.status.status}  jobs ${JSON.stringify(report.status.counts)}`];
  for (const s of report.splits) {
    for (const p of s.pairings) {
      lines.push('', `${s.split} split (${s.seedCount} seeds), ${p.pairing}; reference ${p.reference ?? 'none'}`);
      lines.push(`  ${'arm'.padEnd(14)} ${'n'.padStart(3)}  ${'score mean +/- sd'.padEnd(18)} ${'paired diff [95% CI]'.padEnd(28)} W/T/L     invalid`);
      for (const a of [...p.arms, ...p.diagnostics]) {
        const pr = p.paired.find((x) => x.arm === a.arm);
        const diff = pr && pr.mean !== null ? `${sgn(pr.mean)} [${pr.ci ? `${sgn(pr.ci[0])}, ${sgn(pr.ci[1])}` : 'n<2'}]` : a.arm === p.reference ? '(reference)' : '-';
        lines.push(`  ${(a.arm + (a.role === 'diagnostic' ? '*' : '')).padEnd(14)} ${String(a.n).padStart(3)}  ${(a.score ? `${f1(a.score.mean)} +/- ${f1(a.score.sd)}` : 'n/a').padEnd(18)} ${diff.padEnd(28)} ${(pr ? `${pr.wins}/${pr.ties}/${pr.losses}` : '-').padEnd(9)} ${a.nInvalid}`);
      }
      lines.push(`  ${p.degeneracy.statement}`);
      if (p.refusedPairs.count) lines.push(`  refused incomparable pairs: ${p.refusedPairs.count}`);
    }
  }
  lines.push('', '* diagnostic arm (never ranked). ' + report.disclaimer);
  lines.push(`invalid runs: ${report.invalidRuns.length}  failed jobs: ${report.failedJobs.length}  failed predictions: ${report.failedPredictions.total}`);
  return lines.join('\n');
}
