import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Run, createPolicyDecider, type Decider, type OppositionConfig, type OppositionTrace, type OrgSpec, type RunRecord } from '@blackwall/core';
import { OpenAICompatibleProvider, loadConfig, startMockProvider, type MockProvider, type ProviderConfig } from '@blackwall/providers';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export type DefenderKind = 'none' | 'playbook' | 'adaptive' | 'model';
export const DEFENDERS: DefenderKind[] = ['none', 'playbook', 'adaptive', 'model'];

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

export async function runOne(seed: number, kind: DefenderKind, opts: { incidentAt: number; org?: OrgSpec; opposition?: OppositionConfig | undefined; setup?: ProviderSetup; onProgress?: (msg: string) => void }): Promise<RunOutcome> {
  const decider = deciderFor(kind, opts.setup);
  const run = new Run({ seed, ...(opts.org ? { org: opts.org } : {}), decider, incidentAt: opts.incidentAt, defenderKind: kind, opposition: opts.opposition });
  await run.runToEnd((r) => {
    if (r.decisionRequested) opts.onProgress?.(`  tick ${String(r.tick).padStart(2)} ${r.outcome}`);
  });
  return { kind, run, record: run.record() };
}

export function saveRecord(record: RunRecord | OppositionTrace, out: string): string {
  const file = resolve(process.cwd(), out);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}
