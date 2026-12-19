import type { AssetKind, Counter, JobDef, Staff } from '../types';
import { hashState } from '../canonical';

/** "Always on" shift end: a large, JSON-safe number of ticks. */
export const ALWAYS_ON_END = 1e9;
/** Shifts repeat every SHIFT_DAY ticks (a 40-tick "day"); always-on staff are unaffected. */
export const SHIFT_DAY = 40;
/** Whether a shift covers a tick: (tick % SHIFT_DAY) in [start, end). */
export function onShiftAt(shift: { start: number; end: number }, tick: number): boolean {
  const t = tick % SHIFT_DAY;
  return t >= shift.start && t < shift.end;
}
export const ORG_MAX_SIZE = 1000; // provisional; tuned after a performance bench
export const ORG_MIN_SIZE = 12;
export const ORG_PRESETS = [12, 50, 200] as const;
export const ORG_TEMPLATES = ['finance', 'healthcare-admin', 'manufacturing', 'software'] as const;
export type OrgTemplate = (typeof ORG_TEMPLATES)[number];

export type OrgSource =
  | { kind: 'curated'; id: string }
  | { kind: 'generated'; seed: number; size: number; template: OrgTemplate };

export interface Department {
  id: string;
  name: string;
}
export interface StaffSpec extends Staff {
  deptId: string;
  /** On shift while start <= tick < end. */
  shift: { start: number; end: number };
}
export interface AssetSpec {
  id: string;
  kind: AssetKind;
  label: string;
  deptId: string;
  /** Staff id (sessions only in practice); the engine exposes the staff display name. */
  owner?: string;
  backupId?: string;
  critical?: boolean;
}
export interface Permission {
  staffId: string;
  assetId: string;
  level: 'read' | 'write' | 'admin';
}
/** `from` depends on `to` (the graph must be acyclic). */
export interface Edge {
  from: string;
  to: string;
}
export interface MaintenanceWindow {
  assetId: string;
  start: number;
  end: number;
}
/** HIDDEN / observer-only: never part of a defender projection or prompt. */
export interface IncidentBinding {
  primary: { targetId: string; carrierId: string; counter: Counter };
  benign: { targetId: string };
  secondary: { targetId: string; carrierId: string; counter: Counter };
  decoySessionId: string;
  backupDefaultId: string;
}

export interface OrgSpec {
  id: string;
  name: string;
  kind: 'curated' | 'generated';
  source: OrgSource;
  template: string;
  departments: Department[];
  staff: StaffSpec[];
  assets: AssetSpec[];
  permissions: Permission[];
  edges: Edge[];
  jobs: JobDef[];
  maintenance: MaintenanceWindow[];
  aiWorkers: string[];
  binding: IncidentBinding;
}

export function orgHash(spec: OrgSpec): string {
  return hashState(spec);
}
