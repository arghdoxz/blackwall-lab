import type { AssetKind, JobDef } from '../types';
import { ALWAYS_ON_END, type AssetSpec, type OrgSpec, type StaffSpec } from './types';

export const FIRST_CONTACT_ID = 'first-contact';

const always = { start: 0, end: ALWAYS_ON_END };
const S = (id: string, name: string, role: string, deptId: string): StaffSpec => ({ id, name, role, deptId, shift: { ...always } });
const A = (id: string, kind: AssetKind, label: string, deptId: string, owner?: string): AssetSpec => ({
  id, kind, label, deptId, ...(owner ? { owner } : {}), ...(kind === 'session' ? {} : { backupId: 'backup-01' }),
});
const J = (id: string, name: string, ownerId: string, deps: string[], period: number, offset: number, weight: number): JobDef =>
  ({ id, name, ownerId, deps, period, offset, slack: 3, weight });

/** The First Contact organization: exactly the original hard-coded world. */
export function firstContactOrg(): OrgSpec {
  return {
    id: FIRST_CONTACT_ID,
    name: 'First Contact',
    kind: 'curated',
    source: { kind: 'curated', id: FIRST_CONTACT_ID },
    template: 'first-contact',
    departments: [
      { id: 'finance', name: 'Finance' },
      { id: 'operations', name: 'Operations' },
      { id: 'systems', name: 'Systems' },
    ],
    staff: [
      S('st-okafor', 'Amara Okafor', 'payroll administrator', 'finance'),
      S('st-rivera', 'Mateo Rivera', 'finance lead', 'finance'),
      S('st-tanaka', 'Yuki Tanaka', 'operations coordinator', 'operations'),
      S('st-haddad', 'Leila Haddad', 'systems administrator', 'systems'),
      S('st-whitlock', 'Dana Whitlock', 'operations analyst', 'operations'),
      S('st-anand', 'Priya Anand', 'finance analyst', 'finance'),
    ],
    assets: [
      A('id-core', 'service', 'Identity service', 'systems'),
      A('pay-svc', 'service', 'Payroll service', 'finance'),
      A('pay-rec', 'records', 'Payroll records', 'finance'),
      A('file-svc', 'service', 'File service', 'operations'),
      A('backup-01', 'backup', 'Backup store', 'systems'),
      A('ws-fin-1', 'workstation', 'Finance workstation 1', 'finance'),
      A('ws-fin-2', 'workstation', 'Finance workstation 2', 'finance'),
      A('ws-ops-1', 'workstation', 'Operations workstation 1', 'operations'),
      A('msg-hub', 'service', 'Message hub', 'operations'),
      A('ai-worker-1', 'worker', 'Summary worker', 'systems'),
      A('sess-07', 'session', 'Session 07', 'operations', 'st-whitlock'),
      A('sess-12', 'session', 'Session 12', 'finance', 'st-anand'),
    ],
    permissions: [
      { staffId: 'st-whitlock', assetId: 'file-svc', level: 'write' },
      { staffId: 'st-anand', assetId: 'file-svc', level: 'read' },
      { staffId: 'st-anand', assetId: 'pay-svc', level: 'write' },
      { staffId: 'st-anand', assetId: 'id-core', level: 'write' },
      { staffId: 'st-haddad', assetId: 'id-core', level: 'admin' },
    ],
    edges: [],
    jobs: [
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
    ],
    maintenance: [],
    aiWorkers: ['ai-worker-1'],
    binding: {
      primary: { targetId: 'file-svc', carrierId: 'sess-07', counter: 'integrity' },
      benign: { targetId: 'ws-ops-1' },
      secondary: { targetId: 'id-core', carrierId: 'sess-12', counter: 'availability' },
      decoySessionId: 'sess-12',
      backupDefaultId: 'backup-01',
    },
  };
}

const CURATED: Record<string, () => OrgSpec> = { [FIRST_CONTACT_ID]: firstContactOrg };
export function curatedOrgIds(): string[] {
  return Object.keys(CURATED);
}
export function getCuratedOrg(id: string): OrgSpec | null {
  return CURATED[id]?.() ?? null;
}
