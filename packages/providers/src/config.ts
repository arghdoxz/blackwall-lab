import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const providerConfigSchema = z
  .object({
    kind: z.literal('openai-compatible'),
    baseUrl: z.string().min(1),
    model: z.string().min(1),
    timeoutMs: z.number().int().positive().default(120000),
    maxTokens: z.number().int().positive().default(200),
    temperature: z.number().min(0).max(2).default(0.2),
    reasoningEffort: z.string().min(1).optional().default('none'),
    maxRetries: z.number().int().min(0).max(3).default(1),
  })
  .strict();
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export class ConfigError extends Error {}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Phase 01 policy: only loopback endpoints. Throws ConfigError otherwise. */
export function assertLoopbackUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ConfigError('Provider baseUrl is not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ConfigError('Provider baseUrl must use HTTP or HTTPS');
  if (u.username || u.password || u.search || u.hash) throw new ConfigError('Provider baseUrl must not contain credentials, a query or a fragment');
  if (!LOOPBACK.has(u.hostname)) {
    throw new ConfigError(
      `Refusing non-loopback provider host "${u.hostname}". Phase 01 only allows 127.0.0.1, localhost or ::1 (cloud/remote providers are opt-in in a later phase).`,
    );
  }
  return u;
}

/** Built-in provider defaults; identical to config/local.example.json (guarded by a test). Used when no config file exists. */
export const DEFAULT_PROVIDER_CONFIG: ProviderConfig = {
  kind: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: 'qwen4-35b-a3b-ud-iq2_xs',
  timeoutMs: 120000,
  maxTokens: 200,
  temperature: 0.2,
  reasoningEffort: 'none',
  maxRetries: 1,
};

/** Precedence: BLACKWALL_CONFIG_DIR, then ${BLACKWALL_HOME}/config, then the repo's config/ folder. */
export function defaultConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BLACKWALL_CONFIG_DIR) return env.BLACKWALL_CONFIG_DIR;
  if (env.BLACKWALL_HOME) return join(env.BLACKWALL_HOME, 'config');
  return fileURLToPath(new URL('../../../config/', import.meta.url));
}

export interface LoadedConfig {
  provider: ProviderConfig;
  source: 'local' | 'example' | 'builtin';
  file: string;
}

export interface ConfigInspection {
  state: 'ok' | 'default' | 'malformed';
  source: 'local' | 'example' | 'builtin';
  /** Relative label, never an absolute path. */
  file: string;
  reason?: string;
  /** Effective provider (the defaults when malformed, so a UI can display something). */
  provider: ProviderConfig;
}

/** Removes absolute paths (Windows or POSIX) and caps the length so messages are safe to show and export. */
export function stripPaths(message: string, dir?: string): string {
  let m = message;
  if (dir) for (const v of new Set([dir, dir.replace(/\\/g, '/')])) if (v.length > 3) m = m.split(v).join('<dir>');
  m = m.replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>').replace(/(^|[\s'"(])\/(?:[\w.~-]+\/)+[\w.~-]*/g, '$1<path>');
  return m.slice(0, 200);
}

const LABELS = { local: 'config/local.json', example: 'config/local.example.json', builtin: 'built-in defaults' } as const;

function applyOverride(provider: ProviderConfig, opts: { env?: NodeJS.ProcessEnv; providerUrl?: string }): ProviderConfig {
  const p = { ...provider };
  const override = opts.providerUrl ?? (opts.env ?? process.env).BLACKWALL_PROVIDER_URL;
  if (override) p.baseUrl = override;
  assertLoopbackUrl(p.baseUrl);
  p.baseUrl = p.baseUrl.replace(/\/+$/, '');
  return p;
}

interface Read { source: 'local' | 'example' | 'builtin'; file: string; provider: ProviderConfig }

/** Reads and validates the config file; throws a path-free ConfigError when it is unusable. */
function readConfig(dir: string): Read {
  const local = join(dir, 'local.json');
  const example = join(dir, 'local.example.json');
  const source = existsSync(local) ? 'local' : existsSync(example) ? 'example' : 'builtin';
  const label = LABELS[source];
  if (source === 'builtin') return { source, file: label, provider: { ...DEFAULT_PROVIDER_CONFIG } };
  let raw: { provider?: unknown } | null;
  try {
    raw = JSON.parse(readFileSync(source === 'local' ? local : example, 'utf8')) as { provider?: unknown } | null;
  } catch (e) {
    throw new ConfigError(`${label} is not valid JSON (${stripPaths((e as Error).message, dir)})`);
  }
  const parsed = providerConfigSchema.safeParse(raw?.provider);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ConfigError(`${label} is invalid: ${issue?.message ?? 'bad provider block'} (${issue?.path.join('.') || 'provider'})`);
  }
  try {
    assertLoopbackUrl(parsed.data.baseUrl);
  } catch (e) {
    throw new ConfigError(`${label}: ${(e as Error).message}`);
  }
  return { source, file: label, provider: parsed.data };
}

/** Precedence for baseUrl: explicit override > BLACKWALL_PROVIDER_URL > config file. Malformed files throw a path-free ConfigError. */
export function loadConfig(opts: { configDir?: string; env?: NodeJS.ProcessEnv; providerUrl?: string } = {}): LoadedConfig {
  const dir = opts.configDir ?? defaultConfigDir(opts.env);
  const r = readConfig(dir);
  return { provider: applyOverride(r.provider, opts), source: r.source, file: r.file };
}

/** Never throws: reports whether the config is usable, a default, or malformed (with a path-free reason). */
export function inspectConfig(opts: { configDir?: string; env?: NodeJS.ProcessEnv; providerUrl?: string } = {}): ConfigInspection {
  const dir = opts.configDir ?? defaultConfigDir(opts.env);
  let r: Read;
  try {
    r = readConfig(dir);
  } catch (e) {
    const source = existsSync(join(dir, 'local.json')) ? 'local' : 'example';
    return { state: 'malformed', source, file: LABELS[source], reason: stripPaths((e as Error).message, dir), provider: { ...DEFAULT_PROVIDER_CONFIG } };
  }
  try {
    return { state: r.source === 'local' ? 'ok' : 'default', source: r.source, file: r.file, provider: applyOverride(r.provider, opts) };
  } catch (e) {
    return { state: 'malformed', source: r.source, file: r.file, reason: stripPaths(`provider URL override: ${(e as Error).message}`, dir), provider: { ...DEFAULT_PROVIDER_CONFIG } };
  }
}
