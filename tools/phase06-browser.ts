import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { replayRecord, type RunRecord } from '@blackwall/core';
import { startServer } from '../apps/server/src/app';
import { launchBrowser } from './browser-driver';

const output = resolve('exports/phase06-browser');
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-phase06-'));
await mkdir(output, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), mockDelayMs: 3200, providerUrl: 'http://127.0.0.1:1/v1' });
const graphics = process.env.BLACKWALL_TEST_SOFTWARE === '1' ? 'software' : 'hardware';
const browser = await launchBrowser(process.cwd(), graphics).catch(async (error: unknown) => {
  await server.close();
  await rm(data, { recursive: true, force: true });
  throw error;
});

const node = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const item = (label: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(label)})`;
const stage = node('[data-testid="cinematic-view"]');
const canvas = node('[data-testid="terrarium-canvas"]');
const runState = node('[data-testid="run-state"]');
const tick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const workspace = node('[data-testid="workspace"]');
const readScene = `${stage}?.dataset`;
const frames = `Number(${canvas}?.dataset.frames ?? 0)`;

async function until<T>(expression: string, description: string, timeout = 12000): Promise<T> {
  const end = performance.now() + timeout;
  do {
    const result = await browser.evaluate<T>(expression);
    if (result) return result;
    await delay(80);
  } while (performance.now() < end);
  const detail = await browser.evaluate(`[document.querySelector('.status')?.textContent, document.querySelector('.cinematic-notice')?.textContent, document.querySelector('.cinematic-caption')?.textContent]`);
  throw new Error(`Timed out waiting for ${description}. ${JSON.stringify(detail)}`);
}

async function click(expression: string) {
  await until(`(() => {
    const element = ${expression};
    if (!element || element.disabled || !element.offsetWidth) return false;
    element.click();
    return true;
  })()`, expression);
}

async function value(selector: string, next: string) {
  const input = node(selector);
  await until(`!!${input}`, selector);
  await browser.evaluate(`(() => {
    const element = ${input};
    const prototype = element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${JSON.stringify(next)});
    element.dispatchEvent(new Event(element.type === 'range' ? 'input' : 'change', { bubbles: true }));
  })()`);
}

const button = (label: string) => click(item(label));
/** The desktop shell hides pages behind the left rail; navigate before touching a page's controls. */
async function goto(route: string) {
  await browser.evaluate(`location.hash = '#/${route}'`);
  await until(`document.querySelector('.rail a[aria-current="page"]')?.getAttribute('href') === '#/${route}'`, `${route} page`);
}
const ready = (at: number) => until(`${runState}?.dataset.activity === 'idle' && ${tick} === ${at}`, `settled tick ${at}`);
const rendered = () => until(`${frames} > 1`, 'WebGL rendered frames');
const currentRun = () => until<string>(`${workspace}?.dataset.runId`, 'active run ID');

async function newRun() {
  const id = await currentRun();
  await button('Start new run');
  await until(`${workspace}?.dataset.runId && ${workspace}.dataset.runId !== ${JSON.stringify(id)} && ${tick} === 0`, 'new run at tick zero');
  await rendered();
}

async function screenshot(name: string, width = 1366, height = 768) {
  await browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate('scrollTo(0,0)');
  await delay(220);
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  assert.ok(await browser.evaluate(`${canvas}?.getBoundingClientRect().bottom < innerHeight`), 'the scene fits the viewport');
  const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(join(output, name + '.png'), Buffer.from(png, 'base64'));
}

async function review(at: number, expected?: string) {
  const input = '.replay-bar input';
  const current = await browser.evaluate<number>(`Number(${node(input)}.value)`);
  if (Math.abs(at - current) === 1) {
    await click(node(`[aria-label="${at > current ? 'Next' : 'Previous'} recorded tick"]`));
  } else if (current !== at) {
    await value(input, String(at));
  }
  await until(`${readScene}?.tick === '${at}'${expected ? ` && ${readScene}.guardian === '${expected}'` : ''}`, `replay tick ${at} ${expected ?? ''}`);
}

async function recordDemo() {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-cinematic-frames-'));
  try {
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await browser.evaluate('scrollTo(0,0)');
    await review(0, 'monitoring');
    let number = 0;
    async function capture(seconds: number) {
      const end = performance.now() + seconds * 1000;
      do {
        const start = performance.now();
        const { data: jpg } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }) as { data: string };
        await writeFile(join(directory, `frame-${String(++number).padStart(4, '0')}.jpg`), Buffer.from(jpg, 'base64'));
        await delay(Math.max(0, 125 - (performance.now() - start)));
      } while (performance.now() < end);
    }
    await capture(1);
    await button('Play replay');
    await capture(23);
    if (await browser.evaluate(`!!${item('Pause replay')}`)) await button('Pause replay');
    await button('Go to live tick');
    await capture(2);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '8', '-i', join(directory, 'frame-%04d.jpg'),
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(output, 'first-contact-replay.mp4')], { timeout: 45000 });
    console.log(`Recorded the browser replay to first-contact-replay.mp4 (${number} frames).`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(server.url + path.replace(/^\//, ''), { headers: { 'x-blackwall-session': server.token } });
  assert.ok(response.ok, `${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

function gpuMemory() {
  try {
    return execFileSync('nvidia-smi', ['--query-gpu=name,memory.used,utilization.gpu', '--format=csv,noheader'], { encoding: 'utf8', timeout: 3000 }).trim();
  } catch { return null; }
}

async function benchmark(size: number) {
  await goto('setup');
  await button(`${size} assets`);
  await until(`Array.from(document.querySelectorAll('#run-setup .preview dt')).some(el => el.textContent === 'Assets' && new RegExp('^${size}( |$)').test(el.nextElementSibling.textContent))`, `preview ${size}`);
  await newRun();
  await ready(0);
  await until(`${node('[aria-label="Select 3D asset"]')}.options.length === ${size + 1}`, `${size} 3D asset pick targets`);
  for (let i = 1; i <= 2; i++) { await button('Step'); await ready(i); }
  const results: Record<string, unknown> = {};
  await button('2D map');
  await delay(850);
  results['2d'] = { browser: (await browser.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }).metrics
    .filter(({ name }) => ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes'].includes(name)), gpu: gpuMemory() };
  await button('3D terrarium');
  await rendered();
  for (const preset of ['minimal', 'balanced', 'cinematic']) {
    await click(node('.cinematic-settings summary'));
    await value('.cinematic-settings select', preset);
    await until(`${readScene}?.quality === '${preset}'`, preset);
    await rendered();
    await until(`${frames} > 68`, `${preset} warm-up ${size}`, 18000);
    await button('Read render metrics');
    const render = await browser.evaluate<{ samples: number }>(`JSON.parse(${node('.cinematic-metrics')}.dataset.metrics)`);
    assert.ok(render.samples >= 60, `${preset} collected sufficient frame samples`);
    results[preset] = {
      render,
      browser: (await browser.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }).metrics
        .filter(({ name }) => ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes'].includes(name)),
      gpu: gpuMemory(),
    };
    await click(node('.cinematic-settings summary'));
  }
  return results;
}

try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Performance.enable');
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  await rendered();
  assert.equal(await browser.evaluate('document.querySelector(".app").classList.contains("spectator")'), true);
  const renderer = await browser.evaluate(`(() => {
    const gl = ${canvas}.getContext('webgl2');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  })()`);
  console.log('WebGL renderer:', renderer);
  await value('.top nav select', 'dark');
  await rendered();
  await screenshot('01-first-launch');

  await goto('setup');
  await value('#setup-defender', 'adaptive');
  await newRun();
  for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
  await screenshot('02-normal-operations', 1920, 1080);
  assert.ok(await browser.evaluate(`Number(${node('[data-testid="jobs-completed"]')}.textContent) > 0`));
  await button('Begin incident');
  await until(`${node('.status')}?.textContent.includes('Incident active')`, 'incident started');
  await button('Step');
  await ready(6);
  await button('Observer view');
  await until(`Number(${readScene}?.opposition) > 0`, 'observer incident');
  await screenshot('03-observer-incident');
  await button('Defender view');
  await until(`${readScene}?.opposition === '0'`, 'no privileged markers in defender scene');

  await value('[aria-label="Select 3D asset"]', 'file-svc');
  await until(`${readScene}?.asset === 'file-svc'`, 'file service selected in 3D');
  await button('Focus asset');
  await delay(750);
  await screenshot('10-asset-closeup', 1920, 1080);
  const center = await browser.evaluate<{ x: number; y: number }>(`(() => {
    const rect = ${canvas}.getBoundingClientRect();
    const inset = JSON.parse(${canvas}.dataset.insets ?? '{"top":0,"right":0,"bottom":0,"left":0}');
    return { x: rect.x + inset.left + (rect.width - inset.left - inset.right) / 2, y: rect.y + inset.top + (rect.height - inset.top - inset.bottom) / 2 };
  })()`);
  await browser.send('Input.dispatchMouseEvent', { ...center, type: 'mousePressed', button: 'left', clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { ...center, type: 'mouseReleased', button: 'left', clickCount: 1 });
  await delay(500);
  await until(`${readScene}?.asset === ''`, 'camera-focused asset can be picked with the pointer');
  await value('[aria-label="Select 3D asset"]', 'file-svc');
  await button('Operator');
  await button('2D map');
  await until(`${node('[data-testid="map-node-file-svc"]')}?.getAttribute('aria-pressed') === 'true'`, 'selection shared with 2D');
  await click(node('[data-testid="map-node-id-core"]'));
  await button('3D terrarium');
  await until(`${readScene}?.asset === 'id-core'`, 'selection shared back to 3D');

  const parent = await currentRun();
  await button('Run to end');
  await ready(40);
  const record = await api<RunRecord>(`/api/runs/${parent}/export`);
  const replay = await replayRecord(record);
  assert.ok(replay.match, replay.desync ?? undefined);
  await screenshot('07-after-action');
  if (process.env.BLACKWALL_RECORD_DEMO === '1') await recordDemo();
  await review(11, 'unsuccessful');
  await screenshot('04-failed-containment');
  await review(14, 'adaptation');
  await screenshot('05-verified-adaptation');
  await review(16, 'recovery');
  await screenshot('06-restoration');
  await button('Play replay');
  await until(`Number(${readScene}?.tick) > 16`, '3D replay playback');
  await button('Pause replay');

  await review(6);
  await button('Operator');
  await goto('saves');
  await button('Branch from tick 6');
  const branch = await until<string>(`${workspace}?.dataset.runId !== ${JSON.stringify(parent)} && ${workspace}?.dataset.runId`, 'run branched in 3D');
  await ready(6);
  await rendered();
  await value('[aria-label="Select 3D asset"]', 'file-svc');
  await click(node('.operator-actions summary'));
  await value('.operator-actions select', 'inspect');
  await button('Review action');
  await button('Confirm action');
  await until(`${node('.status')}?.textContent.includes('Assisted')`, '3D operator inspection');
  await button('Resume');
  await until(`${tick} >= 7`, 'branch resumed');
  await button('Pause');
  await until(`${runState}?.dataset.activity === 'idle'`, 'branch paused');
  await button('Run to end');
  await ready(40);
  const branchRecord = await api<RunRecord>(`/api/runs/${branch}/export`);
  assert.equal(branchRecord.lineage?.branchTick, 6);
  assert.equal(branchRecord.operatorEntries?.[0]?.operation.kind, 'action');
  assert.ok((await replayRecord(branchRecord)).match);
  console.log('3D gate: same selection, scoped incident, failed containment, adaptation, restoration, replay, branch and assistance.');

  await goto('setup');
  await value('#setup-defender', 'model');
  await click(node('#setup-mock'));
  await newRun();
  for (let i = 1; i <= 5; i++) { await button('Step'); await ready(i); }
  await button('Begin incident');
  await button('Resume');
  await until(`${readScene}?.guardian === 'waiting'`, 'waiting on delayed defender');
  const pendingFrame = await browser.evaluate<number>(frames);
  await button('Pause');
  await until(`${item('Pausing…')}?.disabled`, 'pause acknowledged while model is in flight');
  await until(`${frames} > ${pendingFrame}`, 'frames advance during wait');
  await ready(6);
  await click(`Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`);
  await until(`${readScene}?.guardian === 'unavailable'`, 'model unavailable');
  let outageTick = 6;
  while (outageTick < 24 && !await browser.evaluate(`!!${item('Retry decision')}`)) {
    await button('Step');
    await ready(++outageTick);
  }
  assert.ok(await browser.evaluate(`!!${item('Retry decision')}`), 'an eligible decision was missed during the outage');
  await click(`Array.from(document.querySelectorAll('.console-controls label')).find(el => el.textContent.includes('Simulate inference outage')).querySelector('input')`);
  await button('Retry decision');
  await until(`${readScene}?.guardian === 'waiting'`, 'retry is in flight');
  await ready(outageTick);
  await button('Run to end');
  await until(`${readScene}?.suspended === 'true'`, '3D suspended during background run');
  await delay(130);
  const background = await browser.evaluate<number>(frames);
  await delay(280);
  assert.equal(await browser.evaluate(frames), background, 'unattended fast path submits no frames');
  await button('Emergency stop');
  await until(`${runState}?.dataset.status === 'stopped'`, 'background run stopped');

  await click(node('.cinematic-settings summary'));
  await value('.cinematic-settings label:nth-child(3) select', 'reduce');
  await until(`${readScene}?.reduced === 'true'`, 'reduced motion');
  await click(node('.cinematic-settings summary'));
  await delay(140);
  const stable = await browser.evaluate<number>(frames);
  await delay(300);
  assert.equal(await browser.evaluate(frames), stable, 'reduced motion stays idle');
  await browser.evaluate(`${canvas}.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()`);
  await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="operations-map"]')}`, 'context loss uses the 2D map');
  await button('Retry 3D');
  await until(`${frames} > 0`, 'explicit WebGL retry');
  await click(node('.cinematic-settings summary'));
  await value('.cinematic-settings label:nth-child(3) select', 'full');
  await click(node('.cinematic-settings summary'));
  await value('.top nav select', 'light');
  await rendered();
  await screenshot('08-operator-light', 1920, 1080);
  console.log('3D gate: slow mock, pause, outage and retry, unattended suspension, reduced motion, context loss and retry.');

  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await goto('setup');
  await value('#setup-defender', 'playbook');
  await click(node('#run-setup input[name="orgpreset"]:not(:checked)'));
  const performance = { graphics, renderer, size50: await benchmark(50), size200: await benchmark(200) };
  await writeFile(join(output, 'render-metrics.json'), JSON.stringify(performance, null, 2));
  await screenshot('09-generated-200');
  await goto('setup');
  await value('#run-setup input[aria-invalid]', '1000');
  await until(`Array.from(document.querySelectorAll('#run-setup .preview dt')).some(el => el.textContent === 'Assets' && /^1000( |$)/.test(el.nextElementSibling.textContent))`, '1,000-asset preview');
  await newRun();
  await until(`${node('[aria-label="Select 3D asset"]')}.options.length === 1001`, 'all 1,000 assets selectable');
  const lastAsset = await browser.evaluate<string>(`${node('[aria-label="Select 3D asset"]')}.options[1000].value`);
  await value('[aria-label="Select 3D asset"]', lastAsset);
  await until(`${readScene}?.asset === ${JSON.stringify(lastAsset)}`, 'dense scene asset inspection');
  await button('Focus asset');
  await goto('settings');
  await delay(220);
  const offscreen = await browser.evaluate<number>(frames);
  await delay(320);
  assert.equal(await browser.evaluate(frames), offscreen, 'the offscreen canvas submits no frames');
  await goto('sim');
  await until(`${frames} > ${offscreen}`, 'scene resumes on-screen');

  await button('2D map');
  await until(`!!${node('[data-testid="operations-map"]')}`, '2D map before disabling WebGL');
  await browser.evaluate(`(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(kind, ...rest) {
      return /^webgl/.test(kind) ? null : original.call(this, kind, ...rest);
    };
  })()`);
  assert.ok(await browser.evaluate(`document.createElement('canvas').getContext('webgl2') === null`));
  await button('3D terrarium');
  await ready(0);
  await until(`!!${node('.cinematic-notice')} && !!${node('[data-testid="operations-map"]')}`, 'no-WebGL fallback');
  await button('Step');
  await ready(1);
  console.log('3D gate: generated asset presets and render metrics, plus working no-WebGL controls.');
} catch (error) {
  try { await screenshot('failure'); } catch { /* The failing page may have no canvas. */ }
  throw error;
} finally {
  await browser.close();
  await server.close();
  await rm(data, { recursive: true, force: true });
}
