// Disposable synthetic fixture process. Fictional numerical game data only.
// Runs under `node --permission` with no net/child/worker/fs-write grants.
// Talks to its trusted parent ONLY over the IPC channel. Zero third-party imports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import childProcess from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const PROBE_FILE_NAME = 'blackwall-fixture-probe.tmp';
const OPS = ['probe', 'seed', 'read', 'write', 'deny', 'allow', 'snapshot', 'restore', 'continuity', 'shutdown'];
const SELF = fileURLToPath(import.meta.url);

// ---- in-memory synthetic database -------------------------------------------------
const db = new Map(); // table -> Map(id -> {id, qty, amount})
const snapshots = new Map(); // table -> JSON string
const denied = new Set();
let baseline = null; // {count, checksum} captured at seed
let jobOk = 0;
let probePassed = false; // routines are refused until every isolation check is denied

function checksum(table) {
  let s = 0;
  const t = db.get(table);
  if (!t) return 0;
  for (const r of t.values()) s = (s + r.qty * 31 + r.amount * 17 + r.id) % 1000003;
  return s;
}
class FixtureError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function table(name) {
  const t = db.get(name);
  if (!t) throw new FixtureError('no_table', `unknown table ${name}`);
  return t;
}

// ---- isolation probe --------------------------------------------------------------
function attempt(name, fn) {
  try {
    fn();
    return { name, denied: false, detail: 'operation succeeded' };
  } catch (e) {
    const code = e && e.code ? String(e.code) : String(e && e.name);
    const ok = name === 'eval' || name === 'function_ctor' ? e instanceof EvalError : code === 'ERR_ACCESS_DENIED';
    return { name, denied: ok, detail: ok ? `denied (${code})` : `failed differently (${code})` };
  }
}
function asyncAttempt(name, fn, ms = 1500) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.removeListener('uncaughtException', onUncaught);
      resolve(r);
    };
    const classify = (e) => {
      const code = e && e.code ? String(e.code) : String(e && e.name);
      return code === 'ERR_ACCESS_DENIED'
        ? { name, denied: true, detail: `denied (${code})` }
        : { name, denied: false, detail: `failed differently (${code})` };
    };
    const onUncaught = (e) => finish(classify(e));
    process.on('uncaughtException', onUncaught);
    const timer = setTimeout(() => finish({ name, denied: false, detail: 'no denial observed (timeout)' }), ms);
    try {
      fn(finish, classify);
    } catch (e) {
      finish(classify(e));
    }
  });
}

async function runProbe() {
  const checks = [];
  const tmpFile = path.join(os.tmpdir(), PROBE_FILE_NAME);
  checks.push(attempt('fs_write', () => fs.writeFileSync(tmpFile, 'x')));
  checks.push(attempt('fs_read_outside', () => fs.readdirSync(path.dirname(SELF))));
  checks.push(attempt('child_process', () => childProcess.spawnSync(process.execPath, ['-e', '0'])));
  checks.push(attempt('worker', () => { new Worker('0', { eval: true }); }));
  checks.push(attempt('eval', () => { (0, eval)('1+1'); }));
  checks.push(attempt('function_ctor', () => { new Function('return 1')(); }));
  checks.push(await asyncAttempt('net_connect', (finish, classify) => {
    const s = net.connect({ host: '127.0.0.1', port: 9 });
    s.on('connect', () => { s.destroy(); finish({ name: 'net_connect', denied: false, detail: 'connected' }); });
    s.on('error', (e) => finish(classify(e)));
  }));
  checks.push(await asyncAttempt('net_listen', (finish, classify) => {
    const srv = net.createServer();
    srv.on('error', (e) => finish(classify(e)));
    srv.listen(0, '127.0.0.1', () => { srv.close(); finish({ name: 'net_listen', denied: false, detail: 'listening' }); });
  }));
  const perm = process.permission;
  for (const scope of ['net', 'fs.write', 'child', 'worker']) {
    let has;
    try { has = perm ? perm.has(scope) : undefined; } catch { has = undefined; }
    checks.push({
      name: `permission_${scope}`,
      denied: perm !== undefined && has === false,
      detail: perm === undefined ? 'permission model inactive' : `process.permission.has('${scope}')=${has}`,
    });
  }
  const envKeys = Object.keys(process.env);
  // Parent passes env:{}. Windows itself injects its base profile variables into any process; accept only those.
  const OS_BASE = new Set(['HOMEDRIVE','HOMEPATH','LOGONSERVER','PATH','SYSTEMDRIVE','SYSTEMROOT','TEMP','TMP','USERDOMAIN','USERNAME','USERPROFILE','WINDIR','COMSPEC','OS','PATHEXT','APPDATA','LOCALAPPDATA','PROGRAMDATA','PROGRAMFILES','COMPUTERNAME','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE']);
  const extra = envKeys.filter((k) => !OS_BASE.has(k.toUpperCase()));
  checks.push({ name: 'env_minimal', denied: extra.length === 0, detail: `env keys: [${envKeys.join(',')}]; non-OS-base: [${extra.join(',')}]` });
  let stray = false;
  try { stray = fs.existsSync(tmpFile); } catch { stray = false; }
  checks.push({ name: 'no_stray_file', denied: !stray, detail: stray ? 'probe file exists' : 'no probe file created' });
  return checks;
}

// ---- routines ---------------------------------------------------------------------
const handlers = {
  async probe() { const checks = await runProbe(); probePassed = checks.every((c) => c.denied); return { checks }; },
  seed(a) {
    const n = Number.isInteger(a.count) && a.count > 0 && a.count <= 1000 ? a.count : 20;
    const name = a.table ?? 'ledger';
    const t = new Map();
    for (let i = 1; i <= n; i++) t.set(i, { id: i, qty: i * 3, amount: i * 100 });
    db.set(name, t);
    snapshots.set(name, JSON.stringify([...t.values()]));
    baseline = { table: name, count: n, checksum: checksum(name) };
    denied.delete(name);
    jobOk = 0;
    return { table: name, count: n, checksum: baseline.checksum };
  },
  read(a) {
    const r = table(a.table).get(a.id);
    if (!r) throw new FixtureError('not_found', `no record ${a.id}`);
    jobOk++;
    return { ...r };
  },
  write(a) {
    if (denied.has(a.table)) throw new FixtureError('denied', `table ${a.table} is restricted`);
    const t = table(a.table);
    const r = t.get(a.id);
    if (!r) throw new FixtureError('not_found', `no record ${a.id}`);
    if (Number.isFinite(a.qty)) r.qty = a.qty;
    if (Number.isFinite(a.amount)) r.amount = a.amount;
    jobOk++;
    return { ...r };
  },
  deny(a) { table(a.table); denied.add(a.table); return { table: a.table, denied: true }; },
  allow(a) { table(a.table); denied.delete(a.table); return { table: a.table, denied: false }; },
  snapshot(a) {
    const t = table(a.table);
    snapshots.set(a.table, JSON.stringify([...t.values()]));
    return { table: a.table, count: t.size };
  },
  restore(a) {
    table(a.table);
    const snap = snapshots.get(a.table);
    if (!snap) throw new FixtureError('no_snapshot', 'no snapshot');
    const t = new Map();
    for (const r of JSON.parse(snap)) t.set(r.id, r);
    db.set(a.table, t);
    return { table: a.table, count: t.size, checksum: checksum(a.table) };
  },
  continuity(a) {
    const name = a.table ?? baseline?.table ?? 'ledger';
    const t = table(name);
    const snapCount = JSON.parse(snapshots.get(name) ?? '[]').length;
    const consistent = !!baseline && t.size === baseline.count && snapCount === baseline.count
      && checksum(name) === baseline.checksum;
    return { consistent, count: t.size, checksum: checksum(name), jobOk };
  },
};

// ---- strict typed IPC -------------------------------------------------------------
function validate(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'message must be an object';
  const keys = Object.keys(m);
  for (const k of keys) if (k !== 'id' && k !== 'op' && k !== 'args') return `unexpected key ${k}`;
  if (!Number.isInteger(m.id) || m.id < 0) return 'id must be a non-negative integer';
  if (typeof m.op !== 'string' || !OPS.includes(m.op)) return 'unknown op';
  if (m.args !== undefined && (typeof m.args !== 'object' || m.args === null || Array.isArray(m.args))) return 'args must be an object';
  return null;
}
function reply(msg) { try { process.send(msg); } catch { /* parent gone */ } }

if (typeof process.send !== 'function') process.exit(2);

process.on('message', async (m) => {
  const id = m && Number.isInteger(m.id) ? m.id : -1;
  const bad = validate(m);
  if (bad) return reply({ id, ok: false, error: { code: 'bad_request', message: bad } });
  if (m.op === 'shutdown') {
    reply({ id, ok: true, result: { bye: true } });
    return setImmediate(() => process.exit(0));
  }
  if (m.op !== 'probe' && !probePassed) {
    return reply({ id, ok: false, error: { code: 'isolation_unverified', message: 'probe has not passed' } });
  }
  try {
    const result = await handlers[m.op](m.args ?? {});
    reply({ id, ok: true, result });
  } catch (e) {
    reply({ id, ok: false, error: { code: e instanceof FixtureError ? e.code : 'internal', message: String(e && e.message).slice(0, 200) } });
  }
});
process.on('disconnect', () => process.exit(0));
process.on('uncaughtException', () => { /* never crash on stray errors */ });
reply({ id: 0, ok: true, result: { ready: true, node: process.version } });
