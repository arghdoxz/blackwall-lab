// Bundles the server (and the desktop main/preload) into dist-app/. No absolute local paths may remain in the output.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { identityPatterns } from './dist-scan';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const OUT = join(ROOT, 'dist-app');

const REQUIRE_BANNER = "import { createRequire as __bwCreateRequire } from 'node:module'; const require = __bwCreateRequire(import.meta.url);";

export async function buildServer(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'server'), { recursive: true });
  mkdirSync(join(OUT, 'desktop'), { recursive: true });
  await build({
    entryPoints: [join(ROOT, 'apps/server/src/app.ts')],
    outfile: join(OUT, 'server/server.mjs'),
    bundle: true, format: 'esm', platform: 'node', target: 'node24', sourcemap: false, legalComments: 'none',
    external: ['node:*'], banner: { js: REQUIRE_BANNER }, logLevel: 'warning',
  });
  cpSync(join(ROOT, 'apps/server/src/fixture/fixture-child.mjs'), join(OUT, 'server/fixture-child.mjs'));
  // Desktop main (ESM, electron external) and sandboxed preload (CommonJS).
  await build({
    entryPoints: [join(ROOT, 'apps/desktop/src/main.ts')],
    outfile: join(OUT, 'desktop/main.mjs'),
    bundle: true, format: 'esm', platform: 'node', target: 'node24', sourcemap: false, legalComments: 'none',
    external: ['electron', 'node:*'], banner: { js: REQUIRE_BANNER }, logLevel: 'warning',
  });
  await build({
    entryPoints: [join(ROOT, 'apps/desktop/src/preload.cts')],
    outfile: join(OUT, 'desktop/preload.cjs'),
    bundle: true, format: 'cjs', platform: 'node', target: 'node24', sourcemap: false, legalComments: 'none',
    external: ['electron'], logLevel: 'warning',
  });
}

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}

export function scanForPaths(dir = OUT): string[] {
  const needles = [ROOT, ROOT.replace(/\\/g, '/'), ROOT.replace(/\//g, '\\\\'), 'C:\\Users', 'C:/Users', 'C:\\\\Users', 'Basalt-Ada'];
  const ids = identityPatterns();
  const hits: string[] = [];
  for (const f of walk(dir)) {
    const text = readFileSync(f, 'utf8');
    const lower = text.toLowerCase();
    for (const n of needles) if (n && lower.includes(n.toLowerCase())) hits.push(`${f}: contains ${JSON.stringify(n)}`);
    for (const [re] of ids) if (re.test(text)) hits.push(`${f}: contains a personal identifier`);
  }
  return hits;
}

export function electronExe(): string {
  const exe = join(ROOT, 'node_modules/electron/dist/electron.exe');
  if (!existsSync(exe)) {
    const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/electron/install.js')], { stdio: 'inherit', cwd: join(ROOT, 'node_modules/electron') });
    if (r.status !== 0 || !existsSync(exe)) throw new Error('Electron binary missing and install failed');
  }
  return exe;
}

export function smokeLoad(): string {
  const exe = electronExe();
  const home = mkdtempSync(join(tmpdir(), 'bw smoke '));
  const script = join(home, 'smoke.mjs');
  writeFileSync(script, `
const { startServer } = await import(process.env.SERVER_URL);
const srv = await startServer({ port: 0 });
const r = await fetch(srv.url + 'api/status', { headers: { 'x-blackwall-session': srv.token } });
const body = await r.text();
await srv.close();
console.log('SMOKE', r.status, body.slice(0, 120));
process.exit(r.status === 200 ? 0 : 3);
`);
  try {
    const r = spawnSync(exe, [script], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BLACKWALL_HOME: home, BLACKWALL_WEB_DIST: join(ROOT, 'apps/web/dist'),
        SERVER_URL: pathToFileURL(join(OUT, 'server/server.mjs')).href },
    });
    if (r.status !== 0) throw new Error(`bundle smoke test failed (${r.status}): ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await buildServer();
  const hits = scanForPaths();
  if (hits.length) { console.error('Absolute path leaks in bundle:\n' + hits.join('\n')); process.exit(1); }
  for (const f of walk(OUT)) console.log(`${f.slice(ROOT.length)}  ${statSync(f).size} bytes`);
  console.log('path scan: clean');
  console.log(smokeLoad());
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
