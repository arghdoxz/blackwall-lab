// Offline benchmark of org generation and adaptive runs across org sizes.
// Pure simulation: no network, no shell, no real systems. Run: npx tsx tools/bench-org.ts
import { performance } from 'node:perf_hooks';
import { generateOrg, Run, createPolicyDecider, ORG_MAX_SIZE, clampOrgSize } from '@blackwall/core';
import { buildPrompt } from '@blackwall/providers';

const SIZES = [12, 50, 200, 500, 1000, 2000];
const TEMPLATE = 'finance' as const;
const ORG_SEED = 3;
const RUN_SEED = 42;
const EPISODE_LENGTH = 40;
const INCIDENT_AT = 5;
const REPEATS = 3;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const mb = (bytes: number): number => bytes / (1024 * 1024);
const kb = (obj: unknown): number => JSON.stringify(obj).length / 1024;

function newRun(org: ReturnType<typeof generateOrg>): Run {
  return new Run({
    seed: RUN_SEED,
    org,
    decider: createPolicyDecider('adaptive'),
    incidentAt: INCIDENT_AT,
    episodeLength: EPISODE_LENGTH,
  });
}

interface Row {
  requested: number;
  effective: number;
  assets: number;
  genMs: number;
  wallMs: number;
  jobs: number;
  heapMb: number;
  rssMb: number;
  recordKb: number;
  peakProjKb: number;
  peakTick: number;
  maxTokens: number;
}

const rows: Row[] = [];

for (const size of SIZES) {
  // 1) Generation time, median of REPEATS.
  const genTimes: number[] = [];
  let org = generateOrg({ seed: ORG_SEED, size, template: TEMPLATE });
  for (let i = 0; i < REPEATS; i++) {
    const t0 = performance.now();
    org = generateOrg({ seed: ORG_SEED, size, template: TEMPLATE });
    genTimes.push(performance.now() - t0);
  }

  // 2) Full adaptive run, timed with runToEnd, median of REPEATS.
  const wallTimes: number[] = [];
  const heapDeltas: number[] = [];
  const rssDeltas: number[] = [];
  let jobs = 0;
  let recordKb = 0;
  for (let i = 0; i < REPEATS; i++) {
    const before = process.memoryUsage();
    const run = newRun(org);
    const t0 = performance.now();
    await run.runToEnd();
    const wall = performance.now() - t0;
    const after = process.memoryUsage();
    wallTimes.push(wall);
    heapDeltas.push(mb(after.heapUsed - before.heapUsed));
    rssDeltas.push(mb(after.rss - before.rss));
    jobs = run.projection().work.completed;
    recordKb = kb(run.record());
  }

  // 3) Untimed stepped pass: peak projection size and max estimated prompt tokens over ticks.
  const stepped = newRun(org);
  let peakProjKb = 0;
  let peakTick = -1;
  let maxTokens = 0;
  const sample = () => {
    const p = stepped.projection();
    const k = kb(p);
    if (k > peakProjKb) {
      peakProjKb = k;
      peakTick = p.tick;
    }
    const t = buildPrompt(p).estimatedPromptTokens;
    if (t > maxTokens) maxTokens = t;
  };
  sample();
  while (!stepped.isComplete) {
    const r = await stepped.step();
    sample();
    if (!r.advanced) break;
  }

  rows.push({
    requested: size,
    effective: clampOrgSize(size),
    assets: org.assets.length,
    genMs: median(genTimes),
    wallMs: median(wallTimes),
    jobs,
    heapMb: median(heapDeltas),
    rssMb: median(rssDeltas),
    recordKb,
    peakProjKb,
    peakTick,
    maxTokens,
  });
}

const f = (n: number, d = 1) => n.toFixed(d);
console.log(`Blackwall org bench | template=${TEMPLATE} orgSeed=${ORG_SEED} runSeed=${RUN_SEED} episode=${EPISODE_LENGTH} incidentAt=${INCIDENT_AT} | ORG_MAX_SIZE=${ORG_MAX_SIZE} | node ${process.version}`);
console.log(`Prompt tokens = buildPrompt().estimatedPromptTokens (chars/4 estimator from providers). Times: performance.now(), median of ${REPEATS}. Memory deltas are noisy without forced GC.`);
console.log('');
console.log('| Requested | Effective size | Assets | generateOrg ms | Run wall ms | Jobs completed | Heap delta MB | RSS delta MB | Record KB | Peak projection KB (tick) | Max est. prompt tokens |');
console.log('|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const r of rows) {
  console.log(`| ${r.requested} | ${r.effective}${r.effective !== r.requested ? ' (clamped)' : ''} | ${r.assets} | ${f(r.genMs, 2)} | ${f(r.wallMs, 1)} | ${r.jobs} | ${f(r.heapMb, 2)} | ${f(r.rssMb, 2)} | ${f(r.recordKb, 1)} | ${f(r.peakProjKb, 1)} (t${r.peakTick}) | ${r.maxTokens} |`);
}
