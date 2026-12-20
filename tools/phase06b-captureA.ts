import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

// Baseline capture of the pre-redesign UI. Offline: mock provider, unreachable provider URL, loopback only.
const output = resolve('exports/phase06b/wip-A');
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
async function shot(name: string, width: number, route = 'sim') {
  const height = width === 1920 ? 1080 : 768;
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate(`location.hash = '#/${route}'`);
  await delay(700);
  const overflow = await browser.evaluate<boolean>('document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth');
  if (overflow) skipped.push(`${name}: page scrolls`);
  const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(join(output, `${name}.png`), Buffer.from(png, 'base64'));
  console.log('wrote', `${name}.png`);
}
const mode = async (m: 'Operator' | 'Spectator', display: '2D map' | '3D terrarium', theme: string) => {
  await button(m); await button(display); await value('.top nav select', theme);
  if (display === '3D terrarium') await rendered().catch(() => skipped.push('3D never rendered'));
  await delay(500);
};

try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  await browser.evaluate("location.hash = '#/setup'");
  await newRun();
  for (let i = 1; i <= 3; i++) { await button('Step'); await ready(i); }
  await button('Begin incident');
  await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
  await button('Step'); await ready(4);
  await button('Step'); await ready(5);
  for (const theme of ['dark', 'light']) {
    for (const [m, d, tag] of [['Operator', '2D map', 'op2d'], ['Operator', '3D terrarium', 'op3d'], ['Spectator', '3D terrarium', 'spec'], ['Spectator', '2D map', 'spec2d']] as const) {
      await mode(m, d, theme);
      for (const w of [1366, 1920]) await shot(`${tag}-${theme}-${w}`, w);
    }
    await shot(`setup-${theme}-1366`, 1366, 'setup');
    await shot(`results-${theme}-1366`, 1366, 'results');
    await shot(`saves-${theme}-1366`, 1366, 'saves');
    await browser.evaluate(`location.hash = '#/sim'`);
  }
  console.log('issues:', JSON.stringify(skipped));
} finally {
  await browser.close();
  await server.close();
  await rm(data, { recursive: true, force: true });
}
