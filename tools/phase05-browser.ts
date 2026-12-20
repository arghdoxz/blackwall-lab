import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { replayRecord, type RunRecord } from '@blackwall/core';
import { startServer } from '../apps/server/src/app';
import { launchBrowser, type BrowserDriver } from './browser-driver';

const artifacts = resolve('exports/phase05-browser');
const temporaryRoot = await realpath(tmpdir());
const data = await mkdtemp(join(temporaryRoot, 'blackwall-phase05-'));
await mkdir(artifacts, { recursive: true });
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), mockDelayMs: 3200, providerUrl: 'http://127.0.0.1:1/v1' });
let browser: BrowserDriver | undefined;

function label(text: string) {
  return `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(text)})`;
}

function node(selector: string) { return `document.querySelector(${JSON.stringify(selector)})`; }

async function until<T>(expression: string, description: string, timeout = 12_000): Promise<T> {
  const deadline = performance.now() + timeout;
  do {
    const result = await browser!.evaluate<T>(expression);
    if (result) return result;
    await delay(70);
  } while (performance.now() < deadline);
  const state = await browser!.evaluate(`document.querySelector('.status')?.textContent + ' ' + (document.querySelector('.banner')?.textContent ?? '')`);
  throw new Error(`Timed out waiting for ${description}. ${state}`);
}

async function click(expression: string) {
  const { x, y } = await until<{ x: number; y: number }>(`(() => {
    const element = ${expression};
    if (!element || element.disabled || !element.offsetWidth) return null;
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const box = element.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`, expression);
  await browser!.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await browser!.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function select(expression: string, value: string) {
  await until(`!!(${expression})`, expression);
  await browser!.evaluate(`(() => {
    const input = ${expression};
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

const button = (text: string) => click(label(text));
/** The desktop shell hides pages behind the left rail; navigate before touching a page's controls. */
async function goto(route: string) {
  await browser!.evaluate(`location.hash = '#/${route}'`);
  await until(`document.querySelector('.rail a[aria-current="page"]')?.getAttribute('href') === '#/${route}'`, `${route} page`);
}
const state = node('[data-testid="run-state"]');
const workspace = node('[data-testid="workspace"]');
const liveTick = `Number(${node('[data-testid="live-tick"]')}?.dataset.tick)`;
const runId = () => until<string>(`${workspace}?.dataset.runId`, 'current run ID');
const settled = (tick: number) => until(`${state}?.dataset.activity === 'idle' && ${liveTick} === ${tick}`, `settled tick ${tick}`);
const map = node('[data-testid="operations-map"]');
const fileService = node('[data-testid="map-node-file-svc"]');

async function capture(width: number, height: number, layout: string) {
  await browser!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser!.evaluate('window.scrollTo(0,0)');
  await delay(130);
  if (layout === 'spectator') {
    const sb = await browser!.evaluate<{ horizontal: boolean; boardBottom: number; vertical: boolean }>(`(() => ({
      horizontal: document.documentElement.scrollWidth > innerWidth, vertical: document.documentElement.scrollHeight > innerHeight,
      boardBottom: document.querySelector('[data-testid="storyboard"]').getBoundingClientRect().bottom }))()`);
    assert.equal(sb.horizontal || sb.vertical, false, `spectator ${width} scrolls the page`);
    assert.ok(sb.boardBottom <= height, `spectator ${width} clips the storyboard`);
    const { data } = await browser!.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
    await writeFile(join(artifacts, `${layout}-${width}x${height}.png`), Buffer.from(data, 'base64'));
    return;
  }
  const geometry = await browser!.evaluate<{ horizontal: boolean; mapBottom: number; replayBottom: number; font: number; hiddenLabels: number; contrast: number }>(`(() => {
    const stage = document.querySelector('.opmap-stage');
    const labels = Array.from(document.querySelectorAll('.opmap-node strong'));
    const luminance = (color) => color.match(/[0-9.]+/g).slice(0, 3).map(channel => Number(channel) / 255).map(channel =>
      channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    const ratio = (el) => {
      const light = luminance(getComputedStyle(el).color);
      const dark = luminance(getComputedStyle(el.closest('button')).backgroundColor);
      return (Math.max(light, dark) + .05) / (Math.min(light, dark) + .05);
    };
    return {
      horizontal: document.documentElement.scrollWidth > innerWidth,
      mapBottom: stage.getBoundingClientRect().bottom,
      replayBottom: document.querySelector('.replay-bar').getBoundingClientRect().bottom,
      font: Math.min(...labels.map(el => parseFloat(getComputedStyle(el).fontSize))),
      hiddenLabels: labels.filter(el => el.scrollWidth > el.clientWidth).length,
      contrast: Math.min(...labels.map(ratio), ...Array.from(document.querySelectorAll('.opmap-node small')).map(ratio)),
    };
  })()`);
  assert.equal(geometry.horizontal, false, `${layout} ${width} has a horizontal page scroll`);
  assert.ok(geometry.mapBottom < height, `${layout} ${width} clips the map viewport`);
  assert.ok(geometry.replayBottom <= height, `${layout} ${width} clips the replay controls (${geometry.replayBottom})`);
  assert.ok(geometry.font >= 10 && geometry.hiddenLabels === 0, `${layout} ${width} has clipped node labels`);
  assert.ok(geometry.contrast >= 4.5, `${layout} ${width} map text contrast was ${geometry.contrast.toFixed(2)}:1`);
  const { data: png } = await browser!.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(join(artifacts, `${layout}-${width}x${height}.png`), Buffer.from(png, 'base64'));
}

try {
  browser = await launchBrowser(process.cwd());
  console.log('Chrome connected to the production-console test.');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard` });
  await settled(0);
  await button('2D map');
  await button('Operator');
  await select(node('.top nav select'), 'dark');
  const parent = await runId();
  assert.equal(await browser.evaluate(`${fileService}?.dataset.status`), 'ok');
  for (let tick = 1; tick <= 5; tick++) { await button('Step'); await settled(tick); }
  assert.ok(await browser.evaluate(`Number(${node('[data-testid="jobs-completed"]')}?.textContent) > 0`));
  assert.match(await browser.evaluate(`${node('.console-controls .status')}?.textContent`), /Normal operations.*Seed 42/);
  await button('Begin incident');
  await until(`${node('.console-controls .status')}?.textContent.includes('Incident active')`, 'incident started');
  await button('Resume');
  await until(`${liveTick} >= 7`, 'post-incident ticks');
  await button('Pause');
  await until(`${state}?.dataset.activity === 'idle'`, 'playback paused');
  const pausedAt = await browser.evaluate<number>(liveTick);
  await delay(1100);
  assert.equal(await browser.evaluate<number>(liveTick), pausedAt);

  await button('Events');
  await until(`!!${node('tr[data-event-type="decision_accepted"][data-event-tick="6"] button')}`, 'tick 6 action');
  await click(node('tr[data-event-type="decision_accepted"][data-event-tick="6"] button'));
  await until(`${map}?.dataset.tick === '6'`, 'selected action tick');
  if (await browser.evaluate(`${fileService}?.getAttribute('aria-pressed')`) !== 'true') await click(fileService);
  await until(`${map}?.dataset.tick === '6' && ${fileService}?.dataset.changed === 'true'`, 'historical file service changed');
  await until(`Number(${node('.opmap-edges')}?.dataset.changedEdges) > 0`, 'changed dependency edges');
  await button('Events');
  assert.match(await browser.evaluate(`${node('[aria-label="Event detail"]')}?.textContent`), /File service/);
  await button('Evidence chat');
  await button('What was the latest decision?');
  await until(`${node('.evidence-answers')}?.textContent.includes('decision accepted')`, 'grounded chat answer');
  await button('Asset');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await browser.evaluate(`${fileService}.focus()`);
  assert.equal(await browser.evaluate(`${fileService}.matches(':focus-visible') && parseInt(getComputedStyle(${fileService}).outlineWidth, 10) >= 2`), true);
  for (const [width, height] of [[1366, 768], [1920, 1080]] as const) await capture(width, height, 'operator');
  await select(node('.top nav select'), 'light');
  await until(`document.documentElement.dataset.theme === 'light'`, 'light theme');
  await capture(1366, 768, 'operator-light');
  await select(node('.top nav select'), 'dark');
  await button('Spectator');
  await button('Observer view');
  await until(`${node('.observer-banner')}?.textContent.includes('ground truth') && ${node('[data-testid="storyboard"]')}?.dataset.tick === '6'`, 'observer replay at the same tick');
  for (const [width, height] of [[1366, 768], [1920, 1080]] as const) await capture(width, height, 'spectator');

  await goto('saves');
  await button('Branch from tick 6');
  const child = await until<string>(`${workspace}?.dataset.runId !== ${JSON.stringify(parent)} && ${workspace}?.dataset.runId`, 'new branch ID');
  await settled(6);
  await button('Operator');
  await button('Defender view');
  await click(fileService);
  await click(node('.operator-actions summary'));
  await select(node('.operator-actions select'), 'inspect');
  await button('Review action');
  await button('Confirm action');
  await until(`${node('.status')}?.textContent.includes('Assisted')`, 'manual intervention attributed');
  await button('Resume');
  await until(`${liveTick} >= 7`, 'branch resumed');
  await button('Pause');
  await until(`${state}?.dataset.activity === 'idle'`, 'branch paused');
  await button('Run to end');
  await until(`${state}?.dataset.status === 'complete' && ${state}?.dataset.activity === 'idle'`, 'branch completed');
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: artifacts });
  await goto('saves');
  await button('Export run (download)');
  const exported = join(artifacts, `blackwall-run-${child}.json`);
  let record: RunRecord | undefined;
  for (let i = 0; i < 80 && !record; i++) {
    try { record = JSON.parse(await readFile(exported, 'utf8')) as RunRecord; } catch { await delay(75); }
  }
  assert.ok(record, 'Chrome downloaded a run record');
  assert.equal(record.lineage?.branchTick, 6);
  assert.equal(record.operatorEntries?.[0]?.operation.kind, 'action');
  const replay = await replayRecord(record);
  assert.ok(replay.match, replay.desync ?? undefined);
  await goto('results');
  await until(`${node('.after-action')}?.textContent.includes('Decisions and outcomes')`, 'after-action report');
  console.log(`Seed 42 browser gate: normal work, incident, tick 6 graph deltas, pause, branch, resume, export and offline replay ${replay.actualHash.slice(0, 12)}.`);

  await goto('setup');
  await select(node('#setup-defender'), 'model');
  await click(node('#setup-mock'));
  await until(`${node('#setup-mock')}?.checked`, 'mock explicitly enabled');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId !== ${JSON.stringify(child)} && ${workspace}?.dataset.runId`, 'new mock run');
  await settled(0);
  await until(`${node('.console-controls .status .tag.mock')}?.textContent === 'MOCK'`, 'mock source label');
  for (let tick = 1; tick <= 5; tick++) { await button('Step'); await settled(tick); }
  await button('Begin incident');
  await until(`${node('.console-controls .status')}?.textContent.includes('Incident active')`, 'mock incident started');
  await button('Resume');
  await until(`${node('.pill[role="status"]')}?.textContent.includes('waiting for model')`, 'mock inference pending');
  const time = performance.now();
  await button('Pause');
  await until(`${label('Pausing…')}?.disabled`, 'pause acknowledged', 1800);
  assert.ok(performance.now() - time < 1800, 'pause was acknowledged during inference');
  await button('Observer view');
  await until(`${fileService}?.offsetWidth`, 'graph available during the decision');
  await click(fileService);
  await until(`!!${node('[data-asset-inspected="file-svc"]')}`, 'inspector responds during inference');
  await settled(6);
  await delay(1100);
  assert.equal(await browser.evaluate<number>(liveTick), 6);
  console.log('Delayed mock browser gate: pause acknowledged during inference, view and asset inspector remained responsive, and playback parked at tick 6.');

  const slowRun = await runId();
  await goto('setup');
  await select(node('#setup-clock'), 'real-time');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId !== ${JSON.stringify(slowRun)} && ${workspace}?.dataset.runId`, 'new real-time run');
  await settled(0);
  await select(node('.speed-label select'), '4');
  await until(`${node('.speed-label select')}?.value === '4'`, 'four-times speed');
  for (let tick = 1; tick <= 5; tick++) { await button('Step'); await settled(tick); }
  await button('Begin incident');
  await until(`${node('.console-controls .status')}?.textContent.includes('Incident active')`, 'real-time incident started');
  await button('Resume');
  await button('Events');
  await until(`${liveTick} >= 7 && document.querySelector('[data-event-type="missed_decision"]')?.textContent.includes('deadline_miss')`, 'real-time deadline miss and continued clock');
  await button('Pause');
  await until(`${state}?.dataset.activity === 'idle'`, 'real-time clock parked');
  console.log('Real-time browser gate: a delayed mock decision missed its deadline and the world advanced into the next tick.');

  const realTimeRun = await runId();
  await goto('setup');
  await select(node('#setup-defender'), 'playbook');
  await select(node('#setup-clock'), 'turn');
  await click(node('#run-setup input[name="orgpreset"]:not(:checked)'));
  await button('200 assets');
  await until(`Array.from(document.querySelectorAll('#run-setup .preview dt')).some(el => el.textContent === 'Assets' && /^200( |$)/.test(el.nextElementSibling.textContent))`, '200-asset setup preview');
  await button('Start new run');
  await until(`${workspace}?.dataset.runId !== ${JSON.stringify(realTimeRun)} && ${workspace}?.dataset.runId`, 'generated run');
  await until(`${map}?.dataset.assets === '200' && !!${node('.opmap-group-link')}`, '200-asset group overview');
  assert.equal(await browser.evaluate(`document.querySelectorAll('.opmap-node').length`), 0);
  await click(node('.opmap-group-link'));
  await until(`document.querySelectorAll('.opmap-node').length > 0`, 'department drill-down');
  console.log('Generated organization browser smoke: 200-asset overview and department drill-down passed.');
  console.log(`Screenshots and test export: ${artifacts}`);
} catch (error) {
  if (browser) {
    try {
      const { data: png } = await browser.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
      await writeFile(join(artifacts, 'failure.png'), Buffer.from(png, 'base64'));
    } catch { /* preserve the test error */ }
  }
  throw error;
} finally {
  try { await browser?.close(); } finally {
    await server.close();
    const actualData = await realpath(data);
    if (actualData !== data || dirname(actualData) !== temporaryRoot) throw new Error('Unexpected browser test data directory');
    await rm(actualData, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
}
