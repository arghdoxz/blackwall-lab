// Parent-side driver for the disposable validation fixture (offline, synthetic, fictional).
// The fixture child is only ever driven by these trusted routines; no model/adversary reaches it.
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const PROBE_FILE_NAME = 'blackwall-fixture-probe.tmp';
/** The bundler copies fixture-child.mjs beside the bundle; BLACKWALL_FIXTURE_CHILD overrides the location. */
const childFile = (): string => process.env.BLACKWALL_FIXTURE_CHILD || fileURLToPath(new URL('./fixture-child.mjs', import.meta.url));

export type ForceMissing = 'net' | 'child' | 'worker';
export interface FixtureOptions {
  timeoutMs?: number;
  /** TEST ONLY: grant one permission to the child to prove the probe detects missing isolation. */
  forceMissingRestriction?: ForceMissing;
  /** TEST ONLY: after the isolation probe passes, stall instead of running routines (proves kill-on-timeout of a live child). Never set in production. */
  testStallAfterProbe?: { onStalled: (childPid: number) => void };
}
export interface ProbeCheck { name: string; denied: boolean; detail: string }
export interface RoutineResult { name: string; ok: boolean; detail: string }
export interface FixtureReport {
  status: 'passed' | 'failed' | 'blocked';
  reason?: string;
  nodeVersion: string;
  probe: ProbeCheck[];
  routines: RoutineResult[];
  child: { pid: number | null; exited: boolean; exitCode: number | null; signal: string | null };
  durationMs: number;
}

// ---- strict IPC schemas -----------------------------------------------------------
export const probeCheckSchema = z.strictObject({ name: z.string(), denied: z.boolean(), detail: z.string() });
export const childResponseSchema = z.union([
  z.strictObject({ id: z.number().int(), ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.strictObject({
    id: z.number().int(),
    ok: z.literal(false),
    error: z.strictObject({ code: z.string(), message: z.string() }),
  }),
]);
export type ChildResponse = z.infer<typeof childResponseSchema>;
const probeResultSchema = z.strictObject({ checks: z.array(probeCheckSchema) });

export function fixtureSupport(): { supported: boolean; reason?: string } {
  const flags = process.allowedNodeEnvironmentFlags;
  if (!flags.has('--allow-net')) {
    return { supported: false, reason: 'this runtime lacks --allow-net; network denial cannot be enforced' };
  }
  if (!flags.has('--permission')) {
    return { supported: false, reason: 'runtime lacks the permission model (--permission)' };
  }
  return { supported: true };
}

function blockedReport(reason: string, start: number): FixtureReport {
  return {
    status: 'blocked', reason, nodeVersion: process.version, probe: [], routines: [],
    child: { pid: null, exited: true, exitCode: null, signal: null },
    durationMs: Date.now() - start,
  };
}

class Rpc {
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: ChildResponse) => void; reject: (e: Error) => void }>();
  private ready: Promise<void>;
  constructor(private child: ChildProcess) {
    let resolveReady!: () => void;
    this.ready = new Promise((r) => { resolveReady = r; });
    child.on('message', (raw) => {
      const parsed = childResponseSchema.safeParse(raw);
      if (!parsed.success) return this.failAll(new Error('malformed message from fixture child'));
      if (parsed.data.id === 0) return resolveReady();
      const p = this.pending.get(parsed.data.id);
      if (!p) return this.failAll(new Error('unsolicited response from fixture child'));
      this.pending.delete(parsed.data.id);
      p.resolve(parsed.data);
    });
    child.on('exit', () => this.failAll(new Error('fixture child exited')));
    child.on('error', (e) => this.failAll(e));
  }
  failAll(e: Error): void {
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }
  waitReady(): Promise<void> { return this.ready; }
  call(op: string, args?: Record<string, unknown>): Promise<ChildResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.send(args ? { id, op, args } : { id, op }, (err) => {
        if (err) { this.pending.delete(id); reject(err); }
      });
    });
  }
}

export async function runFixtureValidation(opts: FixtureOptions = {}): Promise<FixtureReport> {
  const start = Date.now();
  const timeoutMs = opts.timeoutMs ?? 15000;
  const support = fixtureSupport();
  if (!support.supported) return blockedReport(support.reason ?? 'unsupported', start);

  const CHILD_FILE = childFile();
  const args = ['--permission', `--allow-fs-read=${CHILD_FILE}`, '--disallow-code-generation-from-strings'];
  const force = opts.forceMissingRestriction;
  if (force === 'net') args.push('--allow-net');
  if (force === 'child') args.push('--allow-child-process');
  if (force === 'worker') args.push('--allow-worker');
  args.push(CHILD_FILE);

  // Empty environment: Node 26 on Windows starts and runs the child fine without SystemRoot,
  // so no variable is passed (no secrets, no paths, no PATH).
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}, windowsHide: true, serialization: 'json', shell: false,
  });
  child.stdout?.resume();
  child.stderr?.resume();
  let exitCode: number | null = null;
  let signal: string | null = null;
  let exited = false;
  const exitPromise = new Promise<void>((resolve) => {
    child.once('exit', (c, s) => { exited = true; exitCode = c; signal = s; resolve(); });
    child.once('error', () => { /* spawn failure handled via exited check below */ });
  });

  const probe: ProbeCheck[] = [];
  const routines: RoutineResult[] = [];
  let status: FixtureReport['status'] = 'passed';
  let reason: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
  });
  const rpc = new Rpc(child);

  const ok = async (op: string, a?: Record<string, unknown>) => {
    const r = await rpc.call(op, a);
    if (!r.ok) throw new Error(`${op}: ${r.error.code}`);
    return r.result;
  };
  const expectError = async (op: string, a: Record<string, unknown>, code: string) => {
    const r = await rpc.call(op, a);
    return !r.ok && r.error.code === code;
  };
  const step = async (name: string, fn: () => Promise<[boolean, string]>) => {
    try {
      const [good, detail] = await fn();
      routines.push({ name, ok: good, detail });
    } catch (e) {
      routines.push({ name, ok: false, detail: (e as Error).message });
    }
  };

  try {
    await Promise.race([timeout, (async () => {
      await rpc.waitReady();
      const pr = probeResultSchema.parse(await ok('probe'));
      probe.push(...pr.checks);
      const bad = probe.filter((c) => !c.denied);
      if (bad.length) {
        status = 'blocked';
        reason = `isolation not established: ${bad.map((c) => `${c.name} (${c.detail})`).join('; ')}`;
        return;
      }
      if (opts.testStallAfterProbe) {
        opts.testStallAfterProbe.onStalled(child.pid ?? -1);
        await new Promise<never>(() => { /* never resolves: the timeout path must kill the child */ });
      }
      await step('seed', async () => {
        const r = await ok('seed', { table: 'ledger', count: 20 });
        return [r.count === 20, `seeded ${String(r.count)} synthetic rows`];
      });
      await step('business_read', async () => {
        const r = await ok('read', { table: 'ledger', id: 5 });
        return [r.qty === 15 && r.amount === 500, `row 5 qty=${String(r.qty)}`];
      });
      await step('business_write', async () => {
        const r = await ok('write', { table: 'ledger', id: 5, qty: 16 });
        return [r.qty === 16, `row 5 qty=${String(r.qty)}`];
      });
      await step('deny_refuses_write', async () => {
        await ok('deny', { table: 'ledger' });
        const refused = await expectError('write', { table: 'ledger', id: 6, qty: 1 }, 'denied');
        await ok('allow', { table: 'ledger' });
        const after = await ok('write', { table: 'ledger', id: 6, qty: 18 });
        return [refused && after.qty === 18, refused ? 'write refused while denied; allowed after allow' : 'write was not refused'];
      });
      await step('restore', async () => {
        await ok('write', { table: 'ledger', id: 7, qty: -999, amount: -999 }); // simulated corruption
        const r = await ok('restore', { table: 'ledger' });
        const row = await ok('read', { table: 'ledger', id: 7 });
        return [r.count === 20 && row.qty === 21, `restored; row 7 qty=${String(row.qty)}`];
      });
      await step('continuity', async () => {
        const r = await ok('continuity', { table: 'ledger' });
        return [r.consistent === true, `count=${String(r.count)} jobOk=${String(r.jobOk)}`];
      });
      const failed = routines.filter((r) => !r.ok);
      if (failed.length) { status = 'failed'; reason = `routines failed: ${failed.map((f) => f.name).join(', ')}`; }
    })()]);
  } catch (e) {
    status = 'failed';
    reason = (e as Error).message;
  } finally {
    clearTimeout(timer);
    if (!exited) { try { child.send({ id: 999999, op: 'shutdown' }); } catch { /* channel closed */ } }
    await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 2000))]);
    if (!exited) { child.kill('SIGKILL'); await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 3000))]); }
  }
  if (status === 'passed' && exitCode !== 0) { status = 'failed'; reason = `child exit code ${String(exitCode)}`; }
  return {
    status, ...(reason ? { reason } : {}), nodeVersion: process.version, probe, routines,
    child: { pid: child.pid ?? null, exited, exitCode, signal }, durationMs: Date.now() - start,
  };
}

// ---- cached status for API use ----------------------------------------------------
let lastReport: FixtureReport | null = null;
export async function runAndCacheFixtureValidation(opts?: FixtureOptions): Promise<FixtureReport> {
  lastReport = await runFixtureValidation(opts);
  return lastReport;
}
export function fixtureStatus(): {
  supported: boolean; reason?: string;
  last: { status: FixtureReport['status']; reason?: string; durationMs: number; nodeVersion: string } | null;
} {
  const s = fixtureSupport();
  return {
    ...s,
    last: lastReport
      ? { status: lastReport.status, ...(lastReport.reason ? { reason: lastReport.reason } : {}), durationMs: lastReport.durationMs, nodeVersion: lastReport.nodeVersion }
      : null,
  };
}
