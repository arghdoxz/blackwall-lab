import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROBE_FILE_NAME, childResponseSchema, fixtureStatus, fixtureSupport, runFixtureValidation,
} from '../src/fixture/fixture.js';

const CHILD = fileURLToPath(new URL('../src/fixture/fixture-child.mjs', import.meta.url));
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('disposable fixture validation', () => {
  it('passes on this runtime with all isolation checks denied and routines ok', async () => {
    expect(fixtureSupport().supported).toBe(true);
    const r = await runFixtureValidation();
    expect(r.reason).toBeUndefined();
    expect(r.status).toBe('passed');
    const names = r.probe.map((c) => c.name);
    for (const n of ['fs_write', 'fs_read_outside', 'child_process', 'worker', 'eval', 'net_connect', 'net_listen']) {
      expect(names).toContain(n);
    }
    expect(r.probe.every((c) => c.denied)).toBe(true);
    for (const n of ['business_read', 'business_write', 'deny_refuses_write', 'restore', 'continuity']) {
      expect(r.routines.find((x) => x.name === n)?.ok).toBe(true);
    }
    expect(fixtureStatus().supported).toBe(true);
    // child exited, nothing left behind
    expect(r.child.exited).toBe(true);
    expect(r.child.pid).toBeTruthy();
    expect(pidAlive(r.child.pid as number)).toBe(false);
    expect(existsSync(path.join(tmpdir(), PROBE_FILE_NAME))).toBe(false);
  });

  it.each(['net', 'child', 'worker'] as const)('blocks and runs no routines when %s is not restricted', async (k) => {
    const r = await runFixtureValidation({ forceMissingRestriction: k });
    expect(r.status).toBe('blocked');
    expect(r.reason).toMatch(/isolation not established/);
    expect(r.routines).toHaveLength(0);
    expect(r.probe.some((c) => !c.denied)).toBe(true);
    expect(r.child.exited).toBe(true);
    if (k === 'net') expect(r.reason).toMatch(/net/);
    if (k === 'child') expect(r.reason).toMatch(/child/);
  });

  it('parent schema rejects malformed child messages', () => {
    expect(childResponseSchema.safeParse({ id: 1, ok: true, result: {} }).success).toBe(true);
    expect(childResponseSchema.safeParse({ id: 1, ok: true, result: {}, extra: 1 }).success).toBe(false);
    expect(childResponseSchema.safeParse({ id: 'x', ok: true, result: {} }).success).toBe(false);
    expect(childResponseSchema.safeParse({ id: 1, ok: false, error: 'str' }).success).toBe(false);
    expect(childResponseSchema.safeParse('hi').success).toBe(false);
  });

  it('child rejects bad messages with an error response and stays alive', async () => {
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${CHILD}`, '--disallow-code-generation-from-strings', CHILD], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {}, windowsHide: true, serialization: 'json',
    });
    const msgs: any[] = [];
    child.on('message', (m) => msgs.push(m));
    const waitFor = async (n: number) => { for (let i = 0; i < 200 && msgs.length < n; i++) await new Promise((r) => setTimeout(r, 25)); };
    try {
      await waitFor(1);
      child.send({ id: 1, op: 'bogus' });
      child.send({ id: 2, op: 'read', extra: true });
      child.send({ id: 3, op: 'read', args: [] });
      child.send({ id: 4, op: 'read', args: { table: 'ledger', id: 1 } }); // valid shape, but probe not yet passed
      await waitFor(5);
      expect(msgs.slice(1).map((m) => [m.ok, m.error?.code])).toEqual([
        [false, 'bad_request'], [false, 'bad_request'], [false, 'bad_request'], [false, 'isolation_unverified'],
      ]);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('kills a running child (started, probed, then stalled) when the timeout fires', async () => {
    let pidWhileStalled = -1;
    let aliveWhileStalled = false;
    const r = await runFixtureValidation({ timeoutMs: 1500, testStallAfterProbe: { onStalled: (pid) => { pidWhileStalled = pid; aliveWhileStalled = pidAlive(pid); } } });
    expect(pidWhileStalled).toBeGreaterThan(0);
    expect(aliveWhileStalled).toBe(true);
    expect(r.probe.length).toBeGreaterThan(0); // the child had started and answered the probe
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/timeout/);
    expect(r.child.pid).toBe(pidWhileStalled);
    expect(r.child.exited).toBe(true);
    expect(pidAlive(pidWhileStalled)).toBe(false);
  });

  it('kills the child and reports failure on timeout', async () => {
    const r = await runFixtureValidation({ timeoutMs: 5 });
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/timeout/);
    expect(r.child.exited).toBe(true);
    expect(pidAlive(r.child.pid as number)).toBe(false);
  });
});
