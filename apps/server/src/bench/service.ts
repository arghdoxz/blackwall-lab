// In-process research bench for the server: creates experiments, runs one BenchRunner per experiment in the background and
// serves reports. Nothing starts or resumes by itself; only an explicit start request does. Fictional numerical game only.
import { hostname } from 'node:os';
import { z } from 'zod';
import { DIFFICULTIES, SCENARIO_IDS, type BaselineCache, type RunRecord, type ScoreReport, scoreRecord } from '@blackwall/core';
import type { ProviderScheduler } from '@blackwall/providers';
import { BenchRunner, type BenchProgress } from './queue';
import { pinVersions } from './pin';
import { buildReport, type BenchReport } from './report';
import { toCsv, toHtml } from './render';
import { ARMS, DEFAULT_BUDGETS, PRESETS, buildSpec, presetInput, range, type Preset, type PresetOverrides } from './spec';
import { BenchStore } from './store';
import { BenchError, type ExperimentRow } from './types';
import type { Store } from '../store';

export class BenchHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string) {
    super(message ?? code);
  }
}

const seedRange = z.strictObject({ from: z.number().int().min(0).max(0xffffffff), to: z.number().int().min(0).max(0xffffffff) })
  .refine((r) => r.to >= r.from && r.to - r.from < 200, 'range must satisfy from <= to and cover at most 200 seeds');
const budgetPatch = z.strictObject({
  maxWallMs: z.number().int().min(1).max(30 * 86_400_000).optional(),
  maxRequests: z.number().int().min(0).max(10_000_000).optional(),
  maxTokens: z.number().int().min(0).max(10_000_000_000).optional(),
  maxSpendMicros: z.number().int().min(0).max(1_000_000_000).optional(),
});
export const createExperimentBody = z.strictObject({
  preset: z.enum(PRESETS),
  name: z.string().trim().min(1).max(80).optional(),
  scenario: z.enum(SCENARIO_IDS).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  opponent: z.enum(['scripted', 'random', 'adaptive', 'model']).optional(),
  arms: z.array(z.enum(ARMS)).min(1).max(ARMS.length).optional(),
  dev: seedRange.nullable().optional(),
  heldout: seedRange.nullable().optional(),
  budgets: budgetPatch.optional(),
  mockProvider: z.boolean().optional(),
  mockOutage: z.boolean().optional(),
});
export const startExperimentBody = z.strictObject({ trial: z.number().int().min(1).max(50).optional(), budgets: budgetPatch.optional() });

const PRESET_NOTES: Record<Preset, string> = {
  'baseline-20': 'Rules arms (none, playbook, adaptive) plus the shutdown diagnostic on 20 dev seeds and 5 held-out seeds.',
  'scenario-sweep': 'Rules arms across 20 dev seeds of one opposition scenario (choose a scenario).',
  trial: 'Quick rules-only trial: seeds 41 and 42, three arms. A good first check that the bench works.',
  'model-smoke': 'Tiny model check: seed 42, adaptive vs model, at most 4 provider requests. Use the mock provider to test the plumbing.',
  'model-heldout': 'Model arms on held-out seeds with frozen memory (needs a lesson snapshot; not creatable from this page).',
  custom: 'Choose arms and seed ranges yourself.',
};

export interface PresetInfo { preset: Preset; description: string; arms: string[]; dev: number[]; heldout: number[]; jobs: number; needsScenario: boolean; modelArms: boolean }

export function presetCatalogue(): PresetInfo[] {
  return PRESETS.map((preset) => {
    let input: Record<string, unknown>;
    try { input = presetInput(preset, preset === 'scenario-sweep' ? { scenario: SCENARIO_IDS[0] } : {}); } catch { input = presetInput('custom'); }
    const arms = input.arms as string[];
    const splits = input.splits as { dev: number[]; heldout: number[] };
    return {
      preset, description: PRESET_NOTES[preset], arms, dev: seedSummary(splits.dev), heldout: seedSummary(splits.heldout),
      jobs: (splits.dev.length + splits.heldout.length) * (1 + arms.length), needsScenario: preset === 'scenario-sweep',
      modelArms: arms.some((a) => ['model', 'specialists', 'hybrid'].includes(a)),
    };
  });
}
/** Seed lists are summarised as [first, last, count] ranges to keep the response small. */
function seedSummary(seeds: number[]): number[] {
  return seeds.length ? [seeds[0]!, seeds[seeds.length - 1]!, seeds.length] : [];
}

export interface ExperimentSummary {
  id: string; name: string; preset: string; status: string; createdAt: string; updatedAt: string;
  counts: Record<string, number>; total: number; done: number; counters: ExperimentRow['counters']; budgets: ExperimentRow['budgets'];
  stopRequested: boolean; active: 'here' | 'elsewhere' | null; mock: boolean; pairing: string; arms: string[];
  seeds: { dev: number; heldout: number }; lastError: string | null; progress: ProgressNote | null;
}
interface ProgressNote { trial: number | null; startedAt: string; current: { split: string; seed: number; arm: string } | null; finished: number; total: number }

interface Active { ac: AbortController; promise: Promise<void>; note: ProgressNote }

export class BenchService {
  readonly bench: BenchStore;
  private readonly runner: BenchRunner;
  private readonly active = new Map<string, Active>();
  private readonly errors = new Map<string, string>();
  private readonly baselineCache: BaselineCache = new Map();
  private closing = false;

  constructor(store: Store, scheduler: ProviderScheduler) {
    this.bench = new BenchStore(store);
    this.runner = new BenchRunner(this.bench, { scheduler });
  }

  presets(): { presets: PresetInfo[]; arms: readonly string[]; defaults: { budgets: typeof DEFAULT_BUDGETS }; scenarios: readonly string[] } {
    return { presets: presetCatalogue(), arms: ARMS, defaults: { budgets: DEFAULT_BUDGETS }, scenarios: SCENARIO_IDS };
  }

  create(body: z.infer<typeof createExperimentBody>): ExperimentSummary {
    const o: PresetOverrides = {};
    if (body.name) o.name = body.name;
    if (body.scenario) o.scenario = body.scenario;
    if (body.difficulty) o.difficulty = body.difficulty;
    if (body.opponent) o.opponent = body.opponent;
    if (body.arms) o.arms = body.arms;
    if (body.dev !== undefined) o.dev = body.dev ? range(body.dev.from, body.dev.to) : [];
    if (body.heldout !== undefined) o.heldout = body.heldout ? range(body.heldout.from, body.heldout.to) : [];
    if (body.budgets) o.budgets = Object.fromEntries(Object.entries(body.budgets).filter(([, v]) => v !== undefined));
    if (body.mockProvider !== undefined) o.mock = body.mockProvider;
    if (body.mockOutage !== undefined) o.mockOutage = body.mockOutage;
    try {
      const spec = buildSpec(body.preset, o);
      const exp = this.bench.create({ name: spec.name, spec, versions: pinVersions(spec) });
      return this.summary(exp);
    } catch (e) {
      if (e instanceof BenchError) throw new BenchHttpError(400, 'invalid_experiment', e.message.slice(0, 400));
      throw e;
    }
  }

  list(): ExperimentSummary[] {
    return this.bench.list().map((e) => this.summary(e));
  }

  get(id: string): ExperimentRow {
    const e = this.bench.get(id);
    if (!e) throw new BenchHttpError(404, 'experiment_not_found');
    return e;
  }

  detail(id: string): { experiment: ExperimentSummary; report: BenchReport } {
    const e = this.get(id);
    return { experiment: this.summary(e), report: this.report(id) };
  }

  report(id: string): BenchReport {
    const e = this.get(id);
    return buildReport(this.bench, id, { history: this.bench.list().filter((x) => x.preset === e.preset) });
  }
  csv(id: string): string { return toCsv(this.report(id)); }
  html(id: string): string { return toHtml(this.report(id)); }

  /** Starts the experiment in the background. Resolves once the runner has taken the lease (or refused to). */
  async start(id: string, body: z.infer<typeof startExperimentBody>): Promise<ExperimentSummary> {
    if (this.closing) throw new BenchHttpError(409, 'server_closing');
    const e = this.get(id);
    if (this.active.has(id)) throw new BenchHttpError(409, 'already_running', 'this experiment is already running in this server');
    if (e.leaseOwner && this.runner.isLive(e.leaseOwner, e.leaseHeartbeat)) throw new BenchHttpError(409, 'lease_held', 'another process (for example the CLI) is running this experiment');
    if (e.status === 'complete') throw new BenchHttpError(409, 'already_complete', 'this experiment is complete');
    const ac = new AbortController();
    const note: ProgressNote = { trial: body.trial ?? null, startedAt: new Date().toISOString(), current: null, finished: 0, total: 0 };
    this.errors.delete(id);
    const onProgress = (p: BenchProgress): void => {
      if (p.type === 'start') note.total = p.total;
      else if (p.type === 'job-start') note.current = { split: p.split, seed: p.seed, arm: p.arm };
      else if (p.type === 'job-done') { note.finished = p.finished; note.current = null; }
    };
    const run = this.runner.run(id, { signal: ac.signal, onProgress, ...(body.trial !== undefined ? { trial: body.trial } : {}), ...(body.budgets ? { budgets: Object.fromEntries(Object.entries(body.budgets).filter(([, v]) => v !== undefined)) } : {}) });
    const promise = run.then(() => undefined, (error: unknown) => { this.errors.set(id, (error as Error).message ?? String(error)); }).finally(() => { this.active.delete(id); });
    this.active.set(id, { ac, promise, note });
    // Refusals (lease, version drift) reject within the first microtasks, before any job runs.
    await Promise.race([promise, new Promise<void>((resolve) => setImmediate(resolve))]);
    const err = this.errors.get(id);
    if (err && !this.active.has(id)) throw new BenchHttpError(409, /already running/.test(err) ? 'lease_held' : 'start_refused', err.slice(0, 400));
    return this.summary(this.get(id));
  }

  /** In-process runs stop at once (the job in flight returns to pending, status paused). A run in another process gets a stop request. */
  stop(id: string): { mode: 'aborted' | 'requested'; experiment: ExperimentSummary } {
    const e = this.get(id);
    const a = this.active.get(id);
    if (a) {
      a.ac.abort();
      return { mode: 'aborted', experiment: this.summary(e) };
    }
    if (e.leaseOwner && this.runner.isLive(e.leaseOwner, e.leaseHeartbeat)) {
      this.bench.requestStop(id);
      return { mode: 'requested', experiment: this.summary(this.get(id)) };
    }
    throw new BenchHttpError(409, 'not_running');
  }

  async score(record: RunRecord): Promise<ScoreReport> {
    return scoreRecord(record, { cache: this.baselineCache });
  }

  /** Server shutdown: abort every in-process runner and wait for the jobs to return to pending and the leases to release. */
  async shutdown(): Promise<void> {
    this.closing = true;
    for (const a of this.active.values()) a.ac.abort();
    await Promise.race([Promise.allSettled([...this.active.values()].map((a) => a.promise)), new Promise((resolve) => setTimeout(resolve, 8000))]);
  }

  private summary(e: ExperimentRow): ExperimentSummary {
    const counts = this.bench.counts(e.id);
    const total = Object.values(counts).reduce((s, n) => s + n, 0);
    const here = this.active.get(e.id);
    const elsewhere = !here && !!e.leaseOwner && this.runner.isLive(e.leaseOwner, e.leaseHeartbeat) && !e.leaseOwner.startsWith(`${hostname()}:${process.pid}:`);
    return {
      id: e.id, name: e.name, preset: e.preset, status: e.status, createdAt: e.createdAt, updatedAt: e.updatedAt,
      counts, total, done: counts.done + counts.invalid + counts.failed, counters: e.counters, budgets: e.budgets, stopRequested: e.stopRequested,
      active: here ? 'here' : elsewhere ? 'elsewhere' : null, mock: e.spec.provider.mock, pairing: e.spec.pairing, arms: e.spec.arms,
      seeds: { dev: e.spec.splits.dev.length, heldout: e.spec.splits.heldout.length }, lastError: this.errors.get(e.id) ?? null, progress: here?.note ?? null,
    };
  }
}
