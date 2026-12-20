// npm run package:win — builds the portable, unsigned Windows distribution and its manifest, then runs the distribution scan.
import { packager } from '@electron/packager';
import { createHash } from 'node:crypto';
import { cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ZipFile } from 'yazl';
import { buildServer, electronExe, ROOT, scanForPaths, smokeLoad, OUT } from './build-server';
import { scanPath } from './dist-scan';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar') as {
  listPackage(a: string, o?: { isPack?: boolean }): string[]; extractFile(a: string, f: string): Buffer; statFile(a: string, f: string): { size?: number; unpacked?: boolean };
};
const rel = join(ROOT, 'release');
const stage = join(rel, '.stage');
const PRODUCT = 'Blackwall Lab';

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const shaFile = (p: string): Promise<string> => new Promise((res, rej) => {
  const h = createHash('sha256'); createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
function walk(dir: string, base = dir, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    statSync(p).isDirectory() ? walk(p, base, out) : out.push(p.slice(base.length + 1).replace(/\\/g, '/'));
  }
  return out;
}
function gitCommit(): string {
  try {
    const gd = join(ROOT, '.git');
    const head = readFileSync(join(gd, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 40);
    const ref = head.slice(5), loose = join(gd, ref);
    if (existsSync(loose)) return readFileSync(loose, 'utf8').trim().slice(0, 40);
    for (const l of readFileSync(join(gd, 'packed-refs'), 'utf8').split(/\r?\n/)) if (l.endsWith(` ${ref}`)) return l.split(' ')[0]!.slice(0, 40);
  } catch { /* unknown */ }
  return 'unknown';
}
function npmRun(script: string): void {
  const r = spawnSync('npm.cmd', ['run', script], { cwd: ROOT, stdio: 'inherit', shell: true });
  if (r.status !== 0) throw new Error(`npm run ${script} failed`);
}
function findElectronZip(version: string): string | undefined {
  const name = `electron-v${version}-win32-x64.zip`;
  const roots = [join(process.env.LOCALAPPDATA ?? '', 'electron', 'Cache'), join(homedir(), '.cache', 'electron')];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const d of readdirSync(r)) if (existsSync(join(r, d, name))) return join(r, d);
  }
  return undefined;
}

async function main(): Promise<void> {
  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const version = rootPkg.version;
  const exe = electronExe();
  const electronVersion = (JSON.parse(readFileSync(join(ROOT, 'node_modules/electron/package.json'), 'utf8')) as { version: string }).version;
  const nodeVersion = spawnSync(exe, ['-p', 'process.versions.node'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).stdout.trim();

  npmRun('build:web');
  await buildServer();
  const leaks = scanForPaths();
  if (leaks.length) throw new Error('absolute path leak in bundle:\n' + leaks.join('\n'));
  console.log(smokeLoad());

  rmSync(stage, { recursive: true, force: true });
  rmSync(join(rel, '.pack'), { recursive: true, force: true });
  const app = join(stage, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'blackwall-lab', productName: PRODUCT, version, main: 'dist-app/desktop/main.mjs', type: 'module', description: 'Blackwall Lab: offline defence simulation' }, null, 2));
  cpSync(OUT, join(app, 'dist-app'), { recursive: true });
  cpSync(join(ROOT, 'apps/web/dist'), join(stage, 'web'), { recursive: true });
  const shipped: Array<[string, string]> = [['config/local.example.json', 'config/local.example.json'], ['README.md', 'README.md'], ['RUNBOOK.md', 'RUNBOOK.md'], ['docs/release.md', 'docs/release.md'], ['docs/troubleshooting.md', 'docs/troubleshooting.md']];
  for (const [from, to] of shipped) {
    if (!existsSync(join(ROOT, from))) { console.warn(`warning: ${from} missing, skipped`); continue; }
    mkdirSync(join(app, to, '..'), { recursive: true });
    cpSync(join(ROOT, from), join(app, to));
  }

  const zipDir = findElectronZip(electronVersion);
  const [outDir] = await packager({
    dir: app, platform: 'win32', arch: 'x64', out: join(rel, '.pack'), name: PRODUCT, executableName: 'BlackwallLab', overwrite: true, prune: false,
    asar: { unpack: '**/fixture-child.mjs' }, extraResource: [join(stage, 'web')], appCopyright: 'Blackwall Lab. All rights reserved.',
    appVersion: version, electronVersion, quiet: true, ...(zipDir ? { electronZipDir: zipDir } : {}),
    ...(existsSync(join(ROOT, 'apps/desktop/icon.ico')) ? { icon: join(ROOT, 'apps/desktop/icon.ico') } : {}),
    win32metadata: { CompanyName: PRODUCT, ProductName: PRODUCT, FileDescription: 'Blackwall Lab: offline defence simulation' },
  });
  if (!outDir) throw new Error('packager produced no output');
  // Drop Electron's sample licence-free extras that are not needed; keep LICENSE files as required.

  const zipName = `BlackwallLab-${version}-win-x64-portable.zip`;
  const zipPath = join(rel, zipName);
  rmSync(zipPath, { force: true });
  const epoch = process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : undefined;
  const zf = new ZipFile();
  for (const f of walk(outDir)) zf.addFile(join(outDir, f), `${PRODUCT}/${f}`, epoch ? { mtime: epoch } : {});
  const done = new Promise<void>((res, rej) => { const o = createWriteStream(zipPath); zf.outputStream.pipe(o).on('close', res).on('error', rej); });
  zf.end();
  await done;

  const files: Array<{ path: string; bytes: number; sha256: string }> = [];
  for (const f of walk(outDir)) {
    const p = join(outDir, f);
    files.push({ path: f, bytes: statSync(p).size, sha256: await shaFile(p) });
    if (f.endsWith('.asar')) {
      for (const inner of asar.listPackage(p)) {
        const ip = inner.replace(/^[\\/]/, '').replace(/\\/g, '/');
        try {
          const st = asar.statFile(p, ip);
          if (st.unpacked || st.size === undefined) continue;
          const buf = asar.extractFile(p, ip);
          files.push({ path: `${f}!/${ip}`, bytes: buf.length, sha256: sha(buf) });
        } catch { /* directory */ }
      }
    }
  }
  const manifest = {
    name: 'blackwall-lab', version, builtAt: (epoch ?? new Date()).toISOString(), gitCommit: gitCommit(),
    electron: electronVersion, node: nodeVersion, platform: 'win32', arch: 'x64', signed: false,
    artifact: { file: zipName, bytes: statSync(zipPath).size, sha256: await shaFile(zipPath) }, files,
  };
  writeFileSync(join(rel, 'RELEASE-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`artifact ${zipName} ${manifest.artifact.bytes} bytes sha256 ${manifest.artifact.sha256}`);
  console.log(`manifest: ${files.length} files, electron ${electronVersion}, node ${nodeVersion}, commit ${manifest.gitCommit}`);

  let all: Array<{ where: string; reason: string }> = [];
  try { all = [...(await scanPath(outDir)), ...(await scanPath(zipPath))]; } catch (e) { all = [{ where: '(scan)', reason: `scan error: ${(e as Error).message}` }]; }
  if (all.length) {
    rmSync(zipPath, { force: true });
    rmSync(join(rel, 'RELEASE-MANIFEST.json'), { force: true });
    console.error(`dist-scan FAILED with ${all.length} finding(s); zip and manifest removed:`);
    for (const f of all) console.error(`  ${f.where}: ${f.reason}`);
    process.exit(1);
  }
  console.log('dist-scan: clean (folder + zip)');
}
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === join(process.argv[1]).toLowerCase().replace(/\//g, '\\')) await main();
