// Experiment spec (zod), presets and job planning.
import { z } from 'zod';
import { DIFFICULTIES, HOLDOUT_SEEDS, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES, PROPOSAL_SEEDS, SCENARIO_IDS, SCENARIOS, TRAINING_SEEDS } from '@blackwall/core';
import { BASELINE_ARM, BenchError, type Budgets, type Split } from './types';

export const ARMS = ['none', 'playbook', 'adaptive', 'model', 'specialists', 'hybrid', 'diag-shutdown'] as const;
export type Arm = (typeof ARMS)[number];
export const MODEL_ARMS: readonly string[] = ['model', 'specialists', 'hybrid'];
export const isModelArm = (arm: string): boolean => MODEL_ARMS.includes(arm);
export const PRESETS = ['baseline-20', 'scenario-sweep', 'trial', 'model-smoke', 'model-heldout', 'custom'] as const;
export type Preset = (typeof PRESETS)[number];
export const MAX_JOBS = 2000;
export const LESSON_SEEDS: readonly number[] = [...PROPOSAL_SEEDS, ...TRAINING_SEEDS, ...HOLDOUT_SEEDS];

const seed = z.number().int().min(0).max(0xffffffff);
const seeds = z.array(seed).max(MAX_JOBS);
export const DEFAULT_BUDGETS: Budgets = { maxWallMs: 6 * 3_600_000, maxRequests: 200_000, maxTokens: 100_000_000, maxSpendMicros: 0 };

const orgSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('first-contact') }),
  z.strictObject({ kind: z.literal('generated'), seed, size: z.number().int().min(ORG_MIN_SIZE).max(ORG_MAX_SIZE), template: z.enum(ORG_TEMPLATES) }),
]);

const budgetsSchema = z.strictObject({
  maxWallMs: z.number().int().min(1).max(30 * 86_400_000).default(DEFAULT_BUDGETS.maxWallMs),
  maxRequests: z.number().int().min(0).max(10_000_000).default(DEFAULT_BUDGETS.maxRequests),
  maxTokens: z.number().int().min(0).max(10_000_000_000).default(DEFAULT_BUDGETS.maxTokens),
  maxSpendMicros: z.number().int().min(0).max(1_000_000_000).default(DEFAULT_BUDGETS.maxSpendMicros),
});

export const benchSpecSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  preset: z.enum(PRESETS).default('custom'),
  org: orgSchema.default({ kind: 'first-contact' }),
  scenario: z.enum(SCENARIO_IDS).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  opponent: z.enum(['scripted', 'random', 'adaptive', 'model']).optional(),
  incidentAt: z.number().int().min(0).max(40).default(5),
  arms: z.array(z.enum(ARMS)).min(1).max(ARMS.length),
  splits: z.strictObject({ dev: seeds.default([]), heldout: seeds.default([]) }).default({ dev: [], heldout: [] }),
  pairing: z.enum(['fixed-trace', 'interactive']).optional(),
  /** Learning and ablation memory are rejected; debug visibility is rejected. */
  memory: z.enum(['cold', 'frozen']).default('cold'),
  visibility: z.enum(['current', 'sensors', 'investigation']).default('sensors'),
  snapshot: z.string().regex(/^[a-f0-9]{24}$/).optional(),
  provider: z.strictObject({ mock: z.boolean().default(false), mockOutage: z.boolean().default(false) }).default({ mock: false, mockOutage: false }),
  budgets: budgetsSchema.default(DEFAULT_BUDGETS),
  perRun: z.strictObject({ maxRequests: z.number().int().min(1).max(5000).default(160), maxTokens: z.number().int().min(256).max(10_000_000).default(500_000) }).default({ maxRequests: 160, maxTokens: 500_000 }),
}).superRefine((s, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const dup = (list: number[]) => new Set(list).size !== list.length;
  if (dup(s.splits.dev)) issue(['splits', 'dev'], 'duplicate dev seed');
  if (dup(s.splits.heldout)) issue(['splits', 'heldout'], 'duplicate heldout seed');
  const dev = new Set(s.splits.dev);
  const overlap = s.splits.heldout.filter((x) => dev.has(x));
  if (overlap.length) issue(['splits', 'heldout'], `heldout seeds overlap dev seeds: ${overlap.join(',')}`);
  const lesson = s.splits.heldout.filter((x) => LESSON_SEEDS.includes(x));
  if (lesson.length) issue(['splits', 'heldout'], `heldout seeds overlap lesson proposal/training/validation seeds: ${lesson.join(',')}`);
  if (dup(s.arms as unknown as number[])) issue(['arms'], 'duplicate arm');
  const seedsTotal = s.splits.dev.length + s.splits.heldout.length;
  if (seedsTotal === 0) issue(['splits'], 'at least one seed is required');
  if (seedsTotal * (1 + s.arms.length) > MAX_JOBS) issue(['splits'], `too many jobs: ${seedsTotal * (1 + s.arms.length)} > ${MAX_JOBS}`);
  const needsModel = s.arms.some(isModelArm) || s.opponent === 'model' || (s.scenario ? SCENARIOS[s.scenario].actors.some((a) => a.policy === 'model') : false);
  if (needsModel && (s.memory === 'frozen') !== Boolean(s.snapshot)) issue(['snapshot'], 'frozen memory requires a lesson snapshot id (and a snapshot requires frozen memory)');
  if (!needsModel && s.snapshot) issue(['snapshot'], 'snapshot applies only to model arms');
  if (s.visibility === 'current' && s.memory !== 'cold') issue(['memory'], 'current-only visibility uses cold memory');
  if (!s.scenario && (s.difficulty || s.opponent)) issue(['scenario'], 'difficulty and opponent require a scenario');
  if (s.provider.mockOutage && !s.provider.mock) issue(['provider', 'mockOutage'], 'mockOutage requires the mock provider');
});

export type BenchSpec = Omit<z.infer<typeof benchSpecSchema>, 'pairing'> & { pairing: 'fixed-trace' | 'interactive' };

/** Interactive when an actor adapts to the defender (adaptive or model policy); otherwise fixed-trace (paired on the baseline's plays). */
export function derivePairing(s: { scenario?: string | undefined; opponent?: string | undefined }): 'fixed-trace' | 'interactive' {
  if (s.opponent === 'adaptive' || s.opponent === 'model') return 'interactive';
  if (s.opponent) return 'fixed-trace';
  if (s.scenario && SCENARIOS[s.scenario as keyof typeof SCENARIOS].actors.some((a) => a.policy === 'adaptive' || a.policy === 'model')) return 'interactive';
  return 'fixed-trace';
}

export function parseSpec(raw: unknown): BenchSpec {
  const parsed = benchSpecSchema.safeParse(raw);
  if (!parsed.success) throw new BenchError(`invalid experiment spec: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  return { ...parsed.data, pairing: parsed.data.pairing ?? derivePairing(parsed.data) };
}

export const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export interface PresetOverrides {
  name?: string;
  scenario?: BenchSpec['scenario'];
  difficulty?: BenchSpec['difficulty'];
  opponent?: BenchSpec['opponent'];
  org?: BenchSpec['org'];
  incidentAt?: number;
  arms?: string[];
  dev?: number[];
  heldout?: number[];
  budgets?: Partial<Budgets>;
  perRun?: Partial<BenchSpec['perRun']>;
  mock?: boolean;
  mockOutage?: boolean;
  memory?: 'cold' | 'frozen';
  visibility?: BenchSpec['visibility'];
  snapshot?: string;
}

const RULES_ARMS = ['none', 'playbook', 'adaptive', 'diag-shutdown'];

/** Preset -> raw spec input (before validation); overrides win. */
export function presetInput(preset: Preset, o: PresetOverrides = {}): Record<string, unknown> {
  const base: Record<string, unknown> = { preset };
  let arms: string[] = RULES_ARMS;
  let dev: number[] = [];
  let heldout: number[] = [];
  let budgets: Partial<Budgets> = {};
  let perRun: Partial<BenchSpec['perRun']> = {};
  let memory: 'cold' | 'frozen' = 'cold';
  switch (preset) {
    case 'baseline-20': dev = range(41, 60); heldout = range(9001, 9005); break;
    case 'scenario-sweep':
      if (!o.scenario) throw new BenchError('preset scenario-sweep needs a scenario');
      dev = range(41, 60); break;
    case 'trial': dev = [41, 42]; arms = ['none', 'playbook', 'adaptive']; break;
    case 'model-smoke': dev = [42]; arms = ['adaptive', 'model']; perRun = { maxRequests: 2 }; budgets = { maxRequests: 4 }; break;
    case 'model-heldout': heldout = range(9001, 9005); arms = ['playbook', 'adaptive', 'model']; memory = 'frozen'; break;
    case 'custom': break;
  }
  return {
    ...base,
    name: o.name ?? `${preset} ${o.scenario ?? 'first-contact'}`,
    ...(o.org ? { org: o.org } : {}),
    ...(o.scenario ? { scenario: o.scenario } : {}),
    ...(o.difficulty ? { difficulty: o.difficulty } : {}),
    ...(o.opponent ? { opponent: o.opponent } : {}),
    ...(o.incidentAt !== undefined ? { incidentAt: o.incidentAt } : {}),
    arms: o.arms ?? arms,
    splits: { dev: o.dev ?? dev, heldout: o.heldout ?? heldout },
    memory: o.memory ?? memory,
    ...(o.visibility ? { visibility: o.visibility } : {}),
    ...(o.snapshot ? { snapshot: o.snapshot } : {}),
    provider: { mock: o.mock ?? false, mockOutage: o.mockOutage ?? false },
    budgets: { ...DEFAULT_BUDGETS, ...budgets, ...o.budgets },
    perRun: { maxRequests: 160, maxTokens: 500_000, ...perRun, ...o.perRun },
  };
}

export function buildSpec(preset: Preset, overrides: PresetOverrides = {}): BenchSpec {
  return parseSpec(presetInput(preset, overrides));
}

export interface PlannedJob { split: Split; seed: number; arm: string; ord: number }

/** For each (split, seed): baseline first, then the arms in spec order. Dev before heldout, seeds ascending. */
export function planJobs(spec: BenchSpec): PlannedJob[] {
  const jobs: PlannedJob[] = [];
  let ord = 0;
  for (const split of ['dev', 'heldout'] as const) {
    for (const seedValue of [...spec.splits[split]].sort((a, b) => a - b)) {
      for (const arm of [BASELINE_ARM, ...spec.arms]) jobs.push({ split, seed: seedValue, arm, ord: ord++ });
    }
  }
  return jobs;
}
