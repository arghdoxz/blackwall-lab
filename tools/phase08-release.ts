// Phase 08 gate: exercises the packaged Windows desktop app (Electron, via Chrome DevTools Protocol) and a clean browser-mode install.
// Offline fictional numerical game; mock provider only, no live provider and no external network is ever contacted.
// Run: npm run test:release [-- --no-package] [-- --skip-clean-install] [-- --keep]
//   -> exports/phase08/gate-results.json and exports/phase08/*.png
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'exports', 'phase08');
const REL = join(ROOT, 'release');
const ZIP = join(REL, 'BlackwallLab-0.1.0-win-x64-portable.zip');
const MANIFEST = join(REL, 'RELEASE-MANIFEST.json');
const UNPACKED = join(REL, '.pack', 'Blackwall Lab-win32-x64');
const ARGS = new Set(process.argv.slice(2));
const TMP = mkdtempSync(join(tmpdir(), 'bw-p8-'));
const SYS_TAR = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

interface Check { name: string; status: 'pass' | 'fail' | 'skip'; detail: string; durationMs: number; evidence?: Record<string, unknown> }
const checks: Check[] = [];
const started: ChildProcess[] = [];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const assert = (cond: unknown, msg: string): asserts cond => { if (!cond) throw new Error(msg); };
const ev: Record<string, unknown> = {};
let liveCdp: Cdp | undefined;

async function check(name: string, fn: () => Promise<{ detail: string; evidence?: Record<string, unknown> } | { skip: string }>): Promise<void> {
  const t0 = Date.now();
  try {
    const r = await fn();
    if ('skip' in r) checks.push({ name, status: 'skip', detail: r.skip, durationMs: Date.now() - t0 });
    else checks.push({ name, status: 'pass', detail: r.detail, durationMs: Date.now() - t0, ...(r.evidence ? { evidence: r.evidence } : {}) });
  } catch (e) {
    checks.push({ name, status: 'fail', detail: (e as Error).message, durationMs: Date.now() - t0 });
    if (liveCdp) await shot(liveCdp, `fail-${name.split(' ')[0]}.png`).catch(() => undefined);
  }
  const c = checks.at(-1)!;
  console.log(`${c.status.toUpperCase().padEnd(4)} ${c.name} (${c.durationMs} ms): ${c.detail}`);
}

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});
const shaFile = (p: string) => new Promise<string>((res, rej) => {
  const h = createHash('sha256'); createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const killTree = (pid: number) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
const tsx = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function newestSourceMtime(): number {
  let newest = 0;
  const walk = (dir: string) => {
    for (const n of readdirSync(dir, { withFileTypes: true })) {
      if (n.name === 'node_modules' || n.name === 'dist' || n.name === 'test') continue;
      const p = join(dir, n.name);
      if (n.isDirectory()) walk(p); else newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  for (const d of ['apps', 'packages']) if (existsSync(join(ROOT, d))) walk(join(ROOT, d));
  for (const f of ['package.json', 'package-lock.json', 'tools/build-server.ts', 'tools/package-win.ts', 'tools/dist-scan.ts']) newest = Math.max(newest, statSync(join(ROOT, f)).mtimeMs);
  return newest;
}

// ---------------------------------------------------------------- CDP attach to the packaged Electron app
interface Cdp { send(method: string, params?: Record<string, unknown>): Promise<any>; evaluate<T>(expr: string): Promise<T>; close(): void }
async function attach(port: number, timeoutMs = 60_000): Promise<{ cdp: Cdp; url: string }> {
  const t0 = Date.now();
  let target: { webSocketDebuggerUrl?: string; url: string } | undefined;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json() as Array<{ type: string; url: string; webSocketDebuggerUrl?: string }>;
      target = list.find((t) => t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url) && t.webSocketDebuggerUrl);
      if (target) break;
    } catch { /* app still starting */ }
    await sleep(250);
  }
  if (!target?.webSocketDebuggerUrl) throw new Error('timed out waiting for the app page target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((res, rej) => { socket.addEventListener('open', () => res(), { once: true }); socket.addEventListener('error', () => rej(new Error('CDP socket error')), { once: true }); });
  let id = 0;
  const pending = new Map<number, { res(v: unknown): void; rej(e: Error): void; t: ReturnType<typeof setTimeout> }>();
  socket.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    const p = typeof m.id === 'number' ? pending.get(m.id) : undefined;
    if (!p) return;
    pending.delete(m.id); clearTimeout(p.t);
    if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
  });
  socket.addEventListener('close', () => { for (const p of pending.values()) { clearTimeout(p.t); p.rej(new Error('CDP closed')); } pending.clear(); });
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pending.delete(i); rej(new Error(`CDP timeout: ${method}`)); }, 20_000);
    pending.set(i, { res, rej, t });
    socket.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'evaluate failed');
    return r.result?.value as T;
  };
  return { cdp: { send, evaluate, close: () => socket.close() }, url: target.url };
}

interface App { proc: ChildProcess; port: number; cdp: Cdp; url: string; exited: Promise<number | null>; userData: string }
async function launch(exe: string, userData: string): Promise<App> {
  const port = await freePort();
  const proc = spawn(exe, [`--remote-debugging-port=${port}`], { env: { ...process.env, BLACKWALL_USER_DATA_DIR: userData }, stdio: 'ignore', windowsHide: false });
  started.push(proc);
  const exited = new Promise<number | null>((res) => { proc.once('exit', (c) => res(c)); proc.once('error', () => res(-1)); });
  const { cdp, url } = await attach(port);
  liveCdp = cdp;
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  return { proc, port, cdp, url, exited, userData };
}
async function until<T>(cdp: Cdp, expr: string, what: string, timeout = 30_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    let v: T | undefined;
    try { v = await cdp.evaluate<T>(`(() => { const v = (${expr}); return v instanceof Node ? true : v; })()`); } catch { /* page navigating */ }
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}
async function clickText(cdp: Cdp, text: string): Promise<void> {
  const expr = `Array.from(document.querySelectorAll('button')).find(b => b.offsetWidth && b.textContent.trim() === ${JSON.stringify(text)})`;
  const pt = await until<{ x: number; y: number }>(cdp, `(() => { const e = ${expr}; if (!e || e.disabled) return null; e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; })()`, `button "${text}"`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
async function shot(cdp: Cdp, name: string): Promise<string> {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const f = join(OUT, name);
  writeFileSync(f, Buffer.from(data, 'base64'));
  return `exports/phase08/${name}`;
}
/** Calls the app's own API from inside the page with the session header (the same way apps/web/src/api.ts does). */
async function api<T = any>(app: App, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  return app.cdp.evaluate(`(async () => {
    const token = document.querySelector('meta[name="blackwall-session"]')?.content ?? '';
    const r = await fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'x-blackwall-session': token, ...(${JSON.stringify(body !== undefined)} ? { 'content-type': 'application/json' } : {}) }, ${body !== undefined ? `body: ${JSON.stringify(JSON.stringify(body))}` : ''} });
    let json = null; try { json = await r.json(); } catch {}
    return { status: r.status, json };
  })()`);
}
async function quit(app: App, how: 'ipc' | 'browser' = 'ipc'): Promise<{ code: number | null; ms: number }> {
  const t0 = Date.now();
  if (how === 'ipc') await app.cdp.evaluate(`window.blackwallDesktop.quit().then(() => true)`).catch(() => undefined);
  else await app.cdp.send('Browser.close').catch(() => undefined);
  const code = await Promise.race([app.exited, sleep(15_000).then(() => 'timeout' as const)]);
  if (code === 'timeout') { killTree(app.proc.pid!); throw new Error('app did not exit within 15 s (killed by PID)'); }
  app.cdp.close();
  return { code, ms: Date.now() - t0 };
}
const walWritten = (userData: string): number[] => {
  const dir = join(userData, 'data');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('-wal')).map((f) => statSync(join(dir, f)).size).filter((n) => n > 0) : [];
};
const hasDrivePath = (s: string) => /(^|[^A-Za-z])[A-Za-z]:[\\/](?!\/)|\\\\|\/Users\//.test(s);

// ---------------------------------------------------------------- main
async function main(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const extractRoot = join(TMP, 'bw phase08 (release)');
  const exeDir = join(extractRoot, 'Blackwall Lab');
  const userData = join(TMP, 'user data (p8)');
  let exe = '';

  await check('a package + distribution scan', async () => {
    const stale = !existsSync(ZIP) || !existsSync(MANIFEST) || !existsSync(UNPACKED) || statSync(ZIP).mtimeMs < newestSourceMtime();
    let packaged = false;
    if (stale && ARGS.has('--no-package')) assert(existsSync(ZIP) && existsSync(MANIFEST) && existsSync(UNPACKED), '--no-package given but release/ is missing');
    else if (stale) {
      const r = spawnSync('npm.cmd', ['run', 'package:win'], { cwd: ROOT, encoding: 'utf8', shell: true, maxBuffer: 256 * 1024 * 1024 });
      assert(r.status === 0, `package:win failed (${r.status}): ${(r.stderr || r.stdout).slice(-600)}`);
      packaged = true;
    }
    const zipScan = tsx(['tools/dist-scan.ts', ZIP]);
    assert(zipScan.status === 0, `dist-scan zip exit ${zipScan.status}: ${zipScan.stderr.slice(0, 500)}`);
    const dirScan = tsx(['tools/dist-scan.ts', UNPACKED]);
    assert(dirScan.status === 0, `dist-scan folder exit ${dirScan.status}: ${dirScan.stderr.slice(0, 500)}`);
    // Negative test: a subset of resources plus planted private data must fail the scan and list both findings.
    const neg = join(TMP, 'neg');
    mkdirSync(join(neg, 'resources'), { recursive: true });
    if (existsSync(join(UNPACKED, 'resources', 'web'))) cpSync(join(UNPACKED, 'resources', 'web'), join(neg, 'resources', 'web'), { recursive: true });
    writeFileSync(join(neg, 'resources', 'test.sqlite'), 'not a database');
    writeFileSync(join(neg, 'resources', 'notes.txt'), 'built at C:\\Users\\someone\\x\n');
    const negScan = tsx(['tools/dist-scan.ts', neg]);
    assert(negScan.status === 1, `negative dist-scan exit ${negScan.status}, expected 1`);
    assert(/test\.sqlite/.test(negScan.stderr) && /notes\.txt/.test(negScan.stderr) && /C:\\Users/i.test(negScan.stderr), `negative scan did not list both plants: ${negScan.stderr}`);
    return { detail: `${packaged ? 'repackaged' : 'reused existing package'}; scan zip=0 folder=0; negative scan exit 1 listing test.sqlite + C:\\Users path`, evidence: { repackaged: packaged, zipScanExit: zipScan.status, folderScanExit: dirScan.status, negativeScanExit: negScan.status, negativeFindings: negScan.stderr.trim().split(/\r?\n/).slice(0, 6) } };
  });

  await check('b manifest', async () => {
    const m = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { signed: boolean; artifact: { file: string; bytes: number; sha256: string }; files: Array<{ path: string; bytes: number }> };
    assert(m.signed === false, `signed=${m.signed}`);
    const actual = await shaFile(ZIP);
    assert(actual === m.artifact.sha256, `zip sha256 ${actual} != manifest ${m.artifact.sha256}`);
    assert(statSync(ZIP).size === m.artifact.bytes, 'zip size differs from manifest');
    let n = 0;
    for (const f of m.files) {
      if (f.path.includes('.asar')) continue;
      const p = join(UNPACKED, f.path);
      assert(existsSync(p), `listed file missing: ${f.path}`);
      assert(statSync(p).size === f.bytes, `size mismatch: ${f.path}`);
      n++;
    }
    return { detail: `signed:false; zip sha256 ${actual.slice(0, 12)} matches; ${n} listed files exist with matching sizes (${m.files.length - n} asar skipped)`, evidence: { zipSha256: actual, zipBytes: m.artifact.bytes, filesChecked: n } };
  });

  await check('c extract zip to a path with spaces and parentheses', async () => {
    mkdirSync(exeDir, { recursive: true });
    const r = spawnSync(existsSync(SYS_TAR) ? SYS_TAR : 'tar', ['-xf', ZIP, '-C', exeDir], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert(r.status === 0, `tar exit ${r.status}: ${r.stderr}`);
    const top = readdirSync(exeDir);
    // The zip may contain the exe at its root or inside a single folder.
    exe = existsSync(join(exeDir, 'BlackwallLab.exe')) ? join(exeDir, 'BlackwallLab.exe')
      : (top.map((d) => join(exeDir, d, 'BlackwallLab.exe')).find((p) => existsSync(p)) ?? '');
    assert(exe, `BlackwallLab.exe not found after extraction (${top.slice(0, 6).join(', ')})`);
    ev.extractedTo = exe.replace(TMP, '%TEMP%\\bw-p8-*');
    return { detail: `extracted to ${String(ev.extractedTo)}`, evidence: { exe: ev.extractedTo } };
  });

  let app: App | undefined;
  let baselineSave: { id: string; finalHash: string; completed: number } | undefined;

  try {
    await check('d first-run launch: wizard shown, completed in Demo mode', async () => {
      assert(exe, 'no extracted exe');
      app = await launch(exe, userData);
      const u = new URL(app.url);
      assert(u.hostname === '127.0.0.1', `host ${u.hostname}`);
      await until(app.cdp, `location.hash === '#/welcome'`, 'route #/welcome (wizard auto-shown)');
      const shots = [await shot(app.cdp, 'wizard-1-welcome.png')];
      await clickText(app.cdp, 'Next');
      await until(app.cdp, `document.querySelector('.wizard h1')?.textContent === 'Settings check'`, 'step 2');
      await until(app.cdp, `document.querySelector('.wiz-ok')`, 'settings-ok message');
      shots.push(await shot(app.cdp, 'wizard-2-settings.png'));
      await clickText(app.cdp, 'Next');
      await until(app.cdp, `document.querySelector('.wizard h1')?.textContent === 'Choose mode'`, 'step 3');
      assert(await app.cdp.evaluate<boolean>(`document.querySelector('input[name=mode]:checked') === document.querySelectorAll('input[name=mode]')[0]`), 'Demo is not the preselected mode');
      shots.push(await shot(app.cdp, 'wizard-3-mode.png'));
      await clickText(app.cdp, 'Next');
      await until(app.cdp, `document.querySelector('.wizard h1')?.textContent === 'Finish'`, 'step 4');
      shots.push(await shot(app.cdp, 'wizard-4-finish.png'));
      await clickText(app.cdp, 'Finish and start First Contact');
      await until(app.cdp, `location.hash !== '#/welcome'`, 'leave the wizard');
      shots.push(await shot(app.cdp, 'after-wizard.png'));
      const s = await api(app, 'GET', '/api/setup');
      assert(s.status === 200 && s.json.completed === true && s.json.mode === 'demo', `setup ${JSON.stringify(s.json)}`);
      const info = await app.cdp.evaluate<{ version: string }>(`window.blackwallDesktop.getInfo()`);
      return { detail: `wizard auto-opened at ${u.host}/#/welcome; Demo mode finished via UI; /api/setup completed=true mode=demo desktop=${s.json.desktop}; app v${info.version}`, evidence: { host: u.host, setup: s.json, screenshots: shots } };
    });

    await check('e offline baseline in the packaged app (adaptive, seed 42)', async () => {
      assert(app, 'app not running');
      const create = await api(app, 'POST', '/api/runs', { seed: 42, defender: 'adaptive' });
      assert(create.status === 201, `create ${create.status} ${JSON.stringify(create.json)}`);
      const id = create.json.id as string;
      assert(create.json.source === 'rules', `source ${create.json.source}, expected rules (no inference)`);
      const idle = async () => { for (let i = 0; i < 600; i++) { const r = await api(app!, 'GET', `/api/runs/${id}/record`); if (r.status === 200) return r.json; await sleep(100); } throw new Error('run stayed busy'); };
      for (let t = 1; t <= 5; t++) { const r = await api(app, 'POST', `/api/runs/${id}/step`, {}); assert(r.status === 202, `step ${t}: ${r.status} ${JSON.stringify(r.json)}`); await idle(); }
      const inc = await api(app, 'POST', `/api/runs/${id}/begin-incident`, {});
      assert(inc.status === 200, `begin-incident ${inc.status} ${JSON.stringify(inc.json)}`);
      const end = await api(app, 'POST', `/api/runs/${id}/run-to-end`, {});
      assert(end.status === 202, `run-to-end ${end.status} ${JSON.stringify(end.json)}`);
      let rec: any;
      for (let i = 0; i < 1200; i++) { rec = await idle(); if (rec.status === 'complete') break; await sleep(100); }
      assert(rec.status === 'complete', `status ${rec.status}`);
      const completed = rec.metrics.jobs.completed as number;
      const hash = rec.finalStateHash as string;
      assert(completed === 68, `completed jobs ${completed}, expected 68`);
      assert(hash.startsWith('74bdd157e6e8'), `final hash ${hash.slice(0, 12)}, expected 74bdd157e6e8`);
      const label = JSON.stringify(rec.defender ?? {}) + JSON.stringify(create.json);
      assert(!/"live"|live inference/i.test(label.replace(/not live/gi, '')) , `a live label appeared: ${label.slice(0, 200)}`);
      const save = await api(app, 'POST', `/api/runs/${id}/save`, { label: 'phase08 gate' });
      assert(save.status === 201 && typeof save.json.id === 'string', `save ${save.status} ${JSON.stringify(save.json)}`);
      baselineSave = { id: save.json.id, finalHash: hash, completed };
      const list = await api(app, 'GET', '/api/saves');
      const entry = (list.json.saves as any[]).find((s) => s.id === save.json.id);
      assert(entry, 'save not in /api/saves');
      ev.saveEntry = entry;
      return { detail: `completed jobs ${completed}, final state hash ${hash.slice(0, 12)} (matches CLI compare 74bdd157e6e8), source=${create.json.source} originLabel=${create.json.originLabel}; saved as ${save.json.id}`, evidence: { runId: id, completedJobs: completed, finalStateHash: hash, source: create.json.source, originLabel: create.json.originLabel, saveId: save.json.id, saveEntry: entry } };
    });

    await check('f save + clean quit (exit within 5 s, no non-empty -wal)', async () => {
      assert(app && baselineSave, 'no saved baseline');
      const q = await quit(app, 'ipc');
      assert(q.code === 0, `exit code ${q.code}`);
      assert(q.ms <= 5000, `quit took ${q.ms} ms`);
      const wal = walWritten(userData);
      assert(wal.length === 0, `non-empty WAL file(s) remain: ${wal.join(',')} bytes`);
      app = undefined;
      return { detail: `exit code 0 in ${q.ms} ms via window.blackwallDesktop.quit(); no non-empty blackwall.sqlite-wal`, evidence: { exitCode: q.code, ms: q.ms, dataFiles: readdirSync(join(userData, 'data')) } };
    });

    await check('g relaunch: wizard not shown, load save, replay hash verifies', async () => {
      assert(baselineSave, 'no saved baseline');
      app = await launch(exe, userData);
      await until(app.cdp, `document.querySelector('.rail')`, 'app shell');
      await sleep(1500); // the first-run redirect check would have fired by now
      const route = await app.cdp.evaluate<string>('location.hash');
      assert(route !== '#/welcome', `wizard shown again (${route})`);
      const s = await api(app, 'GET', '/api/setup');
      assert(s.json.completed === true, 'setup not completed on relaunch');
      const list = await api(app, 'GET', '/api/saves');
      assert((list.json.saves as any[]).some((x) => x.id === baselineSave!.id), 'save missing after relaunch');
      const load = await api(app, 'POST', `/api/saves/${baselineSave.id}/load`, {});
      assert(load.status === 201, `load ${load.status} ${JSON.stringify(load.json)}`);
      const rec = await api(app, 'GET', `/api/runs/${load.json.id}/record`);
      assert(rec.status === 200 && rec.json.finalStateHash === baselineSave.finalHash, `loaded hash ${String(rec.json.finalStateHash).slice(0, 12)} != ${baselineSave.finalHash.slice(0, 12)}`);
      const shotPath = await shot(app.cdp, 'relaunch.png');
      return { detail: `route ${route || '(default)'}; save listed; load 201 status=${load.json.status}; replay-verified final hash ${baselineSave.finalHash.slice(0, 12)} identical`, evidence: { route, loadedRunId: load.json.id, finalStateHash: rec.json.finalStateHash, screenshot: shotPath } };
    });

    // Security probes run on this second launch (fully initialised app).
    await check('i renderer security probes', async () => {
      assert(app, 'app not running');
      const a = app;
      const probe = await a.cdp.evaluate<any>(`(async () => {
        const out = {};
        out.require = typeof require; out.process = typeof process;
        out.bridgeKeys = Object.keys(window.blackwallDesktop || {});
        out.bridgeTypes = Object.fromEntries(Object.entries(window.blackwallDesktop || {}).map(([k, v]) => [k, typeof v]));
        out.windowOpen = window.open('https://example.com') === null;
        try { await fetch('https://example.com/', { mode: 'no-cors' }); out.externalFetch = 'resolved'; } catch (e) { out.externalFetch = 'rejected'; }
        const noHeader = await fetch('/api/status'); out.noHeaderStatus = noHeader.status;
        out.hostBefore = location.host;
        return out;
      })()`);
      assert(probe.require === 'undefined' && probe.process === 'undefined', `require=${probe.require} process=${probe.process}`);
      assert(JSON.stringify([...probe.bridgeKeys].sort()) === JSON.stringify(['getInfo', 'openDataFolder', 'quit']), `bridge keys ${probe.bridgeKeys}`);
      assert(Object.values(probe.bridgeTypes).every((t) => t === 'function'), `bridge types ${JSON.stringify(probe.bridgeTypes)}`);
      assert(probe.windowOpen === true, 'window.open did not return null');
      assert(probe.externalFetch === 'rejected', 'external fetch was not rejected');
      assert(probe.noHeaderStatus === 403, `API without session header returned ${probe.noHeaderStatus}`);
      await sleep(500);
      const targets = await (await fetch(`http://127.0.0.1:${a.port}/json/list`)).json() as Array<{ type: string; url: string }>;
      const pages = targets.filter((t) => t.type === 'page');
      assert(pages.length === 1 && pages[0]!.url.startsWith('http://127.0.0.1:'), `unexpected page targets: ${JSON.stringify(pages.map((p) => p.url))}`);
      await a.cdp.evaluate(`void (location.href = 'https://example.com/')`).catch(() => undefined);
      await sleep(1500);
      const after = await a.cdp.evaluate<string>('location.href');
      assert(new URL(after).hostname === '127.0.0.1', `navigation was not blocked: ${after}`);
      return { detail: `require/process undefined; bridge keys [${[...probe.bridgeKeys].sort()}]; window.open null; no new target; top-level nav to example.com blocked (stayed on 127.0.0.1); external fetch rejected; API without header 403 (openDataFolder present, not invoked)`, evidence: probe };
    });

    await check('j mock provider test is labelled MOCK', async () => {
      assert(app, 'app not running');
      const r = await api(app, 'POST', '/api/provider/test', { mockProvider: true });
      assert(r.status === 200, `status ${r.status} ${JSON.stringify(r.json)}`);
      assert(r.json.label === 'MOCK' && r.json.source === 'mock', `label=${r.json.label} source=${r.json.source}`);
      return { detail: `label=${r.json.label} source=${r.json.source} ok=${r.json.ok} decisionValid=${r.json.decisionValid}; not counted as live inference`, evidence: { label: r.json.label, source: r.json.source, ok: r.json.ok, decisionValid: r.json.decisionValid } };
    });

    await check('k fixture status in the packaged app', async () => {
      assert(app, 'app not running');
      const r = await api(app, 'GET', '/api/fixture/status');
      assert(r.status === 200, `status ${r.status} ${JSON.stringify(r.json)}`);
      const st = JSON.stringify(r.json);
      // Server reports { supported:false, reason } when the runtime cannot enforce network denial (== blocked); otherwise a last result.
      const blocked = r.json.supported === false;
      if (blocked) assert(typeof r.json.reason === 'string' && r.json.reason.length > 0, 'blocked without a reason');
      else assert(typeof r.json.supported === 'boolean', `unexpected shape: ${st}`);
      return { detail: `fixture ${blocked ? 'BLOCKED' : 'supported'}: ${st.slice(0, 300)}`, evidence: { fixture: r.json, rawResponse: st, httpStatus: r.status } };
    });

    await check('l quit launch 2 cleanly', async () => {
      assert(app, 'app not running');
      const q = await quit(app, 'ipc');
      assert(q.code === 0 && q.ms <= 5000, `exit ${q.code} in ${q.ms} ms`);
      assert(walWritten(userData).length === 0, 'non-empty WAL remains');
      app = undefined;
      return { detail: `exit code ${q.code} in ${q.ms} ms; no non-empty WAL`, evidence: { exitCode: q.code, ms: q.ms } };
    });

    await check('h malformed config: degraded, path-free, repair from the UI', async () => {
      mkdirSync(join(userData, 'config'), { recursive: true });
      writeFileSync(join(userData, 'config', 'local.json'), '{ "provider": ');
      app = await launch(exe, userData);
      await until(app.cdp, `document.querySelector('.rail')`, 'app shell with malformed config');
      const s = await api(app, 'GET', '/api/setup');
      assert(s.json.config.state === 'malformed', `config.state ${s.json.config.state}`);
      const reason = String(s.json.config.reason ?? '');
      assert(!hasDrivePath(reason) && !hasDrivePath(JSON.stringify(s.json)), `setup response leaks a path: ${JSON.stringify(s.json)}`);
      const rendered = await shot(app.cdp, 'malformed-app.png');
      await app.cdp.evaluate(`location.hash = '#/welcome'`);
      await until(app.cdp, `document.querySelector('.wizard h1')`, 'wizard');
      // The wizard may re-mount once while it loads setup; click Next until step 2 shows.
      for (let i = 0; i < 10 && !(await app.cdp.evaluate<boolean>(`document.querySelector('.wizard h1')?.textContent === 'Settings check'`)); i++) { await sleep(500); await clickText(app.cdp, 'Next'); await sleep(300); }
      await until(app.cdp, `Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === 'Repair settings')`, 'Repair settings button');
      const warn = await shot(app.cdp, 'malformed-wizard.png');
      await clickText(app.cdp, 'Repair settings');
      await until(app.cdp, `document.querySelector('.wiz-body .ok code')`, 'repair confirmation');
      const backups = readdirSync(join(userData, 'config')).filter((f) => f.startsWith('local.json.broken-'));
      assert(backups.length === 1, `backups ${backups.join(',')}`);
      const s2 = await api(app, 'GET', '/api/setup');
      assert(s2.json.config.state !== 'malformed', `state after repair ${s2.json.config.state}`);
      const repaired = await shot(app.cdp, 'malformed-repaired.png');
      return { detail: `state malformed (reason "${reason}", path-free); Repair settings clicked in the UI; backup ${backups[0]}; state now ${s2.json.config.state}`, evidence: { reason, backup: backups[0], stateAfter: s2.json.config.state, screenshots: [rendered, warn, repaired] } };
    });

    await check('l2 final clean quit', async () => {
      assert(app, 'app not running');
      const q = await quit(app, 'browser');
      assert(q.code === 0 && q.ms <= 5000, `exit ${q.code} in ${q.ms} ms`);
      app = undefined;
      return { detail: `Browser.close via CDP: exit code ${q.code} in ${q.ms} ms`, evidence: { exitCode: q.code, ms: q.ms } };
    });
  } finally {
    if (app) { killTree(app.proc.pid!); app = undefined; }
  }

  await check('m clean browser-mode install from a path with spaces', async () => {
    if (ARGS.has('--skip-clean-install')) return { skip: '--skip-clean-install' };
    const root = join(TMP, 'bw phase08 (browser)', 'Blackwall Lab');
    const t0 = Date.now();
    const files = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\0').filter(Boolean);
    let copied = 0;
    for (const f of files) {
      const src = join(ROOT, f);
      if (!existsSync(src) || !statSync(src).isFile()) continue;
      if (/^(node_modules|release|exports|k_tmp\.ts)(\/|$)/.test(f) || /(^|\/)(node_modules|dist)(\/|$)/.test(f)) continue;
      mkdirSync(dirname(join(root, f)), { recursive: true });
      cpSync(src, join(root, f));
      copied++;
    }
    assert(!existsSync(join(root, 'node_modules')) && !existsSync(join(root, 'apps', 'web', 'dist')), 'copied tree unexpectedly contains node_modules or apps/web/dist');
    const logFile = join(TMP, 'clean-install.log');
    const port = await freePort();
    const log: string[] = [];
    const stamp: Record<string, number> = {};
    const note = (d: Buffer) => {
      const t = d.toString();
      log.push(t); if (log.length > 400) log.shift();
      appendFileSync(logFile, t);
      if (stamp.install === undefined && t.includes('Installing dependencies')) stamp.install = Date.now();
      if (stamp.build === undefined && t.includes('Building the web UI')) stamp.build = Date.now();
      if (stamp.start === undefined && t.includes('Starting Blackwall Lab')) stamp.start = Date.now();
    };
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${join(root, 'START-LAB.bat')}" --no-open"`], { cwd: root, env: { ...process.env, BLACKWALL_PORT: String(port), BLACKWALL_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true });
    started.push(child);
    child.stdout?.on('data', note);
    child.stderr?.on('data', note);
    let exitedEarly: number | null | undefined;
    child.once('exit', (c) => { exitedEarly = c; });
    let up = false;
    const tUp0 = Date.now();
    try {
      while (Date.now() - tUp0 < 10 * 60_000) {
        if (exitedEarly !== undefined) throw new Error(`START-LAB.bat exited (${exitedEarly}) before serving: ${log.join('').slice(-800)}`);
        try { const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }); if (r.ok) { up = true; break; } } catch { /* not up yet */ }
        await sleep(2000);
      }
      assert(up, `server did not come up in 10 minutes: ${log.join('').slice(-800)}`);
      const upMs = Date.now() - t0;
      const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
      assert(/<html/i.test(html) && /name="blackwall-session"/.test(html), 'GET / is not the app HTML with the session meta tag');
      const token = /name="blackwall-session"\s+content="([^"]+)"/.exec(html)?.[1];
      assert(token, 'session token not found in HTML');
      const setup = await (await fetch(`http://127.0.0.1:${port}/api/setup`, { headers: { 'x-blackwall-session': token } })).json() as any;
      assert(setup.completed === false, `setup ${JSON.stringify(setup)}`);
      const text = readFileSync(logFile, 'utf8');
      const sawInstall = text.includes('Installing dependencies'), sawBuild = text.includes('Building the web UI');
      assert(sawInstall, 'launcher log lacks "Installing dependencies" (npm ci did not run)');
      assert(sawBuild, 'launcher log lacks "Building the web UI" (build did not run)');
      assert(existsSync(join(root, 'node_modules', '.package-lock.json')), 'node_modules/.package-lock.json missing after launch');
      assert(existsSync(join(root, 'apps', 'web', 'dist', 'index.html')), 'apps/web/dist/index.html missing after launch');
      const sec = (a?: number, b?: number) => (a !== undefined && b !== undefined ? Math.round((b - a) / 100) / 10 : null);
      const timings = { npmCiSeconds: sec(stamp.install, stamp.build), buildSeconds: sec(stamp.build, stamp.start), totalToServeSeconds: Math.round(upMs / 100) / 10 };
      const lines = text.split(/\r?\n/).filter((l) => /Installing dependencies|Building the web UI|Starting Blackwall Lab|added \d+ packages|built in/i.test(l)).map((l) => l.trim().slice(0, 160));
      return { detail: `${copied} files copied (no node_modules/dist beforehand); log shows install+build lines; node_modules/.package-lock.json and apps/web/dist/index.html exist after; served on :${port} after ${(upMs / 1000).toFixed(0)} s (npm ci ${timings.npmCiSeconds ?? '?'} s, build ${timings.buildSeconds ?? '?'} s); GET / HTML with session meta; /api/setup completed=false`, evidence: { filesCopied: copied, secondsToServe: Math.round(upMs / 1000), timings, logLines: lines, setup } };
    } finally {
      // Stop only the node process that owns our port, then the batch wrapper, by PID.
      const pids = new Set<number>();
      const ns = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).stdout.split(/\r?\n/);
      for (const l of ns) { const m = new RegExp(`127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`).exec(l); if (m) pids.add(Number(m[1])); }
      for (const pid of pids) killTree(pid);
      if (child.pid && child.exitCode === null) killTree(child.pid);
    }
  });
}

try {
  await main();
} finally {
  for (const p of started) if (p.pid && p.exitCode === null) killTree(p.pid);
  const failed = checks.filter((c) => c.status === 'fail').length;
  const summary = { phase: 8, generatedAt: new Date().toISOString(), node: process.version, passed: checks.filter((c) => c.status === 'pass').length, failed, skipped: checks.filter((c) => c.status === 'skip').length, checks };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'gate-results.json'), JSON.stringify(summary, null, 2) + '\n');
  if (!ARGS.has('--keep')) { await sleep(500); rmSync(TMP, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }); } else console.log(`kept ${TMP}`);
  console.log(`\nphase08 release gate: ${summary.passed} passed, ${failed} failed, ${summary.skipped} skipped -> exports/phase08/gate-results.json`);
  process.exitCode = failed ? 1 : 0;
}
