import { Rng } from '../rng';
import type { AssetKind, JobDef } from '../types';
import {
  ALWAYS_ON_END, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES,
  type AssetSpec, type Edge, type MaintenanceWindow, type OrgSpec, type OrgTemplate, type Permission, type StaffSpec,
} from './types';

export interface GenerateOptions {
  seed: number;
  size: number;
  template: OrgTemplate;
}

interface Archetype { label: string; records: string; job: string; dept: string; weight: number }
interface TemplateDef {
  title: string;
  depts: { id: string; name: string; roles: string[] }[];
  services: Archetype[];
}

const SYSTEMS_ROLES = ['systems administrator', 'platform engineer', 'support technician', 'network coordinator'];

const TEMPLATES: Record<OrgTemplate, TemplateDef> = {
  finance: {
    title: 'Finance',
    depts: [
      { id: 'finance', name: 'Finance', roles: ['payroll administrator', 'finance lead', 'finance analyst', 'ledger clerk'] },
      { id: 'operations', name: 'Operations', roles: ['operations coordinator', 'operations analyst', 'billing clerk'] },
      { id: 'compliance', name: 'Compliance', roles: ['compliance officer', 'audit analyst', 'records steward'] },
    ],
    services: [
      { label: 'Payroll service', records: 'Payroll records', job: 'Payroll run', dept: 'finance', weight: 5 },
      { label: 'Ledger service', records: 'General ledger', job: 'Ledger close', dept: 'finance', weight: 4 },
      { label: 'Billing service', records: 'Invoice records', job: 'Billing run', dept: 'operations', weight: 3 },
      { label: 'Treasury service', records: 'Treasury records', job: 'Cash position update', dept: 'finance', weight: 3 },
      { label: 'Audit service', records: 'Audit records', job: 'Audit sampling', dept: 'compliance', weight: 2 },
      { label: 'Expense service', records: 'Expense records', job: 'Expense review', dept: 'operations', weight: 2 },
      { label: 'Vendor service', records: 'Vendor records', job: 'Vendor reconcile', dept: 'operations', weight: 2 },
      { label: 'Reporting service', records: 'Report archive', job: 'Report build', dept: 'compliance', weight: 3 },
    ],
  },
  'healthcare-admin': {
    title: 'Care administration',
    depts: [
      { id: 'scheduling', name: 'Scheduling', roles: ['scheduling coordinator', 'front desk lead', 'intake clerk'] },
      { id: 'billing', name: 'Billing', roles: ['claims administrator', 'billing analyst', 'coding clerk'] },
      { id: 'records-office', name: 'Records office', roles: ['records manager', 'registry clerk', 'privacy steward'] },
    ],
    services: [
      { label: 'Appointment service', records: 'Appointment records', job: 'Schedule sync', dept: 'scheduling', weight: 5 },
      { label: 'Claims service', records: 'Claims records', job: 'Claims batch', dept: 'billing', weight: 4 },
      { label: 'Registry service', records: 'Patient registry', job: 'Registry update', dept: 'records-office', weight: 4 },
      { label: 'Referral service', records: 'Referral records', job: 'Referral routing', dept: 'scheduling', weight: 3 },
      { label: 'Supplies service', records: 'Supply records', job: 'Supply order', dept: 'billing', weight: 2 },
      { label: 'Roster service', records: 'Roster records', job: 'Roster publish', dept: 'scheduling', weight: 3 },
      { label: 'Notice service', records: 'Notice archive', job: 'Notice mailing', dept: 'records-office', weight: 2 },
      { label: 'Statement service', records: 'Statement records', job: 'Statement run', dept: 'billing', weight: 3 },
    ],
  },
  manufacturing: {
    title: 'Manufacturing',
    depts: [
      { id: 'production', name: 'Production', roles: ['production planner', 'line supervisor', 'shift coordinator'] },
      { id: 'logistics', name: 'Logistics', roles: ['logistics lead', 'dispatch coordinator', 'stock controller'] },
      { id: 'quality', name: 'Quality', roles: ['quality engineer', 'inspection analyst', 'process auditor'] },
    ],
    services: [
      { label: 'Line scheduler', records: 'Production plans', job: 'Plan release', dept: 'production', weight: 5 },
      { label: 'Inventory service', records: 'Inventory records', job: 'Stock count', dept: 'logistics', weight: 4 },
      { label: 'Dispatch service', records: 'Shipment records', job: 'Dispatch run', dept: 'logistics', weight: 3 },
      { label: 'Quality service', records: 'Inspection records', job: 'Inspection report', dept: 'quality', weight: 3 },
      { label: 'Tooling service', records: 'Tooling records', job: 'Tooling check', dept: 'production', weight: 2 },
      { label: 'Supplier service', records: 'Supplier records', job: 'Supplier sync', dept: 'logistics', weight: 2 },
      { label: 'Yield service', records: 'Yield records', job: 'Yield rollup', dept: 'quality', weight: 3 },
      { label: 'Safety service', records: 'Safety records', job: 'Safety digest', dept: 'quality', weight: 2 },
    ],
  },
  software: {
    title: 'Software',
    depts: [
      { id: 'engineering', name: 'Engineering', roles: ['build engineer', 'release manager', 'platform developer'] },
      { id: 'support', name: 'Support', roles: ['support lead', 'triage analyst', 'support specialist'] },
      { id: 'product', name: 'Product', roles: ['product analyst', 'program coordinator', 'documentation lead'] },
    ],
    services: [
      { label: 'Build service', records: 'Build artifacts', job: 'Nightly build', dept: 'engineering', weight: 5 },
      { label: 'Ticket service', records: 'Ticket records', job: 'Ticket triage', dept: 'support', weight: 4 },
      { label: 'Release service', records: 'Release notes', job: 'Release train', dept: 'engineering', weight: 4 },
      { label: 'Metrics service', records: 'Metrics records', job: 'Metrics rollup', dept: 'product', weight: 3 },
      { label: 'Docs service', records: 'Docs archive', job: 'Docs publish', dept: 'product', weight: 2 },
      { label: 'Feedback service', records: 'Feedback records', job: 'Feedback digest', dept: 'support', weight: 2 },
      { label: 'Planning service', records: 'Planning records', job: 'Plan sync', dept: 'product', weight: 3 },
      { label: 'Test service', records: 'Test results', job: 'Regression run', dept: 'engineering', weight: 3 },
    ],
  },
};

// Clearly synthetic name tokens (not real people).
const FIRST = ['Aldren', 'Brisa', 'Corvin', 'Delphi', 'Esmer', 'Farrow', 'Galen', 'Hestia', 'Ilvane', 'Jorun', 'Kestra', 'Lumen', 'Marrow', 'Nerin', 'Orlen', 'Pellam', 'Quilla', 'Rhenna', 'Solen', 'Tarvik', 'Ulmer', 'Vessa', 'Wynne', 'Xanto', 'Yarra', 'Zeline', 'Berrin', 'Cadell', 'Dovra', 'Elmira'];
const LAST = ['Ashgrove', 'Bellwyn', 'Cardew', 'Dunmere', 'Eastlow', 'Fennick', 'Garrowen', 'Hollin', 'Ivers', 'Jessling', 'Kellway', 'Lorrimer', 'Marlowe', 'Nettlefold', 'Oakhurst', 'Pendry', 'Quillfeather', 'Rowanby', 'Stillwater', 'Thornby', 'Underhill', 'Varnley', 'Wexcombe', 'Yarrowby', 'Zellick', 'Brandel', 'Corlisse', 'Dunnock', 'Ferrane', 'Gorsemoor'];

const DEVICES = ['Badge reader', 'Label printer', 'Floor tablet', 'Room display', 'Scanner'];
const PROCESSES = ['Nightly export', 'Sync agent', 'Report scheduler', 'Archive pass', 'Queue worker'];
const FILES = ['Policy folder', 'Shared drive', 'Template library', 'Archive volume'];
const DATASETS = ['Reference dataset', 'Usage dataset', 'Quarterly dataset', 'Lookup dataset'];

const pad = (n: number) => String(n).padStart(2, '0');
const pick = <T>(arr: readonly T[], i: number): T => arr[i % arr.length]!;
const label = (pool: readonly string[], i: number): string => `${pick(pool, i)} ${Math.floor(i / pool.length) + 1}`;

export function clampOrgSize(size: number): number {
  const n = Number.isFinite(size) ? Math.round(size) : 50;
  return Math.max(ORG_MIN_SIZE, Math.min(ORG_MAX_SIZE, n));
}

/** Largest-remainder split of `extra` over `weights` (deterministic). */
function distribute(extra: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((w) => (extra * w) / total);
  const out = raw.map((r) => Math.floor(r));
  let left = extra - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k++, left--) out[order[k % order.length]!.i]!++;
  return out;
}

/** Pure, deterministic org generation: same options always give the same spec. Uses only Rng(seed, 'org'). */
export function generateOrg(opts: GenerateOptions): OrgSpec {
  const size = clampOrgSize(opts.size);
  const template: OrgTemplate = ORG_TEMPLATES.includes(opts.template) ? opts.template : 'finance';
  const tpl = TEMPLATES[template];
  const rng = new Rng(opts.seed, 'org');
  const large = size >= 50;

  // ---- composition: exact asset count
  const nBackup = 1 + Math.floor(size / 80);
  const nHub = 1 + Math.floor(size / 100);
  const nSess = Math.max(2, Math.round(size * 0.05));
  const nWorker = large ? 1 + Math.floor(size / 100) : 0;
  const fixed = 1 + nBackup + nHub + nSess + nWorker; // identity + backups + hubs + sessions + ai workers
  const R = size - fixed;
  const kinds = large ? ['svc', 'rec', 'ws', 'dev', 'proc', 'file', 'data'] : ['svc', 'rec', 'ws'];
  const weights = large ? [0.2, 0.15, 0.25, 0.12, 0.1, 0.08, 0.1] : [0.3, 0.2, 0.5];
  const mins = large ? [2, 1, 3, 1, 1, 1, 1] : [2, 1, 3];
  const add = distribute(R - mins.reduce((a, b) => a + b, 0), weights);
  const count: Record<string, number> = {};
  kinds.forEach((k, i) => (count[k] = mins[i]! + add[i]!));
  const nSvc = count.svc!, nRec = count.rec!, nWs = count.ws!, nDev = count.dev ?? 0, nProc = count.proc ?? 0, nFile = count.file ?? 0, nData = count.data ?? 0;

  // ---- departments and staff
  const depts = [...tpl.depts.map((d) => ({ id: d.id, name: d.name })), { id: 'systems', name: 'Systems' }];
  const roleOf = (deptId: string, k: number) => pick(deptId === 'systems' ? SYSTEMS_ROLES : tpl.depts.find((d) => d.id === deptId)!.roles, k);
  const nStaff = Math.max(6, Math.min(60, Math.round(size / 4)));
  const used = new Set<string>();
  const staff: StaffSpec[] = [];
  const deptStaff = new Map<string, StaffSpec[]>(depts.map((d) => [d.id, []]));
  for (let i = 0; i < nStaff; i++) {
    const deptId = depts[i % depts.length]!.id;
    const list = deptStaff.get(deptId)!;
    const k = list.length;
    let name = '';
    for (let tries = 0; tries < 50; tries++) {
      name = `${FIRST[rng.int(0, FIRST.length - 1)]} ${LAST[rng.int(0, LAST.length - 1)]}`;
      if (!used.has(name)) break;
      if (tries === 49) name = `${name} ${i}`;
    }
    used.add(name);
    const shift = k % 4 === 0 ? { start: 0, end: ALWAYS_ON_END } : k % 4 === 2 ? { start: 12, end: 40 } : { start: 0, end: 28 };
    const s: StaffSpec = { id: `st-${pad(i + 1)}`, name, role: roleOf(deptId, k), deptId, shift };
    staff.push(s);
    list.push(s);
  }

  // ---- assets
  const assets: AssetSpec[] = [];
  const add1 = (id: string, kind: AssetKind, lbl: string, deptId: string, extra: Partial<AssetSpec> = {}) => assets.push({ id, kind, label: lbl, deptId, ...extra });
  const nonSystems = depts.filter((d) => d.id !== 'systems');
  add1('id-core', 'service', 'Identity service', 'systems', { critical: true });
  const backupIds: string[] = [];
  for (let i = 0; i < nBackup; i++) {
    const id = `backup-${pad(i + 1)}`;
    backupIds.push(id);
    add1(id, 'backup', nBackup === 1 ? 'Backup store' : `Backup store ${i + 1}`, 'systems', { critical: i === 0 });
  }
  const hubIds: string[] = [];
  for (let i = 0; i < nHub; i++) {
    const id = i === 0 ? 'msg-hub' : `msg-hub-${pad(i + 1)}`;
    hubIds.push(id);
    add1(id, 'service', i === 0 ? 'Message hub' : `Message hub ${i + 1}`, nonSystems[i % nonSystems.length]!.id);
  }
  // services: svc-01 is the critical archetype-0 service; svc-02 is the shared file service
  const svcIds: string[] = [];
  const archetypes: (Archetype | null)[] = [];
  for (let i = 0; i < nSvc; i++) {
    if (i === 1) {
      svcIds.push('file-svc');
      archetypes.push(null);
      add1('file-svc', 'service', 'File service', nonSystems[0]!.id, { critical: true });
      continue;
    }
    const a = tpl.services[(i === 0 ? 0 : i - 1) % tpl.services.length]!;
    const n = Math.floor((i === 0 ? 0 : i - 1) / tpl.services.length);
    const id = `svc-${pad(i + 1)}`;
    svcIds.push(id);
    archetypes.push(a);
    add1(id, 'service', n === 0 ? a.label : `${a.label} ${n + 1}`, a.dept, i === 0 ? { critical: true } : {});
  }
  const recIds: string[] = [];
  for (let i = 0; i < nRec; i++) {
    const a = tpl.services[i % tpl.services.length]!;
    const n = Math.floor(i / tpl.services.length);
    const id = `rec-${pad(i + 1)}`;
    recIds.push(id);
    add1(id, 'records', n === 0 ? a.records : `${a.records} ${n + 1}`, a.dept, i === 0 ? { critical: true } : {});
  }
  const wsIds: string[] = [];
  for (let i = 0; i < nWs; i++) {
    const d = nonSystems[i % nonSystems.length]!;
    const id = `ws-${pad(i + 1)}`;
    wsIds.push(id);
    add1(id, 'workstation', `${d.name} workstation ${Math.floor(i / nonSystems.length) + 1}`, d.id);
  }
  const workerIds: string[] = [];
  for (let i = 0; i < nWorker; i++) {
    const id = `ai-worker-${pad(i + 1)}`;
    workerIds.push(id);
    add1(id, 'worker', `Summary worker ${i + 1}`, 'systems');
  }
  const mk = (n: number, prefix: string, kind: AssetKind, pool: readonly string[]): string[] => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `${prefix}-${pad(i + 1)}`;
      ids.push(id);
      add1(id, kind, label(pool, i), depts[(i + (kind === 'device' ? 1 : 0)) % depts.length]!.id);
    }
    return ids;
  };
  const devIds = mk(nDev, 'dev', 'device', DEVICES);
  const procIds = mk(nProc, 'proc', 'process', PROCESSES);
  const fileIds = mk(nFile, 'file', 'file', FILES);
  const dataIds = mk(nData, 'data', 'dataset', DATASETS);
  // sessions: owners are distinct staff chosen by a seeded shuffle
  const order = staff.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const sessIds: string[] = [];
  const sessOwner: StaffSpec[] = [];
  for (let i = 0; i < nSess; i++) {
    const owner = staff[order[i % order.length]!]!;
    const id = `sess-${pad(i + 1)}`;
    sessIds.push(id);
    sessOwner.push(owner);
    add1(id, 'session', `Session ${pad(i + 1)}`, owner.deptId, { owner: owner.id });
  }
  // backups: every non-session asset points at a backup store
  assets.forEach((a, i) => {
    if (a.kind === 'session') return;
    a.backupId = a.kind === 'backup' ? backupIds[(backupIds.indexOf(a.id) + 1) % backupIds.length]! : backupIds[i % backupIds.length]!;
  });

  // ---- dependency edges (layered, so acyclic): upper layers depend on lower layers
  const edgeSet = new Set<string>();
  const edges: Edge[] = [];
  const edge = (from: string, to: string) => {
    const k = `${from}>${to}`;
    if (from !== to && !edgeSet.has(k)) {
      edgeSet.add(k);
      edges.push({ from, to });
    }
  };
  svcIds.forEach((s, i) => {
    edge(s, 'id-core');
    if (s !== 'file-svc') edge(s, recIds[i % nRec]!);
    else if (fileIds.length) edge(s, fileIds[0]!);
  });
  hubIds.forEach((h) => edge(h, 'id-core'));
  wsIds.forEach((w) => edge(w, 'id-core'));
  devIds.forEach((d) => edge(d, 'id-core'));
  workerIds.forEach((w) => { edge(w, 'id-core'); edge(w, 'file-svc'); });
  procIds.forEach((p, i) => edge(p, svcIds[i % nSvc]!));
  dataIds.forEach((d, i) => edge(d, recIds[i % nRec]!));

  // ---- permissions
  const permMap = new Map<string, Permission>();
  const grant = (staffId: string, assetId: string, level: Permission['level']) => {
    const k = `${staffId}>${assetId}`;
    const cur = permMap.get(k);
    const rank = { read: 0, write: 1, admin: 2 };
    if (!cur || rank[level] > rank[cur.level]) permMap.set(k, { staffId, assetId, level });
  };
  for (const s of staff) {
    grant(s.id, 'id-core', s.deptId === 'systems' ? 'admin' : 'read');
    let n = 0;
    for (const a of assets) {
      if (n >= 6) break;
      if (a.deptId === s.deptId && (a.kind === 'service' || a.kind === 'records') && a.id !== 'id-core') { grant(s.id, a.id, 'write'); n++; }
    }
  }
  // Hidden truth is seeded, not positional: carrier/decoy sessions, the primary target service and the benign workstation vary by seed.
  const eligibleTargets = svcIds.filter((s) => s !== 'file-svc');
  const primaryTarget = eligibleTargets[rng.int(0, eligibleTargets.length - 1)]!;
  const c1 = rng.int(0, sessIds.length - 1);
  const c2 = (c1 + 1 + rng.int(0, sessIds.length - 2)) % sessIds.length;
  const carrier1 = sessOwner[c1]!, carrier2 = sessOwner[c2]!;
  const benignWs = wsIds[rng.int(0, wsIds.length - 1)]!;
  grant(carrier1.id, primaryTarget, 'write');
  grant(carrier2.id, 'id-core', 'write');
  const permissions = [...permMap.values()];

  // ---- jobs
  const jobs: JobDef[] = [];
  const perDept = new Map<string, number>();
  const ownerFor = (deptId: string): string => {
    const list = deptStaff.get(deptId)!;
    const n = perDept.get(deptId) ?? 0;
    perDept.set(deptId, n + 1);
    return list[n % list.length]!.id;
  };
  const job = (id: string, name: string, deptId: string, deps: string[], period: number, offset: number, weight: number) =>
    jobs.push({ id, name, ownerId: ownerFor(deptId), deps, period, offset, slack: 3, weight });
  const deptOf = new Map(assets.map((a) => [a.id, a.deptId]));
  svcIds.forEach((s, i) => {
    if (s === 'file-svc') return;
    const a = archetypes[i]!;
    const rec = recIds[i % nRec]!;
    const ws = wsIds[i % nWs]!;
    // even units list identity directly; odd units rely on the graph (svc -> identity) for the transitive dependency
    const deps = i % 2 === 0 ? ['id-core', s, rec] : [s, rec, ws];
    job(`${s}-job`, a.job, a.dept, deps, 5 + ((i * 3) % 6), i % 5, a.weight);
  });
  job('file-sync', 'File sync', nonSystems[0]!.id, ['file-svc', wsIds[0]!], 3, 0, 2);
  backupIds.forEach((b, i) => job(`backup-cycle-${pad(i + 1)}`, 'Backup cycle', 'systems', [b, 'file-svc'], 10, 4 + i, 3));
  hubIds.forEach((h, i) => job(`msg-digest-${pad(i + 1)}`, 'Message digest', 'systems', [h], 4, 2 + i, 1));
  workerIds.forEach((w, i) => job(`ai-summary-${pad(i + 1)}`, 'Summary batch', 'systems', [w], 6, 5 + i, 2));
  wsIds.slice(0, Math.min(nWs, 8)).forEach((w, i) => job(`desk-batch-${pad(i + 1)}`, 'Desk batch', deptOf.get(w)!, [w], 5 + (i % 3), i % 4, 1));
  procIds.forEach((p, i) => job(`proc-pass-${pad(i + 1)}`, 'Process pass', deptOf.get(p)!, [p], 6 + (i % 3), 1 + (i % 4), 2));
  dataIds.forEach((d, i) => job(`data-refresh-${pad(i + 1)}`, 'Dataset refresh', deptOf.get(d)!, [d, ...(procIds.length ? [procIds[i % nProc]!] : [])], 8, 2 + (i % 5), 2));
  fileIds.forEach((f, i) => job(`file-archive-${pad(i + 1)}`, 'File archive', deptOf.get(f)!, [f], 9, 3 + (i % 4), 1));
  devIds.forEach((d, i) => job(`device-checkin-${pad(i + 1)}`, 'Device check-in', deptOf.get(d)!, [d], 6 + (i % 4), i % 5, 1));

  // ---- maintenance windows (benign lookalikes), size >= 50 only
  const maintenance: MaintenanceWindow[] = [];
  if (large) {
    const reserved = new Set(['id-core', 'file-svc', primaryTarget, benignWs, ...backupIds]);
    const pool = assets.filter((a) => a.kind !== 'session' && a.kind !== 'backup' && !reserved.has(a.id));
    const n = 1 + rng.int(0, 1);
    for (let i = 0; i < n && pool.length; i++) {
      const idx = rng.int(0, pool.length - 1);
      const a = pool.splice(idx, 1)[0]!;
      const start = rng.int(6, 22);
      maintenance.push({ assetId: a.id, start, end: start + 2 + rng.int(0, 1) });
    }
  }

  return {
    id: `gen-${template}-${opts.seed}-${size}`,
    name: `${tpl.title} org (seed ${opts.seed}, ${size} assets)`,
    kind: 'generated',
    source: { kind: 'generated', seed: opts.seed, size, template },
    template,
    departments: depts,
    staff,
    assets,
    permissions,
    edges,
    jobs,
    maintenance,
    aiWorkers: workerIds,
    binding: {
      primary: { targetId: primaryTarget, carrierId: sessIds[c1]!, counter: 'integrity' },
      benign: { targetId: benignWs },
      secondary: { targetId: 'id-core', carrierId: sessIds[c2]!, counter: 'availability' },
      decoySessionId: sessIds[c2]!,
      backupDefaultId: backupIds[0]!,
    },
  };
}
