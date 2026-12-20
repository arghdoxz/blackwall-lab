import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { replayRecord, type RunRecord } from '@blackwall/core';
import { startServer } from '../apps/server/src/app';
import { launchBrowser, type BrowserDriver } from './browser-driver';

const output = resolve('exports/phase09');
const data = await mkdtemp(join(await realpath(tmpdir()), 'blackwall-phase09-'));
await mkdir(output, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), providerUrl: 'http://127.0.0.1:1/v1' });
let browser: BrowserDriver | undefined;
const node = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
async function until<T>(expression: string, description: string, timeout = 15_000): Promise<T> {
  const end = performance.now() + timeout;
  do { const result = await browser!.evaluate<T>(expression); if (result) return result; await delay(80); } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
async function click(expression: string) {
  await until(`(() => { const e = ${expression}; if (!e || e.disabled || !e.offsetWidth) return false; e.click(); return true; })()`, expression);
}
async function api<T>(path: string): Promise<T> {
  const response = await fetch(server.url + path, { headers: { 'x-blackwall-session': server.token } });
  assert.equal(response.status, 200, path);
  return await response.json() as T;
}
async function select(selector: string, value: string) {
  const input = node(selector);
  await until(`${input}?.offsetWidth`, selector);
  await browser!.evaluate(`(() => { const element = ${input}; element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}
async function goto(page: string) {
  await browser!.evaluate(`location.hash = ${JSON.stringify('#/' + page)}`);
  await until(`document.querySelector('.app').dataset.route === ${JSON.stringify(page)}`, page);
}

const byText = (text: string) => `Array.from(document.querySelectorAll('button')).find(e=>e.offsetWidth&&e.textContent.trim()===${JSON.stringify(text)})`;
const button = (text: string) => click(byText(text));
async function pointClick(point: { x: number; y: number }) {
  await browser!.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await browser!.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}
const tick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const state = node('[data-testid="run-state"]');
const ready = (n: number) => until(`${state}?.dataset.activity==='idle'&&${tick}===${n}`, `idle tick ${n}`);
async function screenshot(name: string) {
  await browser!.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(200);
  const result = await browser!.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  const png = Buffer.from(result.data, 'base64');
  assert.equal(png.readUInt32BE(16), 1366);
  assert.equal(png.readUInt32BE(20), 768);
  await writeFile(join(output, name), png);
}

try {
  browser = await launchBrowser(process.cwd(), process.env.BLACKWALL_TEST_SOFTWARE === '1' ? 'software' : 'hardware');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await ready(0);
  await button('Operator');
  await button('2D map');
  await goto('setup');
  await select('#setup-defender', 'adaptive');
  await click(`Array.from(document.querySelectorAll('input[type=checkbox]')).find(e => e.closest('label')?.textContent.includes('Sandbox: play the opposition yourself'))`);
  await button('Start new run');
  await until(`${node('[data-testid="workspace"]')}?.dataset.runId && !!${byText('Deck')}`, 'sandbox run in Observer view');
  const runId = await browser.evaluate<string>(`${node('[data-testid="workspace"]')}.dataset.runId`);
  await button('Begin incident');
  await button('Deck');
  const availability = node('[data-testid="sandbox-card-availability_drop"]');
  const fileService = node('[data-testid="map-node-file-svc"]');
  const queued = '[data-testid="sandbox-queued"]';
  const queueSize = (count: number) => until(`document.querySelectorAll(${JSON.stringify(queued)}).length === ${count}`, `${count} queued play(s)`);
  await click(availability);
  await until(`${fileService}?.dataset.sandboxTarget === 'true'`, 'file service highlighted on the 2D map');
  const filePoint = await browser.evaluate<{ x: number; y: number }>(`(() => {
    const rect = ${fileService}.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  await pointClick(filePoint);
  await queueSize(1);
  await screenshot('sandbox-2d-queued-1366x768.png');
  await click(node('[aria-label="Cancel queued play"]'));
  await queueSize(0);
  await pointClick(filePoint);
  await queueSize(1);

  await button('Close Deck');
  await button('3D terrarium');
  const canvas = node('[data-testid="terrarium-canvas"]');
  await until(`Number(${canvas}?.dataset.frames) > 1`, 'WebGL rendered frames');
  await select('[aria-label="Select 3D asset"]', 'id-core');
  await until(`${node('[data-testid="cinematic-view"]')}?.dataset.asset === 'id-core'`, 'Identity service selected');
  await button('Focus asset');
  await delay(800);
  await button('Deck');
  await until(`${availability}?.getAttribute('aria-pressed') === 'true'`, 'card selection shared with 3D');
  const center = await browser.evaluate<{ x: number; y: number }>(`(() => {
    const rect = ${canvas}.getBoundingClientRect();
    const inset = JSON.parse(${canvas}.dataset.insets ?? '{"top":0,"right":0,"bottom":0,"left":0}');
    return { x: rect.x + inset.left + (rect.width - inset.left - inset.right) / 2, y: rect.y + inset.top + (rect.height - inset.top - inset.bottom) / 2 };
  })()`);
  await pointClick(center);
  await queueSize(2);
  await screenshot('sandbox-3d-queued-1366x768.png');
  await click(node('[data-testid="sandbox-card-noise_burst"]'));
  await click(node('[data-testid="sandbox-zone-zone:operations"]'));
  await queueSize(3);
  await button('Step');
  await ready(1);
  await queueSize(0);
  const runPath = `api/runs/${runId}`;
  const observer = await api<{ sandbox: boolean; playerPlays: NonNullable<RunRecord['playerPlays']>; events: RunRecord['events'] }>(`${runPath}?view=observer`);
  assert.equal(observer.sandbox, true);
  assert.deepEqual(observer.playerPlays.map(({ tick, targetId, outcome }) => [tick, targetId, outcome]),
    [[1, 'file-svc', 'played'], [1, 'id-core', 'played'], [1, null, 'played']]);
  assert.ok(observer.events.some((event) => event.type === 'decision_accepted' && event.tick === 1), 'defender responded to the card effects');
  await button('Close Deck');
  await button('Events');
  const playRow = node('tr[data-event-type="opposition_play"][data-event-tick="1"]');
  await until(`${playRow}?.offsetWidth`, 'observer timeline shows the play');
  await browser.evaluate(`${playRow}.scrollIntoView({ block: 'center' })`);
  await screenshot('sandbox-observer-1366x768.png');

  await button('Defender view');
  const defender = await api<{ events: RunRecord['events']; playerPlays?: unknown }>(`${runPath}?view=defender`);
  assert.equal(defender.playerPlays, undefined);
  assert.ok(!defender.events.some((event) => event.type === 'opposition_play'));
  await until(`!document.querySelector('tr[data-event-type="opposition_play"]') && ${node('tr[data-event-type="decision_accepted"][data-event-tick="1"]')}?.offsetWidth`, 'defender timeline hides plays and shows response');
  assert.equal(await browser.evaluate(`Boolean(${byText('Deck')})`), false);
  await screenshot('sandbox-defender-1366x768.png');
  await goto('results');
  await until(`document.querySelector('.results-page')?.innerText.includes('Sandbox run')`, 'sandbox label in Defender Results');
  assert.equal(await browser.evaluate('Boolean(document.querySelector("#h-cmp"))'), false, 'sandbox Results excludes compare in Defender view');

  await goto('saves');
  await button('Save run');
  await button('Load');
  const loadedId = await until<string>(`(() => { const id = ${node('[data-testid="workspace"]')}?.dataset.runId; return id && id !== ${JSON.stringify(runId)} ? id : null; })()`, 'saved sandbox loaded');
  await ready(1);
  await until(`!!${byText('Deck')}`, 'loaded sandbox in Observer view');
  const saved = await api<RunRecord>(`${runPath}/record`);
  const loaded = await api<RunRecord>(`api/runs/${loadedId}/record`);
  assert.deepEqual(loaded.playerPlays, saved.playerPlays);
  assert.equal(loaded.finalStateHash, saved.finalStateHash);
  await click(node('[aria-label="Previous recorded tick"]'));
  await until(`${node('[data-testid="workspace"]')}?.dataset.mode === 'replay'`, 'rewound loaded sandbox');
  await click(node('[aria-label="Next recorded tick"]'));
  await until(`${node('[data-testid="cinematic-view"]')}?.dataset.tick === '1'`, 'recorded play tick restored in the terrarium');
  const replay = await replayRecord(loaded, { untilTick: 1 });
  assert.equal(replay.match, true, replay.desync);
  console.log('Phase 09 browser gate passed: 2D and 3D pointer targeting, zone targeting, cancellation, next-tick play, scoped timeline, save, reload and exact replay.');
  console.log(`Screenshots: ${output}`);
} catch (error) {
  if (browser) {
    try { const shot = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string }; await writeFile(join(output, 'failure.png'), Buffer.from(shot.data, 'base64')); } catch { /* retain original error */ }
  }
  throw error;
} finally {
  try { await browser?.close(); } finally {
    await server.close();
    const actual = await realpath(data);
    if (actual !== data || dirname(actual) !== await realpath(tmpdir())) throw new Error('Unexpected temporary test data path');
    await rm(actual, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
}
