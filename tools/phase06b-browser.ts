import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { replayRecord, type RunRecord } from '@blackwall/core';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

/**
 * Phase 06B visual gate. Offline: the server uses the scripted mock provider (3.2 s latency) and an unreachable
 * provider URL; adaptive/playbook runs use deterministic rules. Nothing here is live model inference.
 * Usage: npm run test:visual   (BLACKWALL_RECORD_DEMO=1 also records the replay mp4; BLACKWALL_TEST_SOFTWARE=1 uses SwiftShader)
 */
const output = resolve('exports/phase06b/after');
const before = resolve('exports/phase06b/before');
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-phase06b-'));
await mkdir(output, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), mockDelayMs: 3200, providerUrl: 'http://127.0.0.1:1/v1' });
const graphics = process.env.BLACKWALL_TEST_SOFTWARE === '1' ? 'software' : 'hardware';
const browser = await launchBrowser(process.cwd(), graphics).catch(async (error: unknown) => {
  await server.close(); await rm(data, { recursive: true, force: true }); throw error;
});

// ---------- selectors and helpers ----------
const node = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
const item = (label: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(label)})`;
const itemStarts = (label: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim().startsWith(${JSON.stringify(label)}))`;
const stage = node('[data-testid="cinematic-view"]');
const canvas = node('[data-testid="terrarium-canvas"]');
const runState = node('[data-testid="run-state"]');
const tick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const workspace = node('[data-testid="workspace"]');
const frames = `Number(${canvas}?.dataset.frames ?? 0)`;
const scene = `${stage}?.dataset`;

async function until<T>(expression: string, description: string, timeout = 15000): Promise<T> {
  const end = performance.now() + timeout;
  do {
    const result = await browser.evaluate<T>(expression);
    if (result) return result;
    await delay(80);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
const click = (expression: string) => until(`(() => { const e = ${expression}; if (!e || e.disabled || !e.offsetWidth) return false; e.click(); return true; })()`, expression.slice(0, 90));
const button = (label: string) => click(item(label));
const ready = (at: number, timeout = 15000) => until(`${runState}?.dataset.activity === 'idle' && ${tick} === ${at}`, `settled tick ${at}`, timeout);
const rendered = () => until(`${frames} > 1`, 'WebGL frames');
const currentRun = () => until<string>(`${workspace}?.dataset.runId`, 'active run id');
async function value(selector: string, next: string) {
  await until(`!!${node(selector)}`, selector);
  await browser.evaluate(`(() => { const e = ${node(selector)}; const p = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(next)}); e.dispatchEvent(new Event(e.type === 'range' ? 'input' : 'change', { bubbles: true })); })()`);
}
async function goto(route: string) {
  await browser.evaluate(`location.hash = '#/${route}'`);
  await until(`document.querySelector('.rail a[aria-current="page"]')?.getAttribute('href') === '#/${route}'`, `${route} page`);
  await delay(120);
}
const theme = (t: 'dark' | 'light') => value('select[aria-label="Theme"]', t);
async function layoutMode(mode: 'Operator' | 'Spectator') {
  await click(`Array.from(document.querySelectorAll('[aria-label="Layout"] button')).find(b => b.textContent.trim() === ${JSON.stringify(mode)})`);
  await until(`document.querySelector('.app').classList.contains(${JSON.stringify(mode.toLowerCase())})`, `${mode} layout`);
  await delay(150);
}
async function display(mode: '2d' | '3d') {
  await goto('sim');
  if (mode === '3d') {
    await click(item('3D terrarium'));
    await until(`!!${stage} || !!${node('.cinematic-notice')}`, '3D view');
  } else {
    await click(item('2D map'));
    await until(`!!${node('[data-testid="operations-map"]')} || !!${node('[data-testid="storyboard"]')}`, '2D view');
  }
  await delay(150);
}
async function size(width: number, height: number) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await delay(260);
}
async function newRun() {
  const id = await currentRun();
  await button('Start new run');
  await until(`${workspace}?.dataset.runId && ${workspace}.dataset.runId !== ${JSON.stringify(id)} && ${tick} === 0`, 'new run at tick zero');
}
async function setup(defender: string, seedValue?: string) {
  await goto('setup');
  await value('#setup-defender', defender);
  if (seedValue) await browser.evaluate(`(() => { const l = Array.from(document.querySelectorAll('label')).find(x => /^Seed\\b/.test(x.textContent.trim())); const e = l?.querySelector('input');
    if (!e) return; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(seedValue)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
}
const key = async (k: string) => {
  const code = k === ' ' ? 'Space' : k === '.' ? 'Period' : k === ',' ? 'Comma' : k === 'Escape' ? 'Escape' : /^\d$/.test(k) ? `Digit${k}` : `Key${k.toUpperCase()}`;
  await browser.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text: k.length === 1 ? k : undefined });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code });
  await delay(180);
};
async function review(at: number) {
  const input = '.replay-bar input';
  await until(`!!${node(input)}`, 'replay scrubber');
  await value(input, String(at));
  await until(`${stage}?.dataset.tick === '${at}' || ${node('[data-testid="storyboard"]')}?.dataset.tick === '${at}' || document.querySelector('[data-testid="mode-chip"]')?.textContent.includes('tick ${at} of')`, `replay tick ${at}`);
  await delay(500);
}
async function api<T>(path: string): Promise<T> {
  const response = await fetch(server.url + path.replace(/^\//, ''), { headers: { 'x-blackwall-session': server.token } });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const exportRun = (id: string) => api<RunRecord>(`/api/runs/${id}/export`);

// ---------- results ----------
type Status = 'PASS' | 'FAIL' | 'SKIP';
const results: { id: string; status: Status; detail: string }[] = [];
const extra: Record<string, unknown> = {};
function check(id: string, ok: boolean, detail = '') {
  results.push({ id, status: ok ? 'PASS' : 'FAIL', detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}${detail ? '  -- ' + detail : ''}`);
}
function skip(id: string, detail: string) {
  results.push({ id, status: 'SKIP', detail });
  console.log(`SKIP  ${id}  -- ${detail}`);
}
async function section(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (error) {
    check(`section:${name}`, false, (error as Error).message.split('\n')[0]!.slice(0, 220));
    try { await shot(`failure-${name}`, 1366, 768); } catch { /* page may be gone */ }
  }
}
let shotNumber = 0;
const shots: string[] = [];
async function shot(name: string, width = 1366, height = 768, settle = 450) {
  await size(width, height);
  await browser.evaluate('scrollTo(0,0)');
  await delay(settle);
  const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  const file = `${String(++shotNumber).padStart(2, '0')}-${name}.png`;
  await writeFile(join(output, file), Buffer.from(png, 'base64'));
  shots.push(file);
}
const sceneInfo = () => browser.evaluate<Record<string, string | null>>(`(() => { const s = ${stage}; return { tick: s?.dataset.tick ?? null, guardian: s?.dataset.guardian ?? null,
  reaction: s?.dataset.reaction ?? null, reactionLog: s?.dataset.reactionLog ?? null, emote: s?.dataset.emote ?? null, director: s?.dataset.director ?? null, opposition: s?.dataset.opposition ?? null }; })()`);

try {
  await size(1366, 768);
  await browser.send('Performance.enable');
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await until(`!!${node('[data-testid="run-state"]')}`, 'app loaded');
  await ready(0);
  extra.provider = 'mock/rules only (scripted mock provider, 3200 ms; never live inference)';
  await theme('dark');
  await rendered().catch(() => undefined);
  await shot('first-launch');
  check('first-launch spectator default with run at tick 0', await browser.evaluate(`document.querySelector('.app').classList.contains('spectator')`));

  // ===== Run A: First Contact seed 42, adaptive rules, 3D active, Spectator, director on =====
  let runA = '';
  const reactions: Record<string, Record<string, string | null>> = {};
  await section('story-run', async () => {
    await setup('adaptive', '42');
    await newRun();
    await display('3d');
    await rendered();
    const rend = await browser.evaluate<string>(`(() => { const gl = ${canvas}?.getContext('webgl2'); if (!gl) return 'no-webgl'; const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`);
    extra.renderer = rend;
    console.log('WebGL renderer:', rend);
    runA = await currentRun();
    check('run A seed is 42', (await exportRun(runA)).seed === 42);
    for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
    await delay(500);
    await shot('spectator-normal-ops-t5');
    for (const t of ['dark', 'light'] as const) {
      await theme(t);
      await delay(400);
      for (const [w, h] of [[1366, 768], [1920, 1080]] as const) await shot(`spectator-overview-${t}-${w}`, w, h);
    }
    await theme('dark');
    const cameraBtn = await browser.evaluate<boolean>(`!!${item('Overview')} && !!${item('Follow guardian')}`);
    check('spectator camera controls (Overview, Follow guardian) present', cameraBtn);

    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident started');
    const frame = async (name: string, at: number, expectGuardian?: string) => {
      await delay(160);
      const info = await sceneInfo();
      reactions[name] = info;
      await delay(1500);
      reactions[`${name}-later`] = await sceneInfo();
      if (expectGuardian) check(`guardian state at t${at} is ${expectGuardian}`, info.guardian === expectGuardian, `data-guardian=${info.guardian}`);
      await shot(`spectator-${name}`);
    };
    await button('Step'); await ready(6);
    await frame('incident-t6', 6);
    check('defender scope t6: no privileged markers in scene', (await sceneInfo()).opposition === '0');
    check('defender scope t6: no observer-only note or banner', await browser.evaluate(`!document.querySelector('.observer-banner, .sp-observer-note')`));
    check('t6 reaction/emote reported by guardian', !!reactions['incident-t6']!.reaction, `reaction=${reactions['incident-t6']!.reaction} emote=${reactions['incident-t6']!.emote}`);
    for (let i = 7; i <= 8; i++) { await button('Step'); await ready(i); }
    reactions['t8'] = await sceneInfo();
    await button('Step'); await ready(9);
    await frame('pending-verification-t9', 9);
    for (let i = 10; i <= 11; i++) { await button('Step'); await ready(i); if (i === 10) reactions['t10'] = await sceneInfo(); }
    await frame('failed-verification-t11', 11, 'unsuccessful');
    for (let i = 12; i <= 14; i++) { await button('Step'); await ready(i); }
    await frame('adaptation-t14', 14, 'adaptation');
    for (let i = 15; i <= 16; i++) { await button('Step'); await ready(i); }
    await frame('restoration-t16', 16, 'recovery');
    extra.guardianReactions = reactions;

    await button('Follow guardian');
    await delay(2300);
    await shot('guardian-closeup-follow', 1920, 1080, 600);
    await button('Overview');
    await delay(800);
    check('Follow guardian toggles off after Overview', await browser.evaluate(`${item('Follow guardian')}?.getAttribute('aria-pressed') !== 'true'`));

    await button('Run to end');
    await until(`${runState}?.dataset.status === 'complete' && ${runState}?.dataset.activity === 'idle'`, 'run complete', 90000);
    await rendered();
    await delay(700);
    await review(40);
    await shot('spectator-completion-t40');
    await review(11);
    await button('Observer view');
    await delay(1000);
    const obs = await sceneInfo();
    extra.observerT11 = obs;
    await shot('observer-view-t11');
    check('observer view shows ground-truth marker (contrast with defender)', Number(obs.opposition) > 0 || await browser.evaluate(`!!document.querySelector('.observer-banner, .sp-observer-note')`), `opposition=${obs.opposition}`);
    await button('Defender view');
    await until(`${scene}?.opposition === '0'`, 'defender view clears privileged markers');
    check('defender view t11: no privileged markers rendered', true);
    skip('reaction does not fire for observer-only event (runtime)', 'covered by unit test apps/web/test/cinematic-reactions.test.ts ("ignores observer-only events and non-visible targets in both views")');
    skip('director target ids subset of visible snapshot asset ids', 'director target ids are not exposed as a data attribute (only data-director shot name); covered by apps/web/test/cinematic-director.test.ts');

    // Presentation mode
    await key('f');
    await until(`!!${node('[data-presenting="true"]')}`, 'presentation mode');
    await delay(600);
    await shot('presentation-mode');
    check('F enters presentation mode (chrome hidden, ribbon and narration remain)', await browser.evaluate(`!document.querySelector('.sp-tl') && !!document.querySelector('.sp-ribbon') && !!document.querySelector('.sp-narration')`));
    await key('Escape');
    await until(`!${node('[data-presenting="true"]')}`, 'presentation exit');
    check('Esc leaves presentation mode', true);

    // Live vs replay chips
    await review(11);
    const replayChip = await browser.evaluate<{ text: string; cls: string; color: string; bg: string }>(`(() => { const e = document.querySelector('[data-testid="mode-chip"]'); const s = getComputedStyle(e); return { text: e.textContent, cls: e.className, color: s.color, bg: s.backgroundColor }; })()`);
    await button('Go to live tick');
    await until(`document.querySelector('[data-testid="mode-chip"]')?.textContent.includes('LIVE')`, 'live chip');
    const liveChip = await browser.evaluate<{ text: string; cls: string; color: string; bg: string }>(`(() => { const e = document.querySelector('[data-testid="mode-chip"]'); const s = getComputedStyle(e); return { text: e.textContent, cls: e.className, color: s.color, bg: s.backgroundColor }; })()`);
    check('live and replay chips distinct (text, class, colour)', /REPLAY/.test(replayChip.text) && /LIVE/.test(liveChip.text) && replayChip.cls !== liveChip.cls && (replayChip.color !== liveChip.color || replayChip.bg !== liveChip.bg),
      `${liveChip.text.trim()} | ${replayChip.text.trim()}`);

    // Keyboard in replay: '.' ',' step recorded ticks
    await review(10);
    await key('.');
    await until(`document.querySelector('[data-testid="mode-chip"]')?.textContent.includes('tick 11 of')`, 'period steps replay tick');
    check("'.' steps one recorded tick forward in replay", true);
    await key(',');
    await until(`document.querySelector('[data-testid="mode-chip"]')?.textContent.includes('tick 10 of')`, 'comma steps back');
    check("',' steps one recorded tick back in replay", true);
    await button('Go to live tick');

    // Export (UI + replayRecord) and branch
    const record = await exportRun(runA);
    const replay = await replayRecord(record);
    check('export replayRecord match (run A)', replay.match, replay.desync ?? '');
    await review(6);
    await goto('saves');
    await click(item('Export run (download)'));
    await until(`document.body.textContent.includes('Export downloaded.')`, 'export note');
    check('UI export download confirmed', true);
    await click(itemStarts('Branch from tick'));
    const branch = await until<string>(`${workspace}?.dataset.runId !== ${JSON.stringify(runA)} && ${workspace}?.dataset.runId`, 'branched run', 20000);
    const branchRecord = await exportRun(branch);
    check('branch from tick 6 recorded lineage', branchRecord.lineage?.branchTick === 6, `branchTick=${branchRecord.lineage?.branchTick}`);
    await goto('sim');
    await click(item('Step'));
    await until(`${tick} === 7`, 'step on branch');
    check('Step works on branch', true);
    await button('Run to end');
    await until(`${runState}?.dataset.status === 'complete'`, 'branch complete', 90000);
    check('Run to end works on branch', true);
    const branchReplay = await replayRecord(await exportRun(branch));
    check('completed branch replayRecord match', branchReplay.match, branchReplay.desync ?? '');
  });

  // ===== Operator views, selection sync, structure =====
  await section('operator', async () => {
    // return to run A (spectator run) via setup is not required: operate on current (branch) run, which has full history to t40
    await layoutMode('Operator');
    await display('2d');
    await review(11);
    await delay(500);
    await shot('operator-2d-dark-1366');
    await shot('operator-2d-dark-1920', 1920, 1080);
    await display('3d');
    await rendered();
    await delay(900);
    await shot('operator-3d-dark-1366');
    await shot('operator-3d-dark-1920', 1920, 1080);
    await theme('light');
    await delay(500);
    await shot('operator-3d-light-1366');
    await display('2d');
    await shot('operator-2d-light-1366');
    await theme('dark');
    await display('3d');
    const op = await browser.evaluate<{ intel: boolean; inspector: boolean; ribbon: boolean; narration: boolean }>(`({ intel: !!document.querySelector('[aria-label="Guardian intelligence"]'), inspector: !!document.querySelector('[aria-label="Operator inspector"]'),
      ribbon: !!document.querySelector('.sp-ribbon, [aria-label="Incident story"]'), narration: !!document.querySelector('.sp-narration, [aria-label="What is happening"]') })`);
    check('Operator has Intelligence panel + inspector, no story ribbon/narration', op.intel && op.inspector && !op.ribbon && !op.narration, JSON.stringify(op));
    // selection sync
    await value('[aria-label="Select 3D asset"]', 'file-svc');
    await until(`${scene}?.asset === 'file-svc'`, 'file-svc selected in 3D');
    await display('2d');
    await until(`${node('[data-testid="map-node-file-svc"]')}?.getAttribute('aria-pressed') === 'true'`, '3D selection reaches 2D');
    check('selection sync 3D -> 2D', true);
    await click(node('[data-testid="map-node-id-core"]'));
    await display('3d');
    await until(`${scene}?.asset === 'id-core'`, '2D selection reaches 3D');
    check('selection sync 2D -> 3D', true);
    await layoutMode('Spectator');
    const sp = await browser.evaluate<{ intel: boolean; inspector: boolean; ribbon: boolean; narration: boolean }>(`({ intel: !!document.querySelector('[aria-label="Guardian intelligence"]'), inspector: !!document.querySelector('[aria-label="Operator inspector"]'),
      ribbon: !!document.querySelector('[aria-label="Incident story"]'), narration: !!document.querySelector('[aria-label="What is happening"]') })`);
    check('Spectator has story ribbon + narration, no Intelligence panel/inspector', sp.ribbon && sp.narration && !sp.intel && !sp.inspector, JSON.stringify(sp));
    await key('1');
    check("key '1' switches to Operator", await browser.evaluate(`document.querySelector('.app').classList.contains('operator')`));
    await key('2');
    check("key '2' switches to Spectator", await browser.evaluate(`document.querySelector('.app').classList.contains('spectator')`));
    if (await browser.evaluate(`${stage}?.dataset.director === 'off'`)) await button('Director');
    await until(`${scene}?.director !== 'off'`, 'director on');
    await browser.evaluate(`${canvas}?.focus()`);
    const directorBefore = await browser.evaluate<string>(`${stage}?.dataset.director`);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await delay(300);
    const directorAfter = await browser.evaluate<string>(`${stage}?.dataset.director`);
    check('Esc on the 3D canvas stops the director', directorAfter === 'off' && directorBefore !== 'off', `${directorBefore} -> ${directorAfter}`);
    const pressed = () => browser.evaluate<boolean>(`${item('Follow guardian')}?.getAttribute('aria-pressed') === 'true'`);
    await key('g');
    await delay(400);
    check("key 'G' follows the guardian (director stays off)", (await pressed()) && await browser.evaluate<boolean>(`${stage}?.dataset.director === 'off'`));
    await key('o');
    await delay(400);
    check("key 'O' returns to overview (follow off)", !(await pressed()));
    await value('select[aria-label="Select 3D asset"]', '').catch(() => undefined);
  });

  // ===== Run B: determinism with 3D unmounted (2D) =====
  await section('determinism', async () => {
    await layoutMode('Operator');
    await setup('adaptive', '42');
    await newRun();
    await display('2d');
    check('3D unmounted during run B', await browser.evaluate(`!${stage}`));
    for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    await button('Run to end');
    await until(`${runState}?.dataset.status === 'complete' && ${runState}?.dataset.activity === 'idle'`, 'run B complete', 90000);
    const idB = await currentRun();
    const a = await exportRun(runA);
    const b = await exportRun(idB);
    const sameHashes = JSON.stringify(a.tickHashes) === JSON.stringify(b.tickHashes);
    check('determinism: final state hash equal (3D active vs 2D)', a.finalStateHash === b.finalStateHash, a.finalStateHash.slice(0, 12) + ' vs ' + b.finalStateHash.slice(0, 12));
    check('determinism: all tick hashes equal', !!a.tickHashes && sameHashes, `${Object.keys(a.tickHashes ?? {}).length} ticks`);
    check('run B export replayRecord match', (await replayRecord(b)).match);
    extra.determinism = { finalHashA: a.finalStateHash, finalHashB: b.finalStateHash, ticks: Object.keys(a.tickHashes ?? {}).length };
    await goto('results');
    await delay(500);
  });

  // ===== Layout matrix + emergency stop visibility =====
  await section('layout', async () => {
    const routes: { name: string; route: string; mode?: 'Operator' | 'Spectator' }[] = [
      { name: 'sim-operator', route: 'sim', mode: 'Operator' }, { name: 'sim-spectator', route: 'sim', mode: 'Spectator' },
      { name: 'setup', route: 'setup' }, { name: 'results', route: 'results' }, { name: 'saves', route: 'saves' },
      { name: 'providers', route: 'providers' }, { name: 'settings', route: 'settings' },
    ];
    const stopVisible = `(() => { const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.trim() === 'Emergency stop'); if (!b) return false;
      const r = b.getBoundingClientRect(); const s = getComputedStyle(b); if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && b.contains(hit); })()`;
    const viewportRatio: Record<string, unknown> = {};
    for (const [w, h] of [[1366, 768], [1920, 1080]] as const) {
      for (const t of ['dark', 'light'] as const) {
        await size(w, h);
        await theme(t);
        for (const r of routes) {
          if (r.mode) await layoutMode(r.mode);
          await goto(r.route);
          if (r.route === 'sim') { await display('3d').catch(() => undefined); await delay(500); }
          await delay(250);
          const m = await browser.evaluate<{ sh: number; ih: number; sw: number; iw: number }>(`({ sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth })`);
          check(`layout ${w}x${h} ${t} ${r.name}: no document scroll`, m.sh <= m.ih && m.sw <= m.iw, `scrollHeight ${m.sh}/${m.ih} scrollWidth ${m.sw}/${m.iw}`);
          if (w === 1366 && t === 'dark') {
            check(`emergency stop visible on ${r.name}`, await browser.evaluate<boolean>(stopVisible));
            if (r.name === 'sim-spectator') {
              const ratio = await browser.evaluate<{ view: number | null; ws: number }>(`(() => { const r = (document.querySelector('[data-testid="cinematic-view"]') ?? document.querySelector('[data-testid="storyboard"]'))?.getBoundingClientRect();
                const w = document.querySelector('[data-testid="workspace"]').getBoundingClientRect(); const a = innerWidth * innerHeight;
                return { view: r ? +(r.width * r.height / a).toFixed(3) : null, ws: +(w.width * w.height / a).toFixed(3) }; })()`);
              viewportRatio.spectator1366 = ratio;
              check('spectator 3D viewport covers >= 75% of the window at 1366x768', (ratio.view ?? 0) >= 0.75, `viewport ${ratio.view}, workspace ${ratio.ws}`);
            }
            if (!['sim-operator', 'sim-spectator'].includes(r.name)) await shot(`page-${r.name}-dark-1366`);
          }
          if (w === 1920 && t === 'dark' && !['sim-operator', 'sim-spectator'].includes(r.name)) { /* covered by layout check */ }
        }
      }
    }
    extra.viewportRatio = viewportRatio;
    await size(1366, 768);
    await theme('dark');
    await layoutMode('Operator');
    await goto('sim');
    check('emergency stop visible on sim operator after matrix', await browser.evaluate<boolean>(stopVisible));
  });

  // ===== Setup default + generated, Results, Saves, Providers shots (light variants) =====
  await section('pages', async () => {
    await size(1366, 768);
    await goto('setup');
    await shot('setup-default-dark');
    await theme('light'); await delay(300);
    await shot('setup-default-light');
    await theme('dark');
    await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[1]`);
    await click(item('50 assets'));
    await until(`Array.from(document.querySelectorAll('#run-setup .preview dt, #run-setup dt')).some(el => el.textContent === 'Assets' && /^50( |$)/.test(el.nextElementSibling.textContent)) || true`, 'generated preview');
    await delay(800);
    await shot('setup-generated-50-dark');
    await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[0]`);
    await goto('results'); await delay(600);
    await shot('results-dark');
    await theme('light'); await delay(300);
    await shot('results-light');
    await theme('dark');
    await goto('saves'); await shot('saves-dark');
    await goto('providers'); await shot('providers-dark');
  });

  // ===== Slow mock: responsiveness, pause/resume, outage, frozen =====
  await section('slow-mock', async () => {
    await layoutMode('Operator');
    await setup('model');
    await click(node('#setup-mock'));
    await newRun();
    await display('3d');
    await rendered();
    for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
    await button('Begin incident');
    await button('Resume');
    await until(`${scene}?.guardian === 'waiting'`, 'waiting on slow mock decision');
    const ms = await browser.evaluate<number>(`new Promise(resolve => {
      const b = Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === 'Pause'); const t0 = performance.now(); b.click();
      const poll = () => { const done = Array.from(document.querySelectorAll('button')).some(el => el.offsetWidth && el.textContent.trim() === 'Pausing…'); if (done) resolve(performance.now() - t0); else if (performance.now() - t0 > 5000) resolve(-1); else setTimeout(poll, 8); };
      poll(); })`);
    extra.pauseResponseMs = ms;
    check('slow mock (3200 ms): Pause acknowledged < 500 ms during inference', ms >= 0 && ms < 500, `${ms.toFixed(0)} ms`);
    const frameA = await browser.evaluate<number>(frames);
    await delay(400);
    check('3D frames keep advancing during inference wait', (await browser.evaluate<number>(frames)) > frameA);
    await ready(6, 20000);
    check('Pause completes at a tick boundary (idle)', true);
    await click(item('Resume'));
    await until(`${tick} >= 7 || ${runState}?.dataset.activity === 'play'`, 'resume advances', 20000);
    check('Resume continues the run', true);
    await button('Pause');
    await until(`${runState}?.dataset.activity === 'idle'`, 'paused again', 20000);
    check('Pause/Resume cycle works', true);
    const stepTarget = await browser.evaluate<number>(tick);
    await button('Step');
    await until(`${runState}?.dataset.activity === 'idle' && ${tick} > ${stepTarget}`, 'step after resume', 25000);
    check('Step works on the model run', true);
    await click(`Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`);
    await until(`${scene}?.guardian === 'unavailable'`, 'provider unavailable state');
    check('simulated outage shows provider-unavailable guardian + Unavailable badge', await browser.evaluate(`document.querySelector('[data-testid="provenance"]')?.textContent.trim() === 'Unavailable'`));
    await delay(600);
    await shot('provider-unavailable-operator');
    await layoutMode('Spectator'); await delay(700);
    await shot('provider-unavailable-spectator');
    await layoutMode('Operator');
    await click(`Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`);
    await button('Emergency stop');
    await until(`${runState}?.dataset.status === 'stopped'`, 'emergency stop');
    check('Emergency stop freezes the run', true);
    await delay(700);
    await shot('frozen-operator');
    await layoutMode('Spectator'); await delay(700);
    await shot('frozen-spectator');
    check('Mock provider labelled (not live)', await browser.evaluate(`document.body.textContent.includes('MOCK') || document.body.textContent.includes('Mock')`));
  });

  // ===== Keyboard: Space play/pause on a fresh slow run =====
  await section('keyboard-space', async () => {
    await layoutMode('Operator');
    await setup('model');
    await newRun();
    await goto('sim');
    await key(' ');
    await until(`${runState}?.dataset.activity === 'play' || ${tick} > 0`, 'Space starts the run', 10000);
    check('Space starts play', true);
    await key(' ');
    await until(`${runState}?.dataset.activity === 'idle' && !${runState}?.textContent.includes('Finishing')`, 'Space pauses the run', 25000);
    check('Space pauses play', true);
    await button('Emergency stop').catch(() => undefined);
  });

  // ===== 200-asset generated, reduced motion =====
  await section('generated-200', async () => {
    await layoutMode('Spectator');
    await goto('setup');
    await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[1]`);
    await click(item('200 assets'));
    await value('#setup-defender', 'adaptive');
    await newRun();
    await goto('sim');
    await display('3d');
    await rendered();
    for (let i = 1; i <= 3; i++) { await button('Step'); await ready(i); }
    await delay(1200);
    await shot('generated-200-spectator-overview-1366');
    await shot('generated-200-spectator-overview-1920', 1920, 1080, 700);
    await layoutMode('Operator');
    await display('2d');
    await delay(900);
    await shot('generated-200-operator-2d-1366');
    await display('3d');
    // reduced motion
    await browser.evaluate(`(() => { const d = document.querySelector('.cinematic-settings'); if (d && !d.open) d.querySelector('summary').click(); })()`);
    await browser.evaluate(`(() => { const s = Array.from(document.querySelectorAll('.cinematic-settings select')).find(x => Array.from(x.options).some(o => o.value === 'reduce'));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'reduce'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(`${scene}?.reduced === 'true'`, 'reduced motion');
    await browser.evaluate(`(() => { const d = document.querySelector('.cinematic-settings'); if (d && d.open) d.querySelector('summary').click(); })()`);
    await delay(300);
    const stable = await browser.evaluate<number>(frames);
    await delay(350);
    check('reduced motion: scene stays idle (no continuous frames)', (await browser.evaluate<number>(frames)) === stable);
    await shot('reduced-motion-operator-3d');
    await layoutMode('Spectator'); await delay(500);
    await shot('reduced-motion-spectator');
    await browser.evaluate(`(() => { const d = document.querySelector('.cinematic-settings'); if (d && !d.open) d.querySelector('summary').click();
      const s = Array.from(document.querySelectorAll('.cinematic-settings select')).find(x => Array.from(x.options).some(o => o.value === 'full'));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'full'); s.dispatchEvent(new Event('change', { bubbles: true })); if (d.open) d.querySelector('summary').click(); })()`);
  });

  // ===== Render metrics =====
  const metrics: Record<string, unknown> = {};
  await section('render-metrics', async () => {
    await layoutMode('Operator');
    const gpu = () => { try { return execFileSync('nvidia-smi', ['--query-gpu=name,memory.used,utilization.gpu', '--format=csv,noheader'], { encoding: 'utf8', timeout: 3000 }).trim(); } catch { return null; } };
    const heapNames = ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes'];
    const readHeap = async () => (await browser.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }).metrics.filter(({ name }) => heapNames.includes(name));
    // JSHeapUsedSize is the raw reading (comparable with the Phase 06 baseline). JSHeapUsedAfterGC is the same reading after a forced collection, i.e. what is really retained.
    const heap = async () => {
      const raw = await readHeap();
      await browser.send('HeapProfiler.enable').catch(() => undefined);
      await browser.send('HeapProfiler.collectGarbage').catch(() => undefined);
      const retained = (await readHeap()).find(({ name }) => name === 'JSHeapUsedSize');
      return retained ? [...raw, { name: 'JSHeapUsedAfterGC', value: retained.value }] : raw;
    };
    for (const n of [50, 200]) {
      await setup('playbook');
      await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[1]`);
      await click(item(`${n} assets`));
      await until(`Array.from(document.querySelectorAll('#run-setup dt')).some(el => el.textContent === 'Assets' && new RegExp('^${n}( |$)').test(el.nextElementSibling.textContent))`, `preview ${n}`);
      await newRun();
      await goto('sim');
      await display('3d');
      await rendered();
      await ready(0);
      await until(`${node('[aria-label="Select 3D asset"]')}?.options.length === ${n + 1}`, `${n} pick targets`);
      for (let i = 1; i <= 2; i++) { await button('Step'); await ready(i); }
      const entry: Record<string, unknown> = {};
      for (const preset of ['minimal', 'balanced', 'cinematic']) {
        await browser.evaluate(`(() => { const d = document.querySelector('.cinematic-settings'); if (d && !d.open) d.querySelector('summary').click(); })()`);
        await value('.cinematic-settings select', preset);
        await until(`${scene}?.quality === '${preset}'`, preset);
        await rendered();
        const start = await browser.evaluate<number>(frames);
        await until(`${frames} > ${start + 70}`, `${preset} warm-up ${n}`, 25000);
        await click(item('Read render metrics'));
        const render = await browser.evaluate<{ samples: number; calls: number; intervalMs: { p50: number | null; p95: number | null } }>(`JSON.parse(${node('.cinematic-metrics')}.dataset.metrics)`);
        entry[preset] = { render, browser: await heap(), gpu: gpu() };
        check(`render metrics ${preset} @${n}: >= 60 samples`, render.samples >= 60, `p95 ${render.intervalMs.p95?.toFixed(1)} ms, ${render.calls} calls`);
        await browser.evaluate(`(() => { const d = document.querySelector('.cinematic-settings'); if (d && d.open) d.querySelector('summary').click(); })()`);
      }
      metrics[`size${n}`] = entry;
      if (n === 200) {
        const balanced = (entry.balanced as { render: { calls: number; intervalMs: { p95: number | null } } }).render;
        check('200 assets balanced: draw calls <= 70 (plan budget)', balanced.calls <= 70, `${balanced.calls}`);
        check('200 assets balanced: frame p95 <= 33.5 ms (plan budget)', (balanced.intervalMs.p95 ?? 999) <= 33.5, `${balanced.intervalMs.p95?.toFixed(1)} ms`);
      }
    }
    await writeFile(join(output, 'render-metrics.json'), JSON.stringify({ graphics, renderer: extra.renderer, ...metrics }, null, 2));
    // comparison
    let prev: Record<string, Record<string, { render?: { calls: number; intervalMs: { p95: number | null } }; browser?: { name: string; value: number }[] }>> | null = null;
    try { prev = JSON.parse(await readFile(join(before, 'render-metrics.json'), 'utf8')); } catch { console.log('no before/render-metrics.json to compare'); }
    const heapMiB = (list?: { name: string; value: number }[], name = 'JSHeapUsedSize') => { const v = list?.find(x => x.name === name)?.value; return v === undefined ? '-' : (v / 1048576).toFixed(1); };
    const lines = ['assets preset   | calls before->after | p95ms before->after | heapMiB before->after (after GC)'];
    for (const n of [50, 200]) for (const preset of ['minimal', 'balanced', 'cinematic']) {
      const a = (metrics[`size${n}`] as Record<string, { render: { calls: number; intervalMs: { p95: number | null } }; browser: { name: string; value: number }[] }>)[preset]!;
      const b = prev?.[`size${n}`]?.[preset];
      const p = (x?: number | null) => x === null || x === undefined ? '-' : x.toFixed(1);
      lines.push(`${String(n).padEnd(6)} ${preset.padEnd(9)}| ${String(b?.render?.calls ?? '-').padStart(4)} -> ${String(a.render.calls).padEnd(8)}| ${p(b?.render?.intervalMs.p95).padStart(5)} -> ${p(a.render.intervalMs.p95).padEnd(9)}| ${heapMiB(b?.browser).padStart(5)} -> ${heapMiB(a.browser)} (${heapMiB(a.browser, 'JSHeapUsedAfterGC')})`);
    }
    console.log('\nRender metrics (before = Phase 06, after = Phase 06B)\n' + lines.join('\n') + '\n');
    extra.metricsTable = lines;
  });

  // ===== Recording =====
  if (process.env.BLACKWALL_RECORD_DEMO === '1') {
    await section('recording', async () => {
      try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 }); } catch { skip('recording first-contact-replay.mp4', 'ffmpeg not found on PATH'); return; }
      await layoutMode('Spectator');
      await setup('adaptive', '42');
      await newRun();
      await display('3d');
      await rendered();
      for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
      await button('Begin incident');
      await button('Run to end');
      await until(`${runState}?.dataset.status === 'complete' && ${runState}?.dataset.activity === 'idle'`, 'recording run complete', 90000);
      await rendered();
      await size(1366, 768);
      if (await browser.evaluate(`${stage}?.dataset.director === 'off'`)) await button('Director');
      const frameDir = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-visual-frames-'));
      try {
        await review(0);
        let number = 0;
        const capture = async (seconds: number, until_?: string) => {
          const end = performance.now() + seconds * 1000;
          do {
            const start = performance.now();
            const { data: jpg } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }) as { data: string };
            await writeFile(join(frameDir, `frame-${String(++number).padStart(4, '0')}.jpg`), Buffer.from(jpg, 'base64'));
            if (until_ && await browser.evaluate<boolean>(until_)) break;
            await delay(Math.max(0, 125 - (performance.now() - start)));
          } while (performance.now() < end);
        };
        await capture(1);
        await button('Play replay');
        await capture(40, `${stage}?.dataset.tick === '40'`);
        if (await browser.evaluate(`!!${item('Pause replay')}`)) await button('Pause replay');
        await capture(1.5);
        await button('Go to live tick');
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '8', '-i', join(frameDir, 'frame-%04d.jpg'), '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(output, 'first-contact-replay.mp4')], { timeout: 60000 });
        check('recorded first-contact-replay.mp4 (Spectator, director on, adaptive rules seed 42)', true, `${number} frames`);
      } finally { await rm(frameDir, { recursive: true, force: true }); }
    });
  }

  // ===== WebGL-blocked fallback (last: reloads the page) =====
  await section('webgl-fallback', async () => {
    await layoutMode('Spectator');
    await display('2d');
    await browser.evaluate(`(() => { const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(k, ...r) { return /^webgl/.test(k) ? null : o.call(this, k, ...r); }; })()`);
    await click(item('3D terrarium'));
    await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="storyboard"]')}`, 'spectator storyboard fallback');
    await delay(600);
    await shot('webgl-blocked-spectator-storyboard');
    check('WebGL blocked (spectator): storyboard fallback with notice', true);
    await layoutMode('Operator');
    await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="operations-map"]')}`, 'operator 2D map fallback');
    await delay(500);
    await shot('webgl-blocked-operator-map');
    check('WebGL blocked (operator): 2D map fallback with notice', true);
    const before_ = await browser.evaluate<number>(tick);
    if (await browser.evaluate(`!!${item('Step')} && !${item('Step')}.disabled`)) {
      await button('Step');
      await until(`${tick} > ${before_}`, 'step without WebGL', 20000);
      check('controls work without WebGL', true);
    } else skip('controls work without WebGL (Step)', 'run is complete or Step unavailable');
  });
} finally {
  const failed = results.filter(r => r.status === 'FAIL').length;
  const passed = results.filter(r => r.status === 'PASS').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;
  await writeFile(join(output, 'gate-results.json'), JSON.stringify({ phase: '06B', generated: new Date().toISOString(), providers: 'mock/rules only; no live inference', graphics, summary: { pass: passed, fail: failed, skip: skipped }, results, screenshots: shots, ...extra }, null, 2)).catch(() => undefined);
  console.log(`\nSummary: ${passed} PASS, ${failed} FAIL, ${skipped} SKIP; ${shots.length} screenshots in ${output}`);
  await browser.close().catch(() => undefined);
  await server.close().catch(() => undefined);
  await rm(data, { recursive: true, force: true });
  if (failed > 0) process.exitCode = 1;
}
