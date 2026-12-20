// CLI: versions, score and the research bench (create, list, status, run, stop). Offline fictional numerical game only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIFFICULTIES, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES, SCENARIO_IDS, SCORE_DEFINITION, scoreRecord, type OrgTemplate, type RunRecord } from '@blackwall/core';
import { BenchRunner, type BenchProgress } from '../../server/src/bench/queue';
import { currentRegistry, gitCommit, providerPin, pinVersions } from '../../server/src/bench/pin';
import { ARMS, PRESETS, buildSpec, type Preset, type PresetOverrides } from '../../server/src/bench/spec';
import { buildReport, consoleSummary } from '../../server/src/bench/report';
import { defaultReportDir, writeReport } from '../../server/src/bench/render';
import { BenchStore } from '../../server/src/bench/store';
import { verifyExperiment } from '../../server/src/bench/verify';
import { BenchError, type ExperimentRow } from '../../server/src/bench/types';
import { Store } from '../../server/src/store';
import { resolveDataDir } from '../../server/src/paths';
import { UsageError, flagInt, flagStr, table, type Args } from './util';

export const BENCH_HELP = `  blackwall versions                                     print the version registry, git commit and provider pin
  blackwall score <record.json>                          score/1 terms, N/A, weights and raw metrics for a record
  blackwall bench create --preset ${PRESETS.filter((p) => p !== 'custom').join('|')} [--name N] [--scenario ID] [--difficulty D] [--opponent O]
        [--arms ${ARMS.join(',')}] [--dev 41-60] [--heldout 9001-9005] [--incident-at 5]
        [--max-wall-ms N --max-requests N --max-tokens N --max-spend-micros N --per-run-requests N --per-run-tokens N]
        [--mock-provider] [--mock-outage] [--memory cold|frozen --snapshot ID --visibility current|sensors|investigation]
        [--org first-contact|generated --org-seed N --size N --template T]
  blackwall bench list | status <id> | stop <id>
  blackwall bench report <id> [--out DIR]                 report.json, results.csv, summary.html (default reports/generated/<id>/) and a console summary
  blackwall bench verify <id> [--sample N]                re-hash and replay stored records; exit 1 on any mismatch
  blackwall bench run <id> [--trial N] [--retry-failed] [--max-wall-ms N --max-requests N --max-tokens N]   (Ctrl+C pauses safely; run again to resume)
  Env: BLACKWALL_DATA_DIR (sqlite), BLACKWALL_EXPERIMENTS_DIR (record files, default <repo>/experiments)
`;

const dataDir = () => resolveDataDir();

/** "41-60", "41,42,50-52" -> sorted unique list. */
export function parseSeeds(value: string, flag: string): number[] {
  const out = new Set<number>();
  for (const part of value.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw new UsageError(`--${flag} must be seeds like 41-60 or 41,42,50-52`);
    const from = Number(m[1]), to = m[2] === undefined ? from : Number(m[2]);
    if (to < from || to - from > 5000) throw new UsageError(`--${flag} has an invalid range "${part}"`);
    for (let s = from; s <= to; s++) out.add(s);
  }
  return [...out].sort((x, y) => x - y);
}

function pick<T extends string>(a: Args, name: string, options: readonly T[]): T | undefined {
  const v = flagStr(a, name);
  if (v === undefined) return undefined;
  const hit = options.find((o) => o === v);
  if (!hit) throw new UsageError(`--${name} must be one of ${options.join('|')}`);
  return hit;
}

function orgOverride(a: Args): PresetOverrides['org'] {
  const kind = flagStr(a, 'org');
  if (kind === undefined || kind === 'first-contact') return undefined;
  if (kind !== 'generated') throw new UsageError('--org must be first-contact or generated');
  const size = flagInt(a, 'size', 50);
  if (size < ORG_MIN_SIZE || size > ORG_MAX_SIZE) throw new UsageError(`--size must be ${ORG_MIN_SIZE}..${ORG_MAX_SIZE}`);
  const template = flagStr(a, 'template') ?? 'finance';
  if (!(ORG_TEMPLATES as readonly string[]).includes(template)) throw new UsageError(`--template must be one of ${ORG_TEMPLATES.join('|')}`);
  return { kind: 'generated', seed: flagInt(a, 'org-seed', 1), size, template: template as OrgTemplate };
}

function budgetFlags(a: Args): Partial<Record<'maxWallMs' | 'maxRequests' | 'maxTokens' | 'maxSpendMicros', number>> {
  const out: Partial<Record<'maxWallMs' | 'maxRequests' | 'maxTokens' | 'maxSpendMicros', number>> = {};
  const map = { 'max-wall-ms': 'maxWallMs', 'max-requests': 'maxRequests', 'max-tokens': 'maxTokens', 'max-spend-micros': 'maxSpendMicros' } as const;
  for (const [flag, key] of Object.entries(map) as [keyof typeof map, (typeof map)[keyof typeof map]][]) if (a.flags.has(flag)) out[key] = flagInt(a, flag, 0);
  return out;
}

function overridesFrom(a: Args): PresetOverrides {
  const o: PresetOverrides = {};
  const name = flagStr(a, 'name');
  if (name) o.name = name;
  const scenario = pick(a, 'scenario', SCENARIO_IDS);
  if (scenario) o.scenario = scenario;
  const difficulty = pick(a, 'difficulty', DIFFICULTIES);
  if (difficulty) o.difficulty = difficulty;
  const opponent = pick(a, 'opponent', ['scripted', 'random', 'adaptive', 'model'] as const);
  if (opponent) o.opponent = opponent;
  const org = orgOverride(a);
  if (org) o.org = org;
  if (a.flags.has('incident-at')) o.incidentAt = flagInt(a, 'incident-at', 5);
  const arms = flagStr(a, 'arms');
  if (arms) o.arms = arms.split(',').map((s) => s.trim()).filter(Boolean);
  const dev = flagStr(a, 'dev');
  if (dev !== undefined) o.dev = parseSeeds(dev, 'dev');
  const heldout = flagStr(a, 'heldout');
  if (heldout !== undefined) o.heldout = parseSeeds(heldout, 'heldout');
  const budgets = budgetFlags(a);
  if (Object.keys(budgets).length) o.budgets = budgets;
  const perRun: NonNullable<PresetOverrides['perRun']> = {};
  if (a.flags.has('per-run-requests')) perRun.maxRequests = flagInt(a, 'per-run-requests', 160);
  if (a.flags.has('per-run-tokens')) perRun.maxTokens = flagInt(a, 'per-run-tokens', 500_000);
  if (Object.keys(perRun).length) o.perRun = perRun;
  if (a.flags.has('mock-provider')) o.mock = true;
  if (a.flags.has('mock-outage')) o.mockOutage = true;
  const memory = pick(a, 'memory', ['cold', 'frozen'] as const);
  if (memory) o.memory = memory;
  const visibility = pick(a, 'visibility', ['current', 'sensors', 'investigation'] as const);
  if (visibility) o.visibility = visibility;
  const snapshot = flagStr(a, 'snapshot');
  if (snapshot) o.snapshot = snapshot;
  return o;
}

export function cmdVersions(): number {
  const registry = currentRegistry();
  console.log('version registry');
  console.log(table(['component', 'version'], Object.entries(registry)));
  console.log(`git commit: ${gitCommit()}`);
  const p = providerPin({ arms: ['model'], provider: { mock: false, mockOutage: false } });
  console.log(`provider pin (configured local model, no secrets): ${p ? `${p.model}  temperature ${p.temperature}  maxTokens ${p.maxTokens}` : 'none configured'}`);
  return 0;
}

export async function cmdScore(a: Args): Promise<number> {
  const file = a.positional[0];
  if (!file) throw new UsageError('score needs a record file');
  const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
  const r = await scoreRecord(record);
  console.log(`score/1 for ${file} (seed ${record.seed}, defender ${record.defender.kind}, source ${record.defender.source})`);
  if (record.sandbox) console.log('Sandbox run: player-controlled opposition');
  console.log(table(['term', 'weight', 'effective', 'value', 'numerator / denominator', 'note'], r.terms.map((t) => [
    t.id, t.weight, t.applicable ? t.effectiveWeight.toFixed(1) : 'N/A', t.applicable && t.value !== null ? t.value.toFixed(3) : 'N/A',
    t.numerator === null ? '-' : `${round(t.numerator)} / ${t.denominator === null ? '-' : round(t.denominator)}`, t.note,
  ])));
  console.log(`\nscore: ${r.score === null ? 'N/A (no applicable term)' : r.score.toFixed(1)} / 100   (${r.censoredFailures} censored failure(s))`);
  if (!record.sandbox) console.log(`comparison signature: ${r.signature.slice(0, 80)}`);
  const raw = r.raw;
  console.log(`raw: harm ${round(raw.harm)} (baseline ${round(raw.baselineHarm)}), compromised asset-ticks ${raw.metrics.compromisedAssetTicks} (baseline ${raw.baselineCompromisedAssetTicks}), false positives ${raw.falsePositiveActions}, disruption job-ticks ${raw.disruptionJobTicks}`);
  console.log(`     coverage ${raw.inferenceCoverage === null ? 'n/a' : raw.inferenceCoverage.toFixed(2)}, latency p50/p95 ${raw.latencyP50Ms ?? '-'}/${raw.latencyP95Ms ?? '-'} ms, requests ${raw.requests}, tokens ${raw.promptTokens}/${raw.completionTokens}, containment delay ${raw.containmentDelay ?? 'n/a'}`);
  if (r.failedPredictions.length) console.log(`failed predictions: ${r.failedPredictions.map((f) => `t${f.tick} ${f.action} ${f.targetId}`).join('; ')}`);
  console.log(`definition: ${SCORE_DEFINITION.version}; fictional simulation, no real-world security guarantee`);
  return 0;
}
const round = (n: number) => Math.round(n * 100) / 100;

function progressLine(e: BenchProgress): string | undefined {
  switch (e.type) {
    case 'start': return `experiment ${e.experimentId}: ${e.pending} of ${e.total} jobs pending`;
    case 'job-done': return `  [${e.finished}/${e.total}] ${e.split} seed ${e.seed} ${e.arm.padEnd(13)} ${e.status.padEnd(7)} score ${e.score === null ? 'N/A' : e.score.toFixed(1)} ${e.wallMs} ms${e.reason ? ` | ${e.reason}` : ''}`;
    case 'job-failed': return `  FAILED ${e.split} seed ${e.seed} ${e.arm}: ${e.error}`;
    case 'job-aborted': return `  interrupted ${e.split} seed ${e.seed} ${e.arm} (returned to pending)`;
    case 'end': return `status: ${e.status}`;
    default: return undefined;
  }
}

function describe(e: ExperimentRow, counts: Record<string, number>): string {
  const b = e.budgets, c = e.counters;
  return [
    `${e.id}  ${e.name}  [${e.preset}]  status ${e.status}${e.stopRequested ? ' (stop requested)' : ''}`,
    `  jobs: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join('  ')}`,
    `  used: wall ${c.wallMs}/${b.maxWallMs} ms  requests ${c.requests}/${b.maxRequests}  tokens ${c.tokens}/${b.maxTokens}  spend ${c.spendMicros}/${b.maxSpendMicros} micros`,
    `  spec: arms ${e.spec.arms.join(',')}  dev ${e.spec.splits.dev.length} seeds  heldout ${e.spec.splits.heldout.length} seeds  pairing ${e.spec.pairing}  scenario ${e.spec.scenario ?? 'first-contact (legacy)'}  provider ${e.spec.provider.mock ? 'MOCK' : 'configured local'}`,
    `  lease: ${e.leaseOwner ? `${e.leaseOwner} (heartbeat ${e.leaseHeartbeat})` : 'none'}`,
    `  versions: git ${e.versions.gitCommit.slice(0, 12)}  engine ${e.versions.registry.engine}  ${e.versions.registry.score}  ${e.versions.provider ? `model ${e.versions.provider.model}` : 'no live model'}`,
  ].join('\n');
}

export async function cmdBench(a: Args): Promise<number> {
  if (['sandbox', 'plays', 'with-computer'].some((flag) => a.flags.has(flag))) throw new UsageError('bench does not accept sandbox runs');
  const [action, id] = a.positional;
  if (!action) throw new UsageError('bench needs create, list, status, run or stop');
  const store = new Store(dataDir());
  const bench = new BenchStore(store);
  try {
    if (action === 'create') {
      const preset = pick(a, 'preset', PRESETS.filter((p) => p !== 'custom') as readonly Preset[]);
      if (!preset) throw new UsageError(`bench create needs --preset ${PRESETS.filter((p) => p !== 'custom').join('|')}`);
      const spec = buildSpecOrUsage(preset, overridesFrom(a));
      const exp = bench.create({ name: spec.name, spec, versions: pinVersions(spec) });
      console.log(exp.id);
      console.log(`created ${spec.name} [${preset}]: ${bench.jobs(exp.id).length} jobs (${spec.splits.dev.length} dev + ${spec.splits.heldout.length} heldout seeds, baseline + arms ${spec.arms.join(',')}), pairing ${spec.pairing}${spec.provider.mock ? ', MOCK provider (not live inference)' : ''}`);
      console.log(`next: npm run blackwall -- bench run ${exp.id} [--trial 2]`);
      return 0;
    }
    if (action === 'list') {
      const rows = bench.list();
      console.log(rows.length ? table(['id', 'name', 'preset', 'status', 'done/total', 'created'], rows.map((e) => {
        const c = bench.counts(e.id);
        const total = Object.values(c).reduce((s, n) => s + n, 0);
        return [e.id, e.name, e.preset, e.status, `${c.done + c.invalid + c.failed}/${total}`, e.createdAt.slice(0, 19)];
      })) : '(no experiments)');
      return 0;
    }
    if (!id) throw new UsageError(`bench ${action} needs an experiment id`);
    if (action === 'status') {
      console.log(describe(bench.require(id), bench.counts(id)));
      return 0;
    }
    if (action === 'stop') {
      const exp = bench.require(id);
      bench.requestStop(id);
      console.log(`stop requested for ${id} (status ${exp.status}); a running runner stops at the next safe point.`);
      return 0;
    }
    if (action === 'run') {
      const runner = new BenchRunner(bench);
      const controller = new AbortController();
      const onSignal = () => { console.log('\ninterrupt received: stopping safely, the in-flight job returns to pending'); controller.abort(); };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      const budgets = budgetFlags(a);
      const summary = await runner.run(id, {
        signal: controller.signal, ...(a.flags.has('trial') ? { trial: flagInt(a, 'trial', 0) } : {}),
        ...(Object.keys(budgets).length ? { budgets } : {}), retryFailed: a.flags.has('retry-failed'),
        onProgress: (e) => { const line = progressLine(e); if (line) console.log(line); },
      });
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      console.log(describe(bench.require(id), summary.counts));
      return summary.status === 'failed' ? 1 : 0;
    }
    if (action === 'report') {
      const exp = bench.require(id);
      const report = buildReport(bench, id, { history: bench.list().filter((x) => x.preset === exp.preset) });
      const paths = writeReport(flagStr(a, 'out') ?? defaultReportDir(id), report);
      console.log(consoleSummary(report));
      console.log(`\nreport.json  ${paths.json}\nresults.csv  ${paths.csv}\nsummary.html ${paths.html}`);
      return 0;
    }
    if (action === 'verify') {
      const sample = a.flags.has('sample') ? flagInt(a, 'sample', 0) : undefined;
      const v = await verifyExperiment(bench, id, sample ? { sample } : {});
      for (const r of v.results.filter((x) => !x.ok)) console.log(`MISMATCH ${r.split} seed ${r.seed} ${r.arm}: ${r.error ?? 'unknown'}`);
      console.log(`verify ${id}: checked ${v.checked} of ${v.total} stored records, ok ${v.ok}, mismatches ${v.mismatches}`);
      return v.mismatches === 0 ? 0 : 1;
    }
    throw new UsageError(`unknown bench command "${action}"`);
  } catch (e) {
    if (e instanceof BenchError) throw new UsageError(e.message);
    throw e;
  } finally {
    store.close();
  }
}

function buildSpecOrUsage(preset: Preset, o: PresetOverrides) {
  try { return buildSpec(preset, o); } catch (e) { if (e instanceof BenchError) throw new UsageError(e.message); throw e; }
}
