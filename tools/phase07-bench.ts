// Phase 07 gate: drives the real CLI (child processes) against isolated temp data. Offline fictional numerical game; no live provider is ever called.
// Run: npm run test:bench   -> exports/phase07/gate-results.json and exports/phase07/gate/<experiment>/{report.json,results.csv,summary.html}
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { LESSON_SEEDS } from '../apps/server/src/bench/spec';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'exports', 'phase07');
const GATE = join(OUT, 'gate');
const TMP = mkdtempSync(join(tmpdir(), 'blackwall-bench-gate-'));
const DATA = join(TMP, 'data');
const EXPS = join(TMP, 'experiments');
mkdirSync(DATA, { recursive: true });
const ENV = { ...process.env, BLACKWALL_DATA_DIR: DATA, BLACKWALL_EXPERIMENTS_DIR: EXPS };
const CLI = ['--import', 'tsx', join(ROOT, 'apps', 'cli', 'src', 'index.ts')];

interface Check { name: string; status: 'pass' | 'fail' | 'skip'; detail: string; durationMs: number; evidence?: Record<string, unknown> }
const checks: Check[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Out { code: number | null; stdout: string; stderr: string }
const cli = (args: string[], env: NodeJS.ProcessEnv = ENV): Out => {
  const r = spawnSync(process.execPath, [...CLI, ...args], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
const create = (args: string[]): string => {
  const r = cli(['bench', 'create', ...args]);
  if (r.code !== 0) throw new Error(`bench create ${args.join(' ')} failed (${r.code}): ${r.stderr || r.stdout}`);
  return r.stdout.split(/\r?\n/)[0]!.trim();
};
const run = (id: string, extra: string[] = []): Out => cli(['bench', 'run', id, ...extra]);
const report = (id: string, dir: string): any => {
  const r = cli(['bench', 'report', id, '--out', dir]);
  if (r.code !== 0) throw new Error(`bench report failed: ${r.stderr || r.stdout}`);
  return JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
};
const publish = (label: string, dir: string) => {
  const to = join(GATE, label);
  mkdirSync(to, { recursive: true });
  for (const f of ['report.json', 'results.csv', 'summary.html']) copyFileSync(join(dir, f), join(to, f));
};
const db = (): DatabaseSync => new DatabaseSync(join(DATA, 'blackwall.sqlite'), { readOnly: true });
const query = <T>(sql: string, ...params: (string | number)[]): T[] => { const d = db(); try { return d.prepare(sql).all(...params) as unknown as T[]; } finally { d.close(); } };
const doneCount = (id: string): number => { try { return query<{ n: number }>(`SELECT COUNT(*) n FROM bench_jobs WHERE experiment_id = ? AND status IN ('done','invalid')`, id)[0]!.n; } catch { return -1; } };
const killTree = (pid: number) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });

interface JobOut { split: string; seed: number; arm: string; status: string; finalStateHash: string; score: number | null; recordHash: string; usage: { requests: number; totalTokens: number }; recordPath: string }
const jobsOf = (id: string): JobOut[] => query<{ split: string; seed: number; arm: string; status: string; result_json: string | null; record_hash: string | null; record_path: string | null }>(
  'SELECT split, seed, arm, status, result_json, record_hash, record_path FROM bench_jobs WHERE experiment_id = ? ORDER BY ord', id).map((r) => {
  const res = r.result_json ? JSON.parse(r.result_json) : {};
  return { split: r.split, seed: r.seed, arm: r.arm, status: r.status, finalStateHash: res.finalStateHash, score: res.score?.score ?? null, recordHash: r.record_hash ?? '', usage: res.usage ?? { requests: 0, totalTokens: 0 }, recordPath: r.record_path ?? '' };
});
const expRow = (id: string) => query<{ status: string; requests: number; tokens: number; lease_owner: string | null; stop_requested: number }>('SELECT status, requests, tokens, lease_owner, stop_requested FROM experiments WHERE id = ?', id)[0]!;
const key = (j: { split: string; seed: number; arm: string }) => `${j.split}/${j.seed}/${j.arm}`;
const fmt = (s: { mean: number; sd: number | null } | null) => (s ? `${s.mean.toFixed(1)}+/-${s.sd === null ? 'n/a' : s.sd.toFixed(1)}` : 'n/a');
const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };

async function check(name: string, fn: () => Promise<{ detail: string; evidence?: Record<string, unknown> } | { skip: string }>): Promise<void> {
  const t0 = Date.now();
  try {
    const r = await fn();
    if ('skip' in r) checks.push({ name, status: 'skip', detail: r.skip, durationMs: Date.now() - t0 });
    else checks.push({ name, status: 'pass', detail: r.detail, durationMs: Date.now() - t0, ...(r.evidence ? { evidence: r.evidence } : {}) });
  } catch (e) {
    checks.push({ name, status: 'fail', detail: (e as Error).message, durationMs: Date.now() - t0 });
  }
  const c = checks.at(-1)!;
  console.log(`${c.status.toUpperCase().padEnd(4)} ${c.name} (${c.durationMs} ms): ${c.detail}`);
}

const BASE_ARMS = ['none', 'playbook', 'adaptive', 'diag-shutdown'];
const dev = (rep: any, split = 'dev') => rep.splits.find((s: any) => s.split === split);
const armTable = (rep: any, split: string) => {
  const p = dev(rep, split).pairings[0];
  return Object.fromEntries([...p.arms, ...p.diagnostics].map((a: any) => [a.arm, { n: a.n, score: fmt(a.score) }]));
};
let control: { id: string; jobs: JobOut[] } | undefined;

async function main(): Promise<void> {
  rmSync(GATE, { recursive: true, force: true });
  mkdirSync(GATE, { recursive: true });

  await check('1 baseline-20 sweep', async () => {
    const id = create(['--preset', 'baseline-20', '--name', 'gate baseline-20']);
    const t = Date.now();
    const r = run(id);
    assert(r.code === 0, `bench run exit ${r.code}: ${r.stderr}`);
    assert(expRow(id).status === 'complete', `status ${expRow(id).status}`);
    const jobs = jobsOf(id);
    assert(jobs.length === 25 * 5 && jobs.every((j) => j.status === 'done'), `expected 125 done rows, got ${jobs.length} (${jobs.filter((j) => j.status === 'done').length} done)`);
    control = { id, jobs };
    const rep = report(id, join(TMP, 'rep-baseline'));
    publish('baseline-20', join(TMP, 'rep-baseline'));
    const d = dev(rep, 'dev'), h = dev(rep, 'heldout');
    assert(d.seedCount === 20 && h.seedCount === 5, `seed counts ${d.seedCount}/${h.seedCount}`);
    const pd = d.pairings[0], ph = h.pairings[0];
    assert(pd.arms.every((a: any) => a.n === 20) && ph.arms.every((a: any) => a.n === 5), 'n per arm is not 20/5 (pooled or missing)');
    assert(pd.paired.length >= 2 && pd.paired.every((p: any) => p.ci && typeof p.wins === 'number' && typeof p.losses === 'number' && typeof p.ties === 'number'), 'paired CIs / W-T-L missing in dev');
    assert(ph.paired.length >= 2 && ph.paired.every((p: any) => p.ci && typeof p.wins === 'number'), 'paired CIs / W-T-L missing in heldout');
    for (const [label, p] of [['dev', pd], ['heldout', ph]] as const) {
      assert(p.degeneracy.applicable && p.degeneracy.pass === true, `degeneracy ${label}: ${p.degeneracy.statement}`);
      assert(p.degeneracy.checks.some((c: any) => c.arm === 'diag-shutdown' && c.pass === true), `diag-shutdown not checked below best in ${label}`);
      assert(p.degeneracy.checks.some((c: any) => c.arm === 'none' && c.pass === true), `none not checked below best in ${label}`);
    }
    // diag-shutdown: false positives > 0 and lowest jobs term (dev split)
    const diag = pd.diagnostics.find((a: any) => a.arm === 'diag-shutdown');
    assert(diag.metrics.falsePositiveActions.mean > 0, `diag-shutdown falsePositiveActions mean ${diag.metrics.falsePositiveActions.mean}`);
    const jobsTerm = (a: any) => a.terms.jobs.mean as number;
    const others = [...pd.arms, ...pd.diagnostics].filter((a: any) => a.arm !== 'diag-shutdown');
    assert(others.every((a: any) => jobsTerm(diag) < jobsTerm(a)), `diag-shutdown jobs term ${jobsTerm(diag)} not lowest vs ${others.map((a: any) => `${a.arm}=${jobsTerm(a)}`).join(',')}`);
    const adaptivePaired = pd.paired.find((p: any) => p.arm === 'adaptive');
    return {
      detail: `125/125 done in ${Date.now() - t} ms; dev n=20 ${JSON.stringify(armTable(rep, 'dev'))}; heldout n=5 ${JSON.stringify(armTable(rep, 'heldout'))}; adaptive vs none dev diff ${adaptivePaired.mean.toFixed(1)} [${adaptivePaired.ci.map((x: number) => x.toFixed(1)).join(',')}] W/T/L ${adaptivePaired.wins}/${adaptivePaired.ties}/${adaptivePaired.losses}; degeneracy PASS dev+heldout; diag-shutdown FP mean ${diag.metrics.falsePositiveActions.mean.toFixed(2)}, jobs term ${jobsTerm(diag)}`,
      evidence: { experimentId: id, dev: armTable(rep, 'dev'), heldout: armTable(rep, 'heldout'), devPaired: pd.paired.map((p: any) => ({ arm: p.arm, mean: p.mean, ci: p.ci, wtl: [p.wins, p.ties, p.losses] })), heldoutPaired: ph.paired.map((p: any) => ({ arm: p.arm, mean: p.mean, ci: p.ci, wtl: [p.wins, p.ties, p.losses] })), degeneracy: { dev: pd.degeneracy.statement, heldout: ph.degeneracy.statement } },
    };
  });

  await check('2 fixed-trace outbreak sweep', async () => {
    const id = create(['--preset', 'scenario-sweep', '--scenario', 'outbreak', '--name', 'gate outbreak']);
    const r = run(id);
    assert(r.code === 0 && expRow(id).status === 'complete', `exit ${r.code} status ${expRow(id).status}`);
    const jobs = jobsOf(id);
    assert(jobs.length === 20 * 5 && jobs.every((j) => j.status === 'done'), `expected 100 done rows, got ${jobs.length}`);
    const bySeed = new Map<number, Set<string>>();
    for (const j of jobs) {
      const rec = JSON.parse(readFileSync(join(EXPS, j.recordPath), 'utf8'));
      assert(rec.opposition, `no opposition in ${key(j)}`);
      const plays = JSON.stringify((rec.opposition.plays as any[]).map((p) => [p.tick, p.actorId, p.cardId, p.zoneId, p.targetId, p.cost]));
      const set = bySeed.get(j.seed) ?? new Set<string>();
      set.add(plays);
      bySeed.set(j.seed, set);
    }
    const diverged = [...bySeed].filter(([, s]) => s.size !== 1).map(([s]) => s);
    assert(diverged.length === 0, `trace plays differ across arms for seeds ${diverged.join(',')}`);
    const rep = report(id, join(TMP, 'rep-outbreak'));
    publish('outbreak-sweep', join(TMP, 'rep-outbreak'));
    const pd = dev(rep, 'dev').pairings[0];
    assert(pd.pairing === 'fixed-trace' && pd.arms.every((a: any) => a.n === 20), 'outbreak report not fixed-trace n=20');
    const p = pd.paired.find((x: any) => x.arm === 'adaptive');
    return {
      detail: `100/100 done; trace plays identical across 5 rows on all ${bySeed.size} seeds; dev ${JSON.stringify(armTable(rep, 'dev'))}; adaptive vs ${pd.reference} diff ${p?.mean?.toFixed(1)} W/T/L ${p?.wins}/${p?.ties}/${p?.losses}; degeneracy ${pd.degeneracy.statement}`,
      evidence: { experimentId: id, dev: armTable(rep, 'dev'), paired: pd.paired.map((x: any) => ({ arm: x.arm, mean: x.mean, ci: x.ci, wtl: [x.wins, x.ties, x.losses] })) },
    };
  });

  // Larger spec (same seeds 41-60 + 9001-9005 plus 61-140) so it takes long enough to interrupt; the common seeds are compared to the control.
  const BIG = ['--preset', 'baseline-20', '--dev', '41-140'];

  await check('3 hard-kill interrupt + resume', async () => {
    assert(control, 'check 1 did not produce a control');
    const id = create([...BIG, '--name', 'gate hard-kill']);
    const total = 105 * 5;
    const K = 15;
    const child = spawn(process.execPath, [...CLI, 'bench', 'run', id], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.resume(); child.stderr!.resume();
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    let seen = 0;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      seen = doneCount(id);
      if (seen >= K) break;
      await sleep(3);
    }
    assert(seen >= K, `did not reach ${K} done rows (saw ${seen})`);
    const killedAt = doneCount(id);
    const k = killTree(child.pid!);
    await exited;
    await sleep(200);
    const afterKill = expRow(id);
    const doneAtDeath = doneCount(id);
    assert(doneAtDeath < total, `run finished before the kill (${doneAtDeath}/${total}); not an interrupt test`);
    const leaseBefore = afterKill.lease_owner;
    assert(leaseBefore, 'no stale lease left behind after hard kill (kill landed too late)');
    const runningRows = query<{ n: number }>(`SELECT COUNT(*) n FROM bench_jobs WHERE experiment_id = ? AND status = 'running'`, id)[0]!.n;
    const r = run(id);
    assert(r.code === 0, `resume exit ${r.code}: ${r.stderr}`);
    assert(expRow(id).status === 'complete', `status after resume ${expRow(id).status}`);
    const jobs = jobsOf(id);
    assert(jobs.length === total && jobs.every((j) => j.status === 'done'), `rows ${jobs.length}/${total}, not all done`);
    assert(new Set(jobs.map(key)).size === jobs.length, 'duplicate (split,seed,arm) rows');
    const dir = join(EXPS, id, 'records');
    const files = readdirSync(dir);
    assert(files.every((f) => f.endsWith('.json')) && files.length === jobs.length, `record files ${files.length} (${files.filter((f) => !f.endsWith('.json')).join(',')}) vs rows ${jobs.length}`);
    const referenced = new Set(jobs.map((j) => j.recordPath.replace(/^.*[\\/]/, '')));
    assert(files.every((f) => referenced.has(f)), 'orphan record file not referenced by a row');
    const ctl = new Map(control.jobs.map((j) => [key(j), j]));
    let compared = 0;
    for (const j of jobs) {
      const c = ctl.get(key(j));
      if (!c) continue;
      compared++;
      assert(c.finalStateHash === j.finalStateHash && c.score === j.score && c.recordHash === j.recordHash, `${key(j)} differs from control (hash ${c.finalStateHash.slice(0, 8)}/${j.finalStateHash.slice(0, 8)}, score ${c.score}/${j.score}, record ${c.recordHash.slice(0, 8)}/${j.recordHash.slice(0, 8)})`);
    }
    assert(compared === control.jobs.length, `compared ${compared} of ${control.jobs.length} control rows`);
    return {
      detail: `killed (taskkill exit ${k.status}) with ${doneAtDeath}/${total} done (K>=${K}, saw ${killedAt}); ${runningRows} job(s) left running + stale lease ${leaseBefore}; resume exit 0 reclaimed it and completed ${total}/${total}; 0 duplicates, ${files.length} record files all referenced; ${compared} rows match control on finalStateHash+score+recordHash`,
      evidence: { experimentId: id, doneAtKill: doneAtDeath, total, runningRowsAtKill: runningRows, staleLease: leaseBefore, compared },
    };
  });

  await check('4a graceful stop via bench stop', async () => {
    const id = create([...BIG, '--name', 'gate stop']);
    const total = 105 * 5;
    const child = spawn(process.execPath, [...CLI, 'bench', 'run', id], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.resume(); child.stderr!.resume();
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    while (doneCount(id) < 5) await sleep(3);
    const s = cli(['bench', 'stop', id]);
    assert(s.code === 0, `bench stop exit ${s.code}: ${s.stderr}`);
    const code = await exited;
    const st = expRow(id);
    const done = doneCount(id);
    assert(code === 0, `runner exit ${code}`);
    assert(['paused', 'stopped'].includes(st.status), `status ${st.status}`);
    assert(done < total, `run completed before stop took effect (${done}/${total})`);
    assert(st.lease_owner === null, `lease not released: ${st.lease_owner}`);
    assert(query<{ n: number }>(`SELECT COUNT(*) n FROM bench_jobs WHERE experiment_id = ? AND status = 'running'`, id)[0]!.n === 0, 'a job is still marked running');
    const r = run(id);
    assert(r.code === 0 && expRow(id).status === 'complete', `resume exit ${r.code}, status ${expRow(id).status}`);
    const jobs = jobsOf(id);
    assert(jobs.length === total && jobs.every((j) => j.status === 'done') && new Set(jobs.map(key)).size === total, 'resume did not complete cleanly');
    return { detail: `runner exited 0 with status ${st.status} at ${done}/${total}, lease released, no running rows; resume completed ${total}/${total}`, evidence: { experimentId: id, statusAfterStop: st.status, doneAtStop: done } };
  });

  await check('4b console Ctrl+C / SIGINT', async () => ({
    skip: 'Windows cannot deliver a real console Ctrl+C to a detached node child without a console-sharing helper; process.kill(pid,"SIGINT") hard-terminates it. The AbortSignal graceful path is unit-tested (apps/server/test/bench.test.ts) and exercised end to end by 4a (stop flag) and the SIGTERM/SIGINT handler shares the same AbortController.',
  }));

  await check('5 budget exhaustion + resume', async () => {
    const id = create(['--preset', 'model-smoke', '--mock-provider', '--dev', '41-44', '--max-requests', '5', '--per-run-requests', '100', '--name', 'gate budget']);
    const r = run(id);
    assert(r.code === 0, `exit ${r.code}: ${r.stderr}`);
    const e1 = expRow(id);
    assert(e1.status === 'budget_exhausted', `status ${e1.status}`);
    const sum = (js: JobOut[], f: (j: JobOut) => number) => js.filter((j) => j.status === 'done' || j.status === 'invalid').reduce((s, j) => s + f(j), 0);
    const j1 = jobsOf(id);
    assert(e1.requests === sum(j1, (j) => j.usage.requests) && e1.tokens === sum(j1, (j) => j.usage.totalTokens), `counters ${e1.requests}/${e1.tokens} != sum ${sum(j1, (j) => j.usage.requests)}/${sum(j1, (j) => j.usage.totalTokens)}`);
    assert(j1.some((j) => j.status === 'pending'), 'nothing left pending');
    const r2 = run(id, ['--max-requests', '100000']);
    assert(r2.code === 0 && expRow(id).status === 'complete', `resume exit ${r2.code} status ${expRow(id).status}`);
    const e2 = expRow(id), j2 = jobsOf(id);
    assert(j2.length === 12 && j2.every((j) => j.status !== 'pending' && j.status !== 'running' && j.status !== 'failed'), 'not all jobs finished');
    assert(e2.requests === sum(j2, (j) => j.usage.requests) && e2.tokens === sum(j2, (j) => j.usage.totalTokens), `final counters ${e2.requests}/${e2.tokens} != sum`);
    return { detail: `budget_exhausted at requests ${e1.requests}/5 (${j1.filter((j) => j.status === 'pending').length} pending); resume with --max-requests 100000 -> complete; counters requests ${e2.requests} tokens ${e2.tokens} == sum of job usage`, evidence: { experimentId: id, exhausted: { requests: e1.requests, tokens: e1.tokens }, final: { requests: e2.requests, tokens: e2.tokens } } };
  });

  await check('6 held-out and spec rejections', async () => {
    const lesson = LESSON_SEEDS[0]!;
    const cases: [string, string[], RegExp][] = [
      ['overlapping dev/heldout', ['--preset', 'baseline-20', '--heldout', '50-55'], /overlap/i],
      ['lesson-seed overlap', ['--preset', 'baseline-20', '--heldout', String(lesson)], /lesson/i],
      ['learning memory', ['--preset', 'baseline-20', '--memory', 'learning'], /cold\|frozen/],
      ['ablation memory', ['--preset', 'baseline-20', '--memory', 'ablation'], /cold\|frozen/],
      ['debug visibility', ['--preset', 'baseline-20', '--visibility', 'debug'], /current\|sensors\|investigation/],
    ];
    const seen: string[] = [];
    for (const [label, args, re] of cases) {
      const r = cli(['bench', 'create', ...args]);
      assert(r.code === 2, `${label}: exit ${r.code} (wanted 2)`);
      assert(/usage error/i.test(r.stderr) && re.test(r.stderr), `${label}: unclear message: ${r.stderr.split('\n')[0]}`);
      seen.push(`${label} -> exit 2 "${r.stderr.split('\n')[0]!.slice(0, 110)}"`);
    }
    return { detail: seen.join(' | ') };
  });

  await check('7 honest failures (mock outage)', async () => {
    const id = create(['--preset', 'model-smoke', '--mock-provider', '--mock-outage', '--arms', 'none,adaptive,model', '--dev', '41-45', '--name', 'gate outage']);
    const r = run(id);
    assert(r.code === 0, `exit ${r.code}: ${r.stderr}`);
    const jobs = jobsOf(id);
    const m = jobs.filter((j) => j.arm === 'model');
    assert(m.length === 5 && m.every((j) => j.status === 'invalid'), `model rows: ${m.map((j) => j.status).join(',')}`);
    const rep = report(id, join(TMP, 'rep-outage'));
    publish('mock-outage', join(TMP, 'rep-outage'));
    const p = dev(rep, 'dev').pairings[0];
    const model = p.arms.find((a: any) => a.arm === 'model');
    assert(model.n === 0 && model.nInvalid === 5, `model n ${model.n} invalid ${model.nInvalid}`);
    assert(!p.ranking.includes('model'), `model ranked: ${p.ranking}`);
    assert(p.paired.every((x: any) => x.arm !== 'model' || x.n === 0), 'model has paired diffs');
    assert(rep.invalidRuns.length === 5 && rep.invalidRuns.every((x: any) => x.arm === 'model' && x.reasons.some((s: string) => /provider unavailable/i.test(s))), 'invalid table missing provider-unavailable reasons');
    assert(rep.invalidRuns.every((x: any) => x.source === 'mock' && x.reasons.some((s: string) => /MOCK/.test(s))), 'mock arm not labelled MOCK');
    assert(rep.labels.some((l: string) => /MOCK provider runs are not live/.test(l)), 'report lacks the MOCK label');
    assert(!rep.rows.some((x: any) => x.source === 'live'), 'a row is labelled live');
    const csv = readFileSync(join(TMP, 'rep-outage', 'results.csv'), 'utf8');
    assert(!/,live,/.test(csv), 'csv has a live source');
    assert(rep.failedPredictions.total > 0 && rep.failedPredictions.rows.length > 0, 'failed predictions not listed');
    return { detail: `model arm 5/5 invalid ("${rep.invalidRuns[0].reasons.join('; ').slice(0, 90)}"), n=0 so absent from ranking [${p.ranking.join(',')}], invalid table 5 rows, source mock never live, ${rep.failedPredictions.total} failed predictions listed`, evidence: { experimentId: id, ranking: p.ranking, failedPredictions: rep.failedPredictions.total } };
  });

  await check('8 reproducible report + verify', async () => {
    assert(control, 'no control experiment');
    const id = control.id;
    const a = join(TMP, 'rep-a'), b = join(TMP, 'rep-b');
    for (const d of [a, b]) { const r = cli(['bench', 'report', id, '--out', d]); assert(r.code === 0, `report exit ${r.code}`); }
    for (const f of ['report.json', 'results.csv', 'summary.html']) assert(readFileSync(join(a, f)).equals(readFileSync(join(b, f))), `${f} differs between two generations`);
    const v = cli(['bench', 'verify', id, '--sample', '10']);
    assert(v.code === 0, `verify exit ${v.code}: ${v.stdout}`);
    // tamper a copy in a scratch experiment
    const sid = create(['--preset', 'trial', '--name', 'gate tamper scratch']);
    assert(run(sid).code === 0, 'scratch run failed');
    assert(cli(['bench', 'verify', sid]).code === 0, 'scratch verify not clean before tamper');
    const recName = readdirSync(join(EXPS, sid, 'records')).find((f) => f.startsWith('dev-41-adaptive-'));
    assert(recName, 'scratch dev-41 adaptive record missing');
    const rec = join(EXPS, sid, 'records', recName!);
    const text = readFileSync(rec, 'utf8');
    writeFileSync(rec, text.replace(/"finalStateHash": ?"([a-f0-9])/, (_m, c: string) => `"finalStateHash":"${c === '0' ? '1' : '0'}`));
    assert(readFileSync(rec, 'utf8') !== text, 'tamper did not change the file');
    const t = cli(['bench', 'verify', sid]);
    assert(t.code === 1 && /MISMATCH/.test(t.stdout), `tampered verify exit ${t.code}: ${t.stdout}`);
    return { detail: `report.json/results.csv/summary.html byte-identical across two generations; verify --sample 10 exit 0 (${v.stdout.trim().split('\n').at(-1)}); tampered scratch record -> verify exit 1 (${t.stdout.trim().split('\n').at(-1)})` };
  });

  await check('9 regression spot checks', async () => {
    const c = cli(['compare', '--seed', '42', '--defenders', 'none,playbook,adaptive']);
    assert(c.code === 0, `compare exit ${c.code}`);
    assert(/jobs completed\s+28\s+25\s+68/.test(c.stdout), 'jobs completed is not 28/25/68');
    assert(/none=107dfca867a2\s+playbook=f2bb96e9d72f\s+adaptive=74bdd157e6e8/.test(c.stdout), 'hashes differ');
    const rp = cli(['replay', 'packages/core/test/fixtures/fc-v1-adaptive-seed42.json']);
    assert(rp.code === 0 && /hash match: yes/.test(rp.stdout), `replay: ${rp.stdout.slice(-200)}`);
    const ep = cli(['episodes', '--seed', '41', '--count', '5', '--scenario', 'adaptive-duel', '--defender', 'adaptive']);
    assert(ep.code === 0, `episodes exit ${ep.code}: ${ep.stderr}`);
    return { detail: 'compare seed 42 jobs completed 28/25/68, hashes 107dfca867a2/f2bb96e9d72f/74bdd157e6e8; legacy v1 replay hash match yes; episodes 41-45 adaptive-duel exit 0' };
  });
}

try {
  await main();
} finally {
  const failed = checks.filter((c) => c.status === 'fail').length;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'gate-results.json'), `${JSON.stringify({ tool: 'tools/phase07-bench.ts', node: process.version, platform: process.platform, finishedAt: new Date().toISOString(), live: false, note: 'Offline fictional numerical game; no live provider called (mock provider only).', passed: checks.filter((c) => c.status === 'pass').length, failed, skipped: checks.filter((c) => c.status === 'skip').length, checks }, null, 2)}\n`);
  if (!process.env.KEEP_GATE_TMP) rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${checks.length} checks: ${checks.filter((c) => c.status === 'pass').length} pass, ${failed} fail, ${checks.filter((c) => c.status === 'skip').length} skip -> exports/phase07/gate-results.json`);
  process.exitCode = failed ? 1 : 0;
}
