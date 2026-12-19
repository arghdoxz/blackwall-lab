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

export function defaultConfigDir(): string {
  return fileURLToPath(new URL('../../../config/', import.meta.url));
}

export interface LoadedConfig {
  provider: ProviderConfig;
  source: 'local' | 'example';
  file: string;
}

/** Precedence for baseUrl: explicit override > BLACKWALL_PROVIDER_URL > config file. */
export function loadConfig(opts: { configDir?: string; env?: NodeJS.ProcessEnv; providerUrl?: string } = {}): LoadedConfig {
  const dir = opts.configDir ?? defaultConfigDir();
  const local = join(dir, 'local.json');
  const example = join(dir, 'local.example.json');
  const file = existsSync(local) ? local : example;
  if (!existsSync(file)) throw new ConfigError(`No provider config found (looked for ${local} and ${example}).`);
  let raw: { provider?: unknown };
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ConfigError(`Cannot parse ${file}: ${(e as Error).message}`);
  }
  const parsed = providerConfigSchema.safeParse(raw.provider);
  if (!parsed.success) throw new ConfigError(`Invalid provider config in ${file}: ${parsed.error.issues[0]?.message} (${parsed.error.issues[0]?.path.join('.')})`);
  const provider = { ...parsed.data };
  const envUrl = (opts.env ?? process.env).BLACKWALL_PROVIDER_URL;
  const override = opts.providerUrl ?? envUrl;
  if (override) provider.baseUrl = override;
  assertLoopbackUrl(provider.baseUrl);
  provider.baseUrl = provider.baseUrl.replace(/\/+$/, '');
  return { provider, source: file === local ? 'local' : 'example', file: file === local ? 'config/local.json' : 'config/local.example.json' };
}
