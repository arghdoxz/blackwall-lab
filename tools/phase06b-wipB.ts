import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

// Phase 06B stream B work-in-progress capture and render metrics. Offline: mock provider, loopback only.
const output = resolve('exports/phase06b/wip-B2');
const only = process.env.WIPB_ONLY ?? '';
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-wipb-'));
await mkdir(output, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), mockDelayMs: 1500, providerUrl: 'http://127.0.0.1:1/v1' });
const browser = await launchBrowser(process.cwd(), process.env.BLACKWALL_TEST_SOFTWARE === '1' ? 'software' : 'hardware').catch(async (error: unknown) => {
  await server.close(); await rm(data, { recursive: true, force: true }); throw error;
});

const node = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
const item = (label: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(label)})`;
const canvas = node('[data-testid="terrarium-canvas"]');
const stage = node('[data-testid="cinematic-view"]');
const runState = node('[data-testid="run-state"]');
const tick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const workspace = node('[data-testid="workspace"]');
const frames = `Number(${canvas}?.dataset.frames ?? 0)`;

async function until<T>(expression: string, description: string, timeout = 15000): Promise<T> {
  const end = performance.now() + timeout;
  do { const r = await browser.evaluate<T>(expression); if (r) return r; await delay(80); } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
const click = (expression: string) => until(`(() => { const e = ${expression}; if (!e || e.disabled || !e.offsetWidth) return false; e.click(); return true; })()`, expression);
const button = (label: string) => click(item(label));
const ready = (at: number) => until(`${runState}?.dataset.activity === 'idle' && ${tick} === ${at}`, `settled tick ${at}`);
const rendered = () => until(`${frames} > 1`, 'WebGL frames');
async function goto(route: string) {
  await browser.evaluate(`location.hash = '#/${route}'`);
  await until(`document.querySelector('.rail a[aria-current="page"]')?.getAttribute('href') === '#/${route}'`, `${route} page`);
}
async function value(selector: string, next: string) {
  await until(`!!${node(selector)}`, selector);
  await browser.evaluate(`(() => { const e = ${node(selector)}; const p = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(next)}); e.dispatchEvent(new Event(e.type === 'range' ? 'input' : 'change', { bubbles: true })); })()`);
}
async function newRun() {
  const id = await until<string>(`${workspace}?.dataset.runId`, 'run id');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId && ${workspace}.dataset.runId !== ${JSON.stringify(id)} && ${tick} === 0`, 'new run');
  await rendered();
}
async function review(at: number) {
  const input = '.replay-bar input';
  const current = await browser.evaluate<number>(`Number(${node(input)}.value)`);
  if (Math.abs(at - current) === 1) await click(node(`[aria-label="${at > current ? 'Next' : 'Previous'} recorded tick"]`));
  else if (current !== at) await value(input, String(at));
  await until(`${stage}?.dataset.tick === '${at}'`, `replay tick ${at}`);
}
async function shot(name: string, width = 1920, height = 1080) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate('scrollTo(0,0)');
  await delay(900);
  const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(join(output, `${name}.png`), Buffer.from(png, 'base64'));
  const info = await browser.evaluate<string>(`JSON.stringify({ reaction: ${stage}?.dataset.reaction, emote: ${stage}?.dataset.emote, director: ${stage}?.dataset.director, guardian: ${stage}?.dataset.guardian })`);
  console.log('wrote', `${name}.png`, info);
}
async function preset(value: string) {
  await click(node('.cinematic-settings summary'));
  await value_('.cinematic-settings select', value);
  await until(`${stage}?.dataset.quality === '${value}'`, value);
  await click(node('.cinematic-settings summary'));
  await rendered();
}
const value_ = value;

async function benchmark(size: number) {
  await goto('setup');
  await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[1]`);
  await button(`${size} assets`);
  await until(`Array.from(document.querySelectorAll('#run-setup .preview dt')).some(el => el.textContent === 'Assets' && new RegExp('^${size}( |$)').test(el.nextElementSibling.textContent))`, `preview ${size}`);
  await newRun();
  await ready(0);
  await until(`${node('[aria-label="Select 3D asset"]')}.options.length === ${size + 1}`, `${size} asset targets`);
  for (let i = 1; i <= 2; i++) { await button('Step'); await ready(i); }
  const results: Record<string, unknown> = {};
  for (const name of ['minimal', 'balanced', 'cinematic']) {
    await preset(name);
    const start = await browser.evaluate<number>(frames);
    await until(`${frames} > ${start + 80}`, `${name} warm-up ${size}`, 25000);
    await click(node('.cinematic-settings summary'));
    await button('Read render metrics');
    results[name] = await browser.evaluate(`JSON.parse(${node('.cinematic-metrics')}.dataset.metrics)`);
    await click(node('.cinematic-settings summary'));
    if (size === 200) await shot(`generated-200-${name}`);
  }
  return results;
}

try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  await rendered();
  await value('.top nav select', 'dark');
  if (!only || only === 'story') {
    await goto('setup');
    await value('#setup-defender', 'adaptive');
    await newRun();
    for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
    await shot('01-normal-ops');
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    await button('Step'); await ready(6);
    await shot('02-incident');
    await value('[aria-label="Select 3D asset"]', 'file-svc');
    await button('Focus asset');
    await delay(1500);
    await shot('03-asset-closeup');
    await button('Overview');
    await delay(1500);
    await shot('04-overview');
    await button('Run to end');
    await ready(40);
    await review(11); await shot('05-failed-verification-t11');
    await review(14); await shot('06-adaptation-t14');
    await review(16); await shot('07-restoration-t16');
    await button('Follow guardian');
    await delay(2200);
    await shot('08-guardian-closeup');
    await button('Overview');
    await delay(1500);
    await value('.top nav select', 'light');
    await delay(600);
    await review(6); await shot('09-light-incident-overview');
    await review(11); await shot('10-light-failed-t11');
    await value('.top nav select', 'dark');
    await delay(400);
  }
  if (!only || only === 'inc200') {
    await goto('setup');
    await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[1]`);
    await button('200 assets');
    await value('#setup-defender', 'adaptive');
    await newRun();
    await ready(0);
    for (let i = 1; i <= 3; i++) { await button('Step'); await ready(i); }
    await delay(800);
    await shot('20-200-normal');
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    await button('Run to end');
    await ready(40);
    for (const t of [6, 8, 11, 14, 16]) { await review(t); await delay(300); await shot(`21-200-t${t}`); }
    await review(11);
    await button('Follow guardian');
    await delay(2500);
    await shot('22-200-follow-t11');
    await button('Overview');
  }
  if (!only || only === 'director') {
    await goto('setup');
    await click(`Array.from(document.querySelectorAll('input[name="orgpreset"]'))[0]`);
    await value('#setup-defender', 'adaptive');
    await newRun();
    await ready(0);
    if (await browser.evaluate<string>(`${stage}?.dataset.director`) === 'off') {
      await browser.evaluate(`(() => { const d = ${node('.cinematic-settings')}; if (!d.open) d.querySelector('summary').click(); })()`);
      await click(`Array.from(document.querySelectorAll('.cinematic-settings input[type=checkbox]')).find(el => el.parentElement.textContent.includes('Camera director'))`);
      await browser.evaluate(`(() => { const d = ${node('.cinematic-settings')}; if (d.open) d.querySelector('summary').click(); })()`);
    }
    const enabled = await browser.evaluate<string>(`${stage}?.dataset.director`);
    console.log('director enabled attr', enabled);
    for (let i = 1; i <= 4; i++) { await button('Step'); await ready(i); }
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    const trace: string[] = [];
    for (let i = 5; i <= 17; i++) {
      await button('Step'); await ready(i);
      for (let k = 0; k < 9; k++) {
        await delay(450);
        const v = await browser.evaluate<string>(`${stage}?.dataset.director + '|' + ${stage}?.dataset.reaction`);
        if (trace[trace.length - 1] !== `t${i}:${v}`) trace.push(`t${i}:${v}`);
        if (k === 3 && [6, 9, 11, 14, 16].includes(i)) await shot(`30-director-t${i}`);
      }
    }
    console.log('director trace', trace.join(' '));
  }
  if (!only || only === 'bench') {
    const performance = { size50: await benchmark(50), size200: await benchmark(200) };
    await writeFile(join(output, 'render-metrics.json'), JSON.stringify(performance, null, 2));
    console.log(JSON.stringify(Object.fromEntries(Object.entries(performance).map(([k, v]) => [k, Object.fromEntries(Object.entries(v as Record<string, { calls: number; intervalMs: { p95: number | null } }>).map(([p, m]) => [p, { calls: m.calls, p95: m.intervalMs.p95 }]))]))));
  }
} catch (error) {
  try { await shot('failure'); } catch { /* none */ }
  throw error;
} finally {
  await browser.close(); await server.close(); await rm(data, { recursive: true, force: true });
}
