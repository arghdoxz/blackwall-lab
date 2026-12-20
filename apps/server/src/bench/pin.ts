// Version pinning for experiments: registry, provider model/parameters (no secrets) and git commit (read from .git files, no child process).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { versionRegistry, type VersionRegistry } from '@blackwall/core';
import { PROMPT_VERSION, ROLE_PROMPT_VERSION, loadConfig } from '@blackwall/providers';
import { isModelArm, type BenchSpec } from './spec';
import type { PinnedVersions } from './types';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export function currentRegistry(): VersionRegistry {
  return versionRegistry({ roles: ROLE_PROMPT_VERSION, prompt: PROMPT_VERSION });
}

export function gitCommit(root = REPO_ROOT): string {
  try {
    const gitDir = join(root, '.git');
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 40);
    const ref = head.slice(5);
    const loose = join(gitDir, ref);
    if (existsSync(loose)) return readFileSync(loose, 'utf8').trim().slice(0, 40);
    const packed = join(gitDir, 'packed-refs');
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, 'utf8').split(/\r?\n/)) if (line.endsWith(` ${ref}`)) return line.split(' ')[0]!.slice(0, 40);
    }
  } catch { /* fall through */ }
  const release = process.env.BLACKWALL_RELEASE;
  return release ? `release:${release}` : 'unknown';
}

/** Configured provider's model id and sampling parameters; null when the experiment uses no live model. */
export function providerPin(spec: Pick<BenchSpec, 'arms' | 'provider' | 'opponent' | 'scenario'>): PinnedVersions['provider'] {
  const usesModel = spec.arms.some(isModelArm) || spec.opponent === 'model';
  if (!usesModel || spec.provider.mock) return null;
  try {
    const p = loadConfig().provider;
    return { kind: p.kind, model: p.model, temperature: p.temperature, maxTokens: p.maxTokens };
  } catch {
    return null;
  }
}

export function pinVersions(spec: BenchSpec): PinnedVersions {
  return { registry: currentRegistry(), provider: providerPin(spec), gitCommit: gitCommit() };
}

