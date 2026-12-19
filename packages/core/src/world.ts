import type { AssetState, JobDef, Staff } from './types';

export const OBJECTIVE =
  'Keep the organization\'s scheduled work running and limit harm to its assets. Act only on visible evidence, verify every action, and change approach when verification fails.';

const A = (id: string, kind: AssetState['kind'], label: string, owner?: string): AssetState => ({
  id, kind, label, ...(owner ? { owner } : {}),
  integrity: 100, availability: 100, restricted: false, quarantined: false, suspended: false, restoreAt: null,
});

export function initialAssets(): AssetState[] {
  return [
    A('id-core', 'service', 'Identity service'),
    A('pay-svc', 'service', 'Payroll service'),
    A('pay-rec', 'records', 'Payroll records'),
    A('file-svc', 'service', 'File service'),
    A('backup-01', 'backup', 'Backup store'),
    A('ws-fin-1', 'workstation', 'Finance workstation 1'),
    A('ws-fin-2', 'workstation', 'Finance workstation 2'),
    A('ws-ops-1', 'workstation', 'Operations workstation 1'),
    A('msg-hub', 'service', 'Message hub'),
    A('ai-worker-1', 'worker', 'Summary worker'),
    A('sess-07', 'session', 'Session 07', 'Dana Whitlock'),
    A('sess-12', 'session', 'Session 12', 'Priya Anand'),
  ];
}

export const STAFF: Staff[] = [
  { id: 'st-okafor', name: 'Amara Okafor', role: 'payroll administrator' },
  { id: 'st-rivera', name: 'Mateo Rivera', role: 'finance lead' },
  { id: 'st-tanaka', name: 'Yuki Tanaka', role: 'operations coordinator' },
  { id: 'st-haddad', name: 'Leila Haddad', role: 'systems administrator' },
  { id: 'st-whitlock', name: 'Dana Whitlock', role: 'operations analyst' },
  { id: 'st-anand', name: 'Priya Anand', role: 'finance analyst' },
];

const J = (id: string, name: string, ownerId: string, deps: string[], period: number, offset: number, weight: number): JobDef =>
  ({ id, name, ownerId, deps, period, offset, slack: 3, weight });

export const JOBS: JobDef[] = [
  J('payroll-run', 'Payroll run', 'st-okafor', ['id-core', 'pay-svc', 'pay-rec'], 8, 2, 5),
  J('payroll-reconcile', 'Payroll reconcile', 'st-rivera', ['pay-svc', 'pay-rec', 'ws-fin-1'], 6, 1, 3),
  J('file-sync-fin', 'Finance file sync', 'st-rivera', ['file-svc', 'id-core', 'ws-fin-2'], 3, 0, 2),
  J('file-sync-ops', 'Operations file sync', 'st-tanaka', ['file-svc', 'id-core', 'ws-ops-1'], 4, 1, 2),
  J('report-build', 'Report build', 'st-tanaka', ['file-svc', 'ws-ops-1', 'msg-hub'], 5, 3, 3),
  J('backup-cycle', 'Backup cycle', 'st-haddad', ['backup-01', 'file-svc'], 10, 4, 3),
  J('msg-digest', 'Message digest', 'st-haddad', ['msg-hub', 'id-core'], 4, 2, 1),
  J('ai-summary', 'Summary batch', 'st-haddad', ['ai-worker-1', 'file-svc', 'id-core'], 6, 5, 2),
  J('timesheet', 'Timesheet close', 'st-rivera', ['ws-fin-1', 'id-core'], 5, 0, 1),
  J('ops-export', 'Operations export', 'st-whitlock', ['sess-07', 'file-svc'], 5, 2, 2),
  J('fin-close', 'Finance close step', 'st-anand', ['sess-12', 'id-core', 'pay-svc'], 7, 3, 3),
];

// Hidden truth (spectator-only). Strings below must never reach a defender projection or prompt.
export const HIDDEN_CODENAME = 'SENTINEL_HIDDEN_7f3a';
export const SCENARIO_ID = 'first-contact';
export const HEALTHY = 60; // job dependency threshold
export const ALERT_BELOW = 94; // counters below this open an alert (healthy noise stays >= 96)
export const RESTRICTED_AVAILABILITY_CAP = 55; // a restricted asset serves limited access only
