import { HARNESS_VERSION } from './harness';
import { LESSON_VERSION } from './lessons';
import { ENGINE_VERSION, RECORD_SCHEMA, RULES_VERSION } from './types';
import { SCORE_VERSION } from './score';
export { PLAYER_OPPOSITION_VERSION } from './opposition/player';

export const BENCH_VERSION = 'bench/1';
export const REPORT_VERSION = 'report/1';

export interface VersionRegistry {
  engine: string; rules: string; recordSchema: string; harness: string; roles: string; prompt: string; lesson: string; score: string; bench: string; report: string;
}

/** Core cannot import providers: the caller passes the provider-owned roles/prompt versions (otherwise 'unknown'). */
export function versionRegistry(external: { roles?: string; prompt?: string } = {}): VersionRegistry {
  return {
    engine: ENGINE_VERSION, rules: RULES_VERSION, recordSchema: RECORD_SCHEMA, harness: HARNESS_VERSION,
    roles: external.roles ?? 'unknown', prompt: external.prompt ?? 'unknown', lesson: LESSON_VERSION, score: SCORE_VERSION,
    bench: BENCH_VERSION, report: REPORT_VERSION,
  };
}

/** Keys whose values differ between two registries (sorted). */
export function registryDrift(a: VersionRegistry, b: VersionRegistry): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => (a as unknown as Record<string, string>)[k] !== (b as unknown as Record<string, string>)[k]).sort();
}
