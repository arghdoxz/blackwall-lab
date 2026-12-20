// Relocatable runtime paths. Precedence: explicit option > specific env var > ${BLACKWALL_HOME}/<name> > repo default.
// Pure functions: nothing is read or created at import time.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfigDir } from '@blackwall/providers';

export interface PathOpts { explicit?: string | undefined; env?: NodeJS.ProcessEnv }

/** Repo checkout root (only meaningful when running from source; a bundle should set env vars instead). */
export const repoRoot = (): string => fileURLToPath(new URL('../../../', import.meta.url));

function resolveDir(name: string, envVar: string, o: PathOpts): string {
  if (o.explicit) return o.explicit;
  const env = o.env ?? process.env;
  const specific = env[envVar];
  if (specific) return specific;
  if (env.BLACKWALL_HOME) return join(env.BLACKWALL_HOME, name);
  return join(repoRoot(), name);
}

export const resolveDataDir = (o: PathOpts = {}): string => resolveDir('data', 'BLACKWALL_DATA_DIR', o);
export const resolveRunsDir = (o: PathOpts = {}): string => resolveDir('runs', 'BLACKWALL_RUNS_DIR', o);
export const resolveExperimentsDir = (o: PathOpts = {}): string => resolveDir('experiments', 'BLACKWALL_EXPERIMENTS_DIR', o);
export const resolveReportsDir = (o: PathOpts = {}): string => resolveDir('reports', 'BLACKWALL_REPORTS_DIR', o);
export const resolveConfigDir = (o: PathOpts = {}): string => o.explicit ?? defaultConfigDir(o.env ?? process.env);
/** webDist is never under BLACKWALL_HOME. */
export function resolveWebDist(o: PathOpts = {}): string {
  if (o.explicit) return o.explicit;
  const v = (o.env ?? process.env).BLACKWALL_WEB_DIST;
  return v || join(repoRoot(), 'apps', 'web', 'dist');
}
