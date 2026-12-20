import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

// Stream C capture: Spectator story overlays, storyboard, presentation mode, Setup and Results.
// Offline: mock provider, unreachable provider URL, loopback only. Usage: tsx tools/phase06b-captureC.ts [spectator|pages|all]
const part = process.argv[2] ?? 'all';
const output = resolve('exports/phase06b/wip-P');
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-phase06b-c-'));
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
const notes: string[] = [];
const measures: Record<string, unknown> = {};

async function until<T>(expression: string, description: string, timeout = 15000): Promise<T> {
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
    Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(next)}); e.dispatchEvent(new Event(e.type === 'range' ? 'input' : 'change', { bubbles: true })); })()`);
}
async function newRun() {
  const id = await until<string>(`${workspace}?.dataset.runId`, 'run id');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId && ${workspace}.dataset.runId !== ${JSON.stringify(id)} && ${tick} === 0`, 'new run');
}
async function size(width: number) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height: width === 1920 ? 1080 : 768, deviceScaleFactor: 1, mobile: false });
  await delay(350);
}
async function shot(name: string, width = 1366, measure = false) {
  await size(width);
  if (measure) {
    measures[name] = await browser.evaluate(`(() => {
      const r = (document.querySelector('[data-testid="cinematic-view"]') ?? document.querySelector('[data-testid="storyboard"]'))?.getBoundingClientRect();
      const doc = document.documentElement;
      return { ratio: r ? +(r.width * r.height / (innerWidth * innerHeight)).toFixed(3) : null, scrollHeight: doc.scrollHeight, innerHeight, hScroll: doc.scrollWidth > innerWidth };
    })()`);
  }
  const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(join(output, `${name}.png`), Buffer.from(png, 'base64'));
  console.log('wrote', `${name}.png`);
}
async function review(at: number) {
  await value('.replay-bar input', String(at));
  await until(`${node('[data-testid="cinematic-view"]') ?? 'null'}?.dataset.tick === '${at}' || ${node('[data-testid="storyboard"]')}?.dataset.tick === '${at}'`, `review tick ${at}`);
  await delay(900);
}
const theme = (t: string) => value('.top nav select', t);
const key = async (k: string) => {
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, text: k.length === 1 ? k : undefined, code: k.length === 1 ? `Key${k.toUpperCase()}` : k });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k });
};

try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  if (part !== 'pages') {
    await browser.evaluate("location.hash = '#/setup'");
    await value('#setup-defender', 'adaptive');
    await newRun();
    await browser.evaluate("location.hash = '#/sim'");
    await rendered();
    for (let i = 1; i <= 3; i++) { await button('Step'); await ready(i); }
    for (const t of ['dark', 'light']) {
      await theme(t);
      await rendered();
      for (const w of [1366, 1920]) { await delay(400); await shot(`spec-overview-${t}-${w}`, w, true); }
    }
    await theme('dark');
    for (let i = 4; i <= 5; i++) { await button('Step'); await ready(i); }
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    await button('Step'); await ready(6);
    await delay(900);
    await shot('spec-incident-t6');
    await button('Run to end');
    await until(`${runState}?.dataset.status === 'complete' && ${runState}?.dataset.activity === 'idle'`, 'run complete', 60000);
    await rendered();
    for (const [t, name] of [[9, 'verifying-t9'], [11, 'failed-t11'], [14, 'adaptation-t14'], [16, 'restoration-t16'], [40, 'end-t40']] as const) {
      await review(t);
      await shot(`spec-${name}`);
    }
    await review(11);
    await theme('light'); await delay(500);
    await shot('spec-failed-t11-light');
    await theme('dark');
    // Presentation mode
    await key('f');
    await until(`!!${node('[data-presenting="true"]')}`, 'presentation mode');
    await delay(600);
    await shot('spec-presentation', 1366, true);
    await key('Escape');
    await until(`!${node('[data-presenting="true"]')}`, 'presentation exit');
    // Observer scope, story unchanged but labelled
    await button('Observer view');
    await delay(900);
    await shot('spec-observer-t11');
    await button('Defender view');
    // Technical details drawer
    await click(item('Technical details'));
    await delay(400);
    await shot('spec-technical-details');
    await click(item('Technical details'));
    // Storyboard 2D
    await button('2D map');
    await until(`!!${node('[data-testid="storyboard"]')}`, 'storyboard');
    await delay(900);
    await shot('spec-storyboard-t11', 1366, true);
    await review(14);
    await shot('spec-storyboard-t14');
    await theme('light'); await delay(400);
    await shot('spec-storyboard-t14-light');
    await theme('dark');
    // WebGL-blocked Spectator fallback
    await browser.evaluate(`(() => { const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function(k, ...r) { return /^webgl/.test(k) ? null : o.call(this, k, ...r); }; })()`);
    await button('3D terrarium');
    await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="storyboard"]')}`, 'no-WebGL fallback');
    await delay(500);
    await shot('spec-webgl-blocked');
    await browser.send('Page.reload');
    await ready(40).catch(() => undefined);
  }
  if (part !== 'spectator') {
    await browser.evaluate("location.hash = '#/setup'");
    await delay(700);
    for (const t of ['dark', 'light']) {
      await theme(t);
      await shot(`setup-default-${t}`);
    }
    await click(node('#run-setup input[name="orgpreset"]:not(:checked)'));
    await button('50 assets');
    await until(`Array.from(document.querySelectorAll('#run-setup .preview dt')).some(el => el.textContent === 'Assets' && /^50( |$)/.test(el.nextElementSibling.textContent))`, 'preview 50');
    await delay(500);
    for (const t of ['dark', 'light']) { await theme(t); await delay(300); await shot(`setup-generated-${t}`); }
    await theme('dark');
    await shot('setup-generated-dark-1920', 1920);
    await value('#setup-defender', 'adaptive');
    await click(node('#run-setup input[name="orgpreset"]:not(:checked)'));
    await newRun();
    await browser.evaluate("location.hash = '#/sim'");
    for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
    await button('Begin incident');
    await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident');
    await button('Run to end');
    await until(`${runState}?.dataset.status === 'complete' && ${runState}?.dataset.activity === 'idle'`, 'run complete', 60000);
    await browser.evaluate("location.hash = '#/results'");
    await delay(900);
    for (const t of ['dark', 'light']) { await theme(t); await delay(300); await shot(`results-${t}`); }
    await theme('dark');
    await shot('results-dark-1920', 1920);
  }
  console.log('measures:', JSON.stringify(measures, null, 1));
  console.log('notes:', JSON.stringify(notes));
} finally {
  await browser.close();
  await server.close();
  await rm(data, { recursive: true, force: true });
}
