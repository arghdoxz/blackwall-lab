// Phase 07 browser gate: the Research page (create, trial, resume, stop, charts) and the Results score card. Offline, rules and mock only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../apps/server/src/app';
import { launchBrowser, type BrowserDriver } from './browser-driver';

const artifacts = resolve('exports/phase07');
const temporaryRoot = await realpath(tmpdir());
const data = await mkdtemp(join(temporaryRoot, 'blackwall-phase07-'));
await mkdir(artifacts, { recursive: true });
process.env.BLACKWALL_EXPERIMENTS_DIR = join(data, 'experiments');
const server = await startServer({ port: 0, dataDir: data, runsDir: join(data, 'runs'), providerUrl: 'http://127.0.0.1:1/v1' });
let browser: BrowserDriver | undefined;
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), checks: [] as string[], screenshots: [] as string[] };
const ok = (text: string) => { (results.checks as string[]).push(text); console.log(`ok: ${text}`); };

const node = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const label = (text: string) => `Array.from(document.querySelectorAll('button')).find(el => el.offsetWidth && el.textContent.trim() === ${JSON.stringify(text)})`;

async function until<T>(expression: string, description: string, timeout = 30_000): Promise<T> {
  const deadline = performance.now() + timeout;
  do {
    const result = await browser!.evaluate<T>(expression);
    if (result) return result;
    await delay(80);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${description}.`);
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
const button = (text: string) => click(label(text));
async function set(expression: string, value: string, event = 'change') {
  await until(`!!(${expression})`, expression);
  await browser!.evaluate(`(() => {
    const input = ${expression};
    const proto = input.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
  })()`);
}
async function goto(route: string) {
  await browser!.evaluate(`location.hash = '#/${route}'`);
  await until(`document.querySelector('.rail a[aria-current="page"]')?.getAttribute('href') === '#/${route}'`, `${route} page`);
}
const detail = node('[data-testid="experiment-detail"]');
const status = () => browser!.evaluate<string>(`${detail}?.dataset.status ?? ''`);
const doneCount = () => browser!.evaluate<number>(`Number(${detail}?.dataset.done ?? -1)`);

async function shot(name: string, width: number, height: number, theme: 'dark' | 'light', scrollTo?: string) {
  await browser!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await browser!.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  await delay(250);
  await browser!.evaluate(scrollTo ? `(() => { const t = ${scrollTo}; const s = (t || document.querySelector('.research-page') || document.body).closest('.page-scroll'); if (t && s) s.scrollTop = t.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - 8; })()` : `(document.querySelector('.research-page') || document.querySelector('.results-page')).closest('.page-scroll').scrollTop = 0`);
  await delay(250);
  const geometry = await browser!.evaluate<{ horizontal: boolean }>(`({ horizontal: document.documentElement.scrollWidth > innerWidth })`);
  assert.equal(geometry.horizontal, false, `${name} has a horizontal page scroll`);
  const { data: png } = await browser!.send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  const file = `${name}-${width}x${height}${theme === 'light' ? '-light' : ''}.png`;
  await writeFile(join(artifacts, file), Buffer.from(png, 'base64'));
  (results.screenshots as string[]).push(`exports/phase07/${file}`);
}

try {
  browser = await launchBrowser(process.cwd());
  console.log('Chrome connected to the phase 07 test.');
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: `${server.url}?nowizard#/research` });
  await until(`${node('[data-testid="research-page"]')}?.offsetWidth && !!${node('[data-testid="preset-select"] option')}`, 'research page');
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  assert.equal(await browser.evaluate(`document.querySelector('.rail a[aria-current="page"]')?.textContent`), 'Research');
  await goto('research');
  ok('Research route and nav item');

  // Experiment 1: trial preset widened to four dev seeds so the two-seed trial pauses before completing.
  await until(`${node('[data-testid="preset-select"]')}?.value === 'trial' && ${node('[aria-label="Dev seeds to"]')}?.value === '42'`, 'trial defaults loaded');
  await set(node('[aria-label="Dev seeds to"]'), '44', 'input');
  await set(node('input[placeholder^="trial"]'), 'browser trial', 'input');
  await button('Create experiment');
  await until(`${detail}?.dataset.status === 'created'`, 'created experiment');
  assert.equal(await browser.evaluate(`${detail}?.dataset.total`), '16');
  ok('created a trial experiment (16 jobs)');

  await button('Run trial (2 seeds)');
  await until(`${detail}?.dataset.status === 'running' || ${detail}?.dataset.status === 'paused'`, 'trial started');
  await until(`${detail}?.dataset.status === 'paused'`, 'trial paused', 60_000);
  assert.equal(await doneCount(), 8);
  await until(`!!${node('[data-testid="arm-table"] tbody tr')}`, 'arm table');
  ok('trial of 2 seeds ran 8 jobs and paused');

  await button('Resume');
  await until(`${detail}?.dataset.status === 'complete'`, 'experiment complete', 90_000);
  assert.equal(await doneCount(), 16);
  const rows = await browser.evaluate<number>(`document.querySelectorAll('[data-testid="split-dev"] [data-testid="arm-table"]:first-of-type tbody tr').length`);
  assert.ok(rows >= 3, `arm table rows ${rows}`);
  const charts = await browser.evaluate<{ strip: number; paired: number; history: number; total: number }>(`({
    strip: document.querySelectorAll('[data-testid="chart-strip"] svg').length, paired: document.querySelectorAll('[data-testid="chart-paired"] svg').length,
    history: document.querySelectorAll('[data-testid="chart-history"] svg').length, total: document.querySelectorAll('.rs-chart svg').length })`);
  assert.ok(charts.strip >= 1 && charts.paired >= 1 && charts.history >= 1, `charts ${JSON.stringify(charts)}`);
  assert.ok(await browser.evaluate(`!!${node('[data-testid="diagnostics"]')}?.textContent.includes('Degeneracy check')`), 'degeneracy statement');
  assert.ok(await browser.evaluate(`!!${node('[data-testid="score-definition"]')}`), 'score definition');
  results.charts = charts;
  results.armTableRows = rows;
  ok(`resume completed 16/16; arm table (${rows} ranked rows) and charts ${JSON.stringify(charts)} rendered`);

  await shot('research', 1366, 768, 'dark');
  await shot('research-charts', 1366, 768, 'dark', node('[data-testid="chart-strip"]'));
  await shot('research', 1920, 1080, 'dark');
  await shot('research-charts', 1920, 1080, 'dark', node('[data-testid="chart-strip"]'));
  await shot('research', 1366, 768, 'light');
  await shot('research-charts', 1366, 768, 'light', node('[data-testid="chart-paired"]'));
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  await browser.evaluate(`document.documentElement.dataset.theme = 'dark'`);

  // Experiment 2: stop mid-run.
  await set(node('[data-testid="preset-select"]'), 'custom');
  await until(`${node('[data-testid="preset-select"]')}?.value === 'custom'`, 'custom preset');
  await set(node('[aria-label="Dev seeds from"]'), '41', 'input');
  await set(node('[aria-label="Dev seeds to"]'), '100', 'input');
  await set(node('input[placeholder^="custom"]'), 'browser stop', 'input');
  await until(`Array.from(document.querySelectorAll('.rs-arms input')).length > 0`, 'arms');
  await browser.evaluate(`(() => { for (const el of document.querySelectorAll('.rs-arms input')) if (!['none','adaptive'].includes(el.parentElement.textContent.trim()) && el.checked) el.click(); })()`);
  await browser.evaluate(`(() => { for (const el of document.querySelectorAll('.rs-arms input')) if (['none','adaptive'].includes(el.parentElement.textContent.trim()) && !el.checked) el.click(); })()`);
  await button('Create experiment');
  await until(`${detail}?.dataset.status === 'created' && ${detail}?.dataset.total === '180'`, 'second experiment created');
  await button('Start full');
  await until(`${detail}?.dataset.status === 'running' && Number(${detail}.dataset.done) >= 2`, 'second experiment progressing');
  await button('Stop');
  await until(`${detail}?.dataset.status === 'paused'`, 'second experiment paused after Stop', 30_000);
  const stoppedAt = await doneCount();
  assert.ok(stoppedAt > 0 && stoppedAt < 180, `stopped at ${stoppedAt}`);
  await delay(1800);
  assert.equal(await doneCount(), stoppedAt, 'nothing resumed by itself');
  ok(`Stop paused the second experiment at ${stoppedAt}/180 and it stayed paused`);
  results.stopMidRun = { stoppedAt, total: 180 };
  await shot('research-progress', 1366, 768, 'dark');

  // Results score card.
  await goto('setup');
  await set(node('#setup-defender'), 'adaptive');
  await button('Start new run');
  await goto('sim');
  await until(`!!${label('Begin incident')}`, 'begin incident available');
  await button('Begin incident');
  await until(`!!${label('Run to end')}`, 'run to end available');
  await button('Run to end');
  await until(`${node('[data-testid="run-state"]')}?.dataset.status === 'complete' && ${node('[data-testid="run-state"]')}?.dataset.activity === 'idle'`, 'seed-42 adaptive run complete', 60_000);
  await goto('results');
  await until(`!!${node('[data-testid="score-hidden"]')}`, 'score hidden in defender view');
  ok('defender view hides the score card');
  await button('Observer view');
  await until(`!!${node('[data-testid="score-card"]')}`, 'score card', 30_000);
  const total = await browser.evaluate<string>(`${node('[data-testid="score-total"]')}.textContent`);
  assert.ok(Number.isFinite(Number(total)), `score total ${total}`);
  // The incident ran (begun manually at tick 0, so not the CLI's tick-5 config): harm must be scored against the baseline, not N/A.
  const harmRow = await browser.evaluate<string>(`Array.from(document.querySelectorAll('[data-testid="score-card"] tr')).map(r => r.textContent).find(t => t.startsWith('Harm')) ?? ''`);
  assert.ok(!harmRow.includes('N/A'), `harm term applicable after the incident (${harmRow})`);
  assert.ok(Number(total) > 50 && Number(total) < 100, `adaptive score in a plausible range (${total})`);
  results.scoreCard = { seed: 42, defender: 'adaptive', total };
  ok(`observer view shows the score card (${total} / 100)`);
  await shot('results-score', 1366, 768, 'dark', node('#h-score'));
  await shot('results-score', 1920, 1080, 'dark', node('#h-score'));

  results.finishedAt = new Date().toISOString();
  results.status = 'passed';
  await writeFile(join(artifacts, 'browser-results.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(`Phase 07 browser gate passed. Artifacts: ${artifacts}`);
} catch (error) {
  results.status = 'failed';
  results.error = (error as Error).message;
  await writeFile(join(artifacts, 'browser-results.json'), `${JSON.stringify(results, null, 2)}\n`).catch(() => undefined);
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
