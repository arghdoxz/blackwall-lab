import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlayerPlay } from '@blackwall/core';
import { UsageError } from './util';
import { DEFENDERS, Run, createPolicyDecider, harnessSchema, type Decider, type DefenderKind, type HarnessConfig, type Lesson, type OppositionConfig, type OppositionTrace, type OrgSpec, type RunRecord } from '@blackwall/core';
import { OpenAICompatibleProvider, ProviderScheduler, compatibleRoute, createHarness, loadConfig, startMockProvider, type MockProvider, type ProviderConfig, type ProviderRoute } from '@blackwall/providers';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export { DEFENDERS };
export type { DefenderKind };
const scheduler = new ProviderScheduler();
export const needsModel = (kind: DefenderKind) => kind === 'model' || kind === 'specialists' || kind === 'multi-provider' || kind === 'hybrid';

export interface ProviderSetup {
  config: ProviderConfig;
  source: 'live' | 'mock';
  mock?: MockProvider;
  configFile: string;
}

export async function setupProvider(opts: { providerUrl?: string; mock: boolean }): Promise<ProviderSetup> {
  const loaded = loadConfig(opts.providerUrl ? { providerUrl: opts.providerUrl } : {});
  if (!opts.mock) return { config: loaded.provider, source: 'live', configFile: loaded.file };
  const mock = await startMockProvider();
  return { config: { ...loaded.provider, baseUrl: mock.baseUrl, model: mock.modelId }, source: 'mock', mock, configFile: 'MOCK (in-process fake server)' };
}

export function deciderFor(kind: DefenderKind, setup?: ProviderSetup): Decider | null {
  if (kind === 'none') return createPolicyDecider('none');
  if (kind === 'playbook' || kind === 'adaptive') return createPolicyDecider(kind);
  if (!setup) throw new Error('model defender needs a provider setup');
  return new OpenAICompatibleProvider(setup.config, { source: setup.source });
}

export interface RunOutcome {
  kind: DefenderKind;
  run: Run;
  record: RunRecord;
}

export async function runOne(seed: number, kind: DefenderKind, opts: { incidentAt: number; org?: OrgSpec; opposition?: OppositionConfig | undefined; setup?: ProviderSetup; harness?: HarnessConfig | undefined; providers?: ReadonlyMap<string, ProviderRoute>; lesson?: Lesson; playerPlays?: ReadonlyMap<number, readonly PlayerPlay[]>; onProgress?: (msg: string) => void }): Promise<RunOutcome> {
  const harness = opts.harness ?? (kind === 'specialists' || kind === 'multi-provider' || kind === 'hybrid' || opts.opposition?.actors.some((actor) => actor.policy === 'model') ? harnessSchema.parse({}) : undefined);
  const providers = new Map(opts.providers);
  if (opts.setup && harness) {
    const route = compatibleRoute(opts.setup.config, opts.setup.source);
    providers.set('basalt', route);
    if (opts.setup.source === 'mock') for (const id of Object.values(harness.routes)) if (id) providers.set(id, route);
  }
  const configured = harness ? createHarness({ config: harness, kind, providers, scheduler, ...(opts.lesson ? { lesson: opts.lesson } : {}) }) : undefined;
  const decider = configured?.decider ?? deciderFor(kind, opts.setup);
  const run = new Run({ seed, ...(opts.org ? { org: opts.org } : {}), decider, incidentAt: opts.incidentAt, defenderKind: kind, opposition: opts.opposition, harness, oppositionDecider: configured?.opposition });
  while (!run.isComplete) {
    const plays = opts.playerPlays?.get(run.tick + 1) ?? [];
    if (plays.length) {
      if (!run.incidentStarted && run.tick === opts.incidentAt) run.beginIncident();
      const deck = run.playerDeck();
      if (!deck) throw new UsageError('sandbox plays require a player actor');
      for (const play of plays) {
        const result = run.queuePlayerPlay(deck.envelope, play);
        if (!result.accepted) throw new UsageError(`sandbox play at tick ${run.tick + 1}: ${result.reason}`);
      }
    }
    const r = await run.step();
    if (r.decisionRequested) opts.onProgress?.(`  tick ${String(r.tick).padStart(2)} ${r.outcome}`);
    if (!r.advanced) break;
  }
  return { kind, run, record: run.record() };
}

export function saveRecord(record: RunRecord | OppositionTrace | object, out: string): string {
  const file = resolve(process.cwd(), out);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}
