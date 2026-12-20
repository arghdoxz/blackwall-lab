import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

// Baseline capture of the pre-redesign UI. Offline: mock provider, unreachable provider URL, loopback only.
const output = resolve('exports/phase06b/before');
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-phase06b-'));
await mkdir(output, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), mockDelayMs: 1500, providerUrl: 'http://127.0.0.1:1/v1' });
const browser = await launchBrowser(process.cwd(), process.env.BLACKWALL_TEST_SOFTWARE === '1' ? 'software' : 'hardware').catch(async (error: unknown) => {
  await server.close(); await rm(data, { recursive: true, force: true }); throw error;
});

const node = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
const item = (label: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(label)})`;
const canvas = node('[data-testid="terrarium-canvas"]');
const runState = node('[data-testid="run-state"]');
const tick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const workspace = node('[data-testid="workspace"]');
const frames = `Number(${canvas}?.dataset.frames ?? 0)`;
const outage = `Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`;
const skipped: string[] = [];

async function until<T>(expression: string, description: string, timeout = 12000): Promise<T> {
  const end = performance.now() + timeout;
  do { const r = await browser.evaluate<T>(expression); if (r) return r; await delay(80); } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
const click = (expression: string) => until(`(() => { const e = ${expression}; if (!e || e.disabled || !e.offsetWidth) return false; e.click(); return true; })()`, expression);
const button = (label: string) => click(item(label));
const ready = (at: number) => until(`${runState}?.dataset.activity === 'idle' && ${tick} === ${at}`, `settled tick ${at}`);
const rendered = () => until(`${frames} > 1`, 'WebGL frames');
async function value(selector: string, next: string) {
  await until(`!!${node(selector)}`, selector);
  await browser.evaluate(`(() => { const e = ${node(selector)}; const p = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(next)}); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}
async function newRun() {
  const id = await until<string>(`${workspace}?.dataset.runId`, 'run id');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId && ${workspace}.dataset.runId !== ${JSON.stringify(id)} && ${tick} === 0`, 'new run');
}
async function shot(name: string, width: number, opts: { scroll?: string; full?: boolean } = {}) {
  const height = width === 1920 ? 1080 : 768;
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate(opts.scroll ? `${node(opts.scroll)}.scrollIntoView({ block: 'start' })` : 'scrollTo(0,0)');
  await delay(400);
  const params: Record<string, unknown> = { format: 'png' };
  if (opts.full) {
    const h = await browser.evaluate<number>('document.documentElement.scrollHeight');
    await browser.send('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 1, mobile: false });
    await delay(400);
    params.captureBeyondViewport = true;
  }
  const { data: png } = await browser.send('Page.captureScreenshot', params) as { data: string };
  await writeFile(join(output, `b-${name}.png`), Buffer.from(png, 'base64'));
  console.log('wrote', `b-${name}.png`);
}

try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  await rendered();
  await button('Operator');
  await value('.top nav select', 'dark');
  await newRun();
  await shot('setup-1366', 1366, { scroll: '#run-setup' });
  await shot('saves-1366', 1366, { scroll: '#run-files' });
  await shot('providers-1366', 1366, { scroll: '#provider-settings' });
  await button('2D map');
  await until(`!!${node('[data-testid="operations-map"]')}`, '2D map');
  for (let i = 1; i <= 3; i++) { await button('Step'); await ready(i); }
  await button('Begin incident');
  await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
  await button('Step'); await ready(4);
  await button('Step'); await ready(5);
  await shot('fullpage-operator-1366', 1366, { full: true });
  await shot('operator-2d-1920', 1920);
  await shot('operator-2d-1366', 1366);

  await button('Spectator');
  await button('3D terrarium');
  await rendered();
  await shot('spectator-3d-dark-1920', 1920);
  await value('.top nav select', 'light');
  await rendered();
  await shot('spectator-3d-light-1366', 1366);
  await value('.top nav select', 'dark');

  // Reduced motion via media emulation.
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await browser.send('Page.reload');
  await until(`!!${workspace}`, 'reloaded app');
  await delay(1200);
  await shot('reduced-motion-1366', 1366);
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await browser.send('Page.reload');
  await until(`!!${workspace}`, 'reloaded app');
  await delay(1000);

  // Provider unavailable with the mock model defender.
  await button('Operator');
  await value('#setup-defender', 'model');
  await click(node('#setup-mock'));
  await newRun();
  for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
  await button('Begin incident');
  await click(`Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`);
  await button('Step').catch(() => undefined);
  await delay(2500);
  await shot('provider-unavailable-1366', 1366);
  await browser.evaluate(`(${outage}).checked ? (${outage}).click() : 0`);
  // Frozen: Emergency stop.
  await button('Emergency stop');
  await until(`${runState}?.dataset.status === 'stopped'`, 'stopped');
  await shot('frozen-1366', 1366);

  // WebGL fallback.
  await button('2D map');
  await until(`!!${node('[data-testid="operations-map"]')}`, '2D map');
  await browser.evaluate(`(() => { const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(k, ...r) { return /^webgl/.test(k) ? null : o.call(this, k, ...r); }; })()`);
  await button('3D terrarium');
  await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="operations-map"]')}`, 'no-WebGL fallback');
  await shot('webgl-fallback-1366', 1366);
  if (skipped.length) console.log('skipped:', skipped.join('; '));
} catch (error) {
  try { await shot('failure', 1366); } catch { /* none */ }
  throw error;
} finally {
  await browser.close(); await server.close(); await rm(data, { recursive: true, force: true });
}
