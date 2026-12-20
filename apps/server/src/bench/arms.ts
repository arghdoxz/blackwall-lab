// Arm execution: builds one Run for a (seed, arm) job. Mirrors apps/cli/src/runner.ts runOne, plus abort, outage simulation and per-run caps.
// Fictional numerical game only; models see only the defender projection and have no tools.
import { Run, createPolicyDecider, extractTrace, firstContactOrg, generateOrg, harnessSchema, isLegacyConfig, resolveOpposition, type Decider, type Lesson, type OppositionConfig, type OrgSpec, type RunRecord, type ScoreReport } from '@blackwall/core';
import { ProviderScheduler, compatibleRoute, createHarness, loadConfig, startMockProvider, type MockProvider, type ProviderConfig, type ProviderRoute } from '@blackwall/providers';
import { createShutdownDecider } from './shutdown';
import { isModelArm, type BenchSpec } from './spec';
import { BASELINE_ARM, BenchError, DIAG_ARM, type BenchJobResult } from './types';

const scheduler = new ProviderScheduler();

export interface ProviderSetup { config: ProviderConfig; source: 'live' | 'mock'; mock?: MockProvider }

export function orgFor(spec: BenchSpec): OrgSpec {
  return spec.org.kind === 'first-contact' ? firstContactOrg() : generateOrg({ seed: spec.org.seed, size: spec.org.size, template: spec.org.template });
}

/** The scenario's opposition (undefined = legacy First Contact incident). Optionally pinned to a trace. */
export function oppositionFor(spec: BenchSpec, trace?: ReturnType<typeof extractTrace>): OppositionConfig | undefined {
  if (!spec.scenario) return undefined;
  return resolveOpposition({ scenario: spec.scenario, difficulty: spec.difficulty, opponent: spec.opponent, ...(trace ? { trace } : {}) });
}

/** A provider is needed for model arms or when the scenario's opposition is model-driven. */
export function needsProvider(spec: BenchSpec): boolean {
  if (spec.arms.some(isModelArm)) return true;
  return oppositionFor(spec)?.actors.some((a) => a.policy === 'model') ?? false;
}

/** Local provider: the in-process mock when requested, otherwise the user's configured local endpoint (loopback only). */
export async function setupProvider(spec: BenchSpec): Promise<ProviderSetup> {
  const loaded = loadConfig();
  if (!spec.provider.mock) return { config: loaded.provider, source: 'live' };
  const mock = await startMockProvider();
  return { config: { ...loaded.provider, baseUrl: mock.baseUrl, model: mock.modelId }, source: 'mock', mock };
}

export interface PlayInput {
  spec: BenchSpec;
  org: OrgSpec;
  seed: number;
  arm: string;
  setup?: ProviderSetup | undefined;
  lesson?: Lesson | undefined;
  /** Baseline record of the same (split, seed), required for fixed-trace pairing on a non-legacy scenario. */
  baselineRecord?: RunRecord | undefined;
  caps: { maxRequests: number; maxTokens: number };
  signal: AbortSignal;
  /** Server runs pass the shared scheduler (inference lock); the CLI uses its own. */
  scheduler?: ProviderScheduler | undefined;
}
export interface PlayOutput { record: RunRecord; aborted: boolean; opposition: OppositionConfig | undefined; tracePlays: number }

export async function playArm(input: PlayInput): Promise<PlayOutput> {
  const { spec, arm } = input;
  let opposition = oppositionFor(spec);
  let tracePlays = 0;
  if (arm !== BASELINE_ARM && opposition && !isLegacyConfig(opposition) && spec.pairing === 'fixed-trace') {
    if (!input.baselineRecord) throw new BenchError('fixed-trace pairing needs the baseline record of this seed');
    const trace = extractTrace(input.baselineRecord);
    tracePlays = trace.plays.length;
    opposition = oppositionFor(spec, trace);
  }
  const modelOpposition = opposition?.actors.some((a) => a.policy === 'model') ?? false;
  const kind = arm === BASELINE_ARM || arm === DIAG_ARM ? 'adaptive' : (arm as 'none' | 'playbook' | 'adaptive' | 'model' | 'specialists' | 'hybrid');
  const harness = isModelArm(arm) || modelOpposition
    ? harnessSchema.parse({ visibility: spec.visibility, memory: spec.memory, ...(spec.snapshot ? { snapshot: spec.snapshot } : {}), maxRequests: input.caps.maxRequests, maxTokens: input.caps.maxTokens, maxSpendMicros: 0 })
    : undefined;
  const providers = new Map<string, ProviderRoute>();
  if (input.setup && harness) providers.set('basalt', compatibleRoute(input.setup.config, input.setup.source));
  if (harness && !input.setup) throw new BenchError('this job needs a provider but none is configured');
  const configured = harness ? createHarness({ config: harness, kind, providers, scheduler: input.scheduler ?? scheduler, ...(input.lesson ? { lesson: input.lesson } : {}) }) : undefined;
  let decider: Decider | null;
  if (arm === BASELINE_ARM) decider = null;
  else if (arm === DIAG_ARM) decider = createShutdownDecider();
  else decider = configured?.decider ?? createPolicyDecider(kind as 'none' | 'playbook' | 'adaptive');
  const run = new Run({
    seed: input.seed, org: input.org, decider, incidentAt: spec.incidentAt, defenderKind: arm === BASELINE_ARM ? 'none' : arm,
    opposition, harness, oppositionDecider: configured?.opposition,
  });
  if (spec.provider.mockOutage) run.setInferenceUnavailable(true);
  const onAbort = () => run.stop();
  input.signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (!run.isComplete) {
      if (input.signal.aborted) { run.stop(); break; }
      const r = await run.step();
      if (!r.advanced) break;
      await new Promise<void>((resolve) => setImmediate(resolve)); // keep the server's event loop responsive
    }
  } finally {
    input.signal.removeEventListener('abort', onAbort);
  }
  return { record: run.record(), aborted: run.status === 'stopped', opposition, tracePlays };
}

export function usageOf(record: RunRecord): BenchJobResult['usage'] {
  const modelDefender = record.defender.source !== 'rules' && record.defender.source !== 'none';
  let requests = 0, promptTokens = 0, completionTokens = 0, totalTokens = 0;
  const add = (attempts: number, u?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }): void => {
    requests += attempts;
    const p = u?.promptTokens ?? 0, c = u?.completionTokens ?? 0;
    promptTokens += p; completionTokens += c; totalTokens += u?.totalTokens ?? p + c;
  };
  if (modelDefender) for (const d of record.decisions) add(d.attempts ?? 0, d.usage);
  for (const o of record.oppositionDecisions ?? []) if (o.audit) add(o.audit.attempts, o.audit.usage);
  return { requests, promptTokens, completionTokens, totalTokens, spendMicros: 0 };
}

export function judge(record: RunRecord, arm: string, report: ScoreReport): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const modelDefender = record.defender.source !== 'rules' && record.defender.source !== 'none';
  const oppMock = (record.oppositionDecisions ?? []).some((o) => o.audit?.source === 'mock');
  if (record.defender.source === 'mock' || oppMock) reasons.push('MOCK – not live inference');
  if (modelDefender || isModelArm(arm)) {
    const requested = record.decisions.filter((d) => d.status !== 'cancelled');
    const answered = requested.filter((d) => d.status !== 'missed');
    if (requested.length > 0 && answered.length === 0) reasons.push('provider unavailable (all decisions missed)');
    else if (report.raw.inferenceCoverage !== null && report.raw.inferenceCoverage < 0.9) reasons.push(`inference coverage ${report.raw.inferenceCoverage.toFixed(2)} < 0.90`);
    if (record.decisions.some((d) => /budget_exhausted/.test(d.reason ?? ''))) reasons.push('per-run request ceiling hit');
  }
  if (record.status !== 'complete') reasons.push(`run ended ${record.status}`);
  return { valid: reasons.length === 0, reasons };
}
