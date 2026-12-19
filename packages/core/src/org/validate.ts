import { z } from 'zod';
import type { OrgSpec } from './types';
import { ORG_TEMPLATES } from './types';

const id = z.string().min(1).max(60);
const tick = z.number().int().min(0).max(1e9);
const KINDS = ['service', 'records', 'backup', 'workstation', 'worker', 'session', 'device', 'process', 'file', 'dataset'] as const;

export const orgSpecSchema = z
  .object({
    id,
    name: z.string().min(1).max(80),
    kind: z.enum(['curated', 'generated']),
    source: z.union([
      z.object({ kind: z.literal('curated'), id }).strict(),
      z.object({ kind: z.literal('generated'), seed: z.number().int(), size: z.number().int().min(1), template: z.enum(ORG_TEMPLATES) }).strict(),
    ]),
    template: z.string().min(1).max(40),
    departments: z.array(z.object({ id, name: z.string().min(1).max(60) }).strict()).min(1),
    staff: z
      .array(
        z.object({ id, name: z.string().min(1).max(60), role: z.string().min(1).max(60), deptId: id, shift: z.object({ start: tick, end: tick }).strict() }).strict(),
      )
      .min(1),
    assets: z
      .array(
        z
          .object({
            id, kind: z.enum(KINDS), label: z.string().min(1).max(80), deptId: id,
            owner: id.optional(), backupId: id.optional(), critical: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1),
    permissions: z.array(z.object({ staffId: id, assetId: id, level: z.enum(['read', 'write', 'admin']) }).strict()),
    edges: z.array(z.object({ from: id, to: id }).strict()),
    jobs: z.array(
      z
        .object({
          id, name: z.string().min(1).max(80), ownerId: id, deps: z.array(id).min(1),
          period: z.number().int().min(1), offset: z.number().int().min(0), slack: z.number().int().min(0), weight: z.number().int().min(0),
        })
        .strict(),
    ),
    maintenance: z.array(z.object({ assetId: id, start: tick, end: tick }).strict()),
    aiWorkers: z.array(id),
    binding: z
      .object({
        primary: z.object({ targetId: id, carrierId: id, counter: z.enum(['integrity', 'availability']) }).strict(),
        benign: z.object({ targetId: id }).strict(),
        secondary: z.object({ targetId: id, carrierId: id, counter: z.enum(['integrity', 'availability']) }).strict(),
        decoySessionId: id,
        backupDefaultId: id,
      })
      .strict(),
  })
  .strict();

export type OrgValidation = { ok: true; spec: OrgSpec } | { ok: false; reason: string };

function dupes(ids: string[]): string | null {
  const seen = new Set<string>();
  for (const i of ids) {
    if (seen.has(i)) return i;
    seen.add(i);
  }
  return null;
}

/** Topological order (dependencies first) or null when the edges contain a cycle. */
export function topoOrder(assetIds: string[], edges: { from: string; to: string }[]): string[] | null {
  const up = new Map<string, string[]>(assetIds.map((a) => [a, []]));
  const downCount = new Map<string, number>(assetIds.map((a) => [a, 0]));
  const down = new Map<string, string[]>(assetIds.map((a) => [a, []]));
  for (const e of edges) {
    up.get(e.from)?.push(e.to);
    down.get(e.to)?.push(e.from);
    downCount.set(e.from, (downCount.get(e.from) ?? 0) + 1);
  }
  // process assets with no remaining upstream deps first
  const remaining = new Map(downCount);
  const queue = assetIds.filter((a) => (remaining.get(a) ?? 0) === 0);
  const out: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i]!;
    out.push(a);
    for (const d of down.get(a) ?? []) {
      remaining.set(d, (remaining.get(d) ?? 0) - 1);
      if (remaining.get(d) === 0) queue.push(d);
    }
  }
  return out.length === assetIds.length ? out : null;
}

/** Schema + semantic validation. Usable for imported orgs: returns a reason, never throws. */
export function validateOrg(raw: unknown): OrgValidation {
  const parsed = orgSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, reason: `schema: ${i?.code ?? 'invalid'} ${i?.path.join('.') ?? ''} ${i?.message ?? ''}`.trim() };
  }
  const spec = parsed.data as OrgSpec;
  const fail = (reason: string): OrgValidation => ({ ok: false, reason });
  let d = dupes(spec.departments.map((x) => x.id));
  if (d) return fail(`duplicate department id: ${d}`);
  d = dupes(spec.staff.map((x) => x.id));
  if (d) return fail(`duplicate staff id: ${d}`);
  d = dupes(spec.assets.map((x) => x.id));
  if (d) return fail(`duplicate asset id: ${d}`);
  d = dupes(spec.jobs.map((x) => x.id));
  if (d) return fail(`duplicate job id: ${d}`);
  const depts = new Set(spec.departments.map((x) => x.id));
  const staff = new Set(spec.staff.map((x) => x.id));
  const assetKind = new Map(spec.assets.map((x) => [x.id, x.kind]));
  for (const s of spec.staff) {
    if (!depts.has(s.deptId)) return fail(`staff ${s.id}: unknown department ${s.deptId}`);
    if (s.shift.end <= s.shift.start) return fail(`staff ${s.id}: empty shift`);
  }
  for (const a of spec.assets) {
    if (!depts.has(a.deptId)) return fail(`asset ${a.id}: unknown department ${a.deptId}`);
    if (a.owner && !staff.has(a.owner)) return fail(`asset ${a.id}: unknown owner ${a.owner}`);
    if (a.backupId && assetKind.get(a.backupId) !== 'backup') return fail(`asset ${a.id}: backupId ${a.backupId} is not a backup store`);
  }
  for (const p of spec.permissions) {
    if (!staff.has(p.staffId)) return fail(`permission: unknown staff ${p.staffId}`);
    if (!assetKind.has(p.assetId)) return fail(`permission: unknown asset ${p.assetId}`);
  }
  for (const e of spec.edges) {
    if (!assetKind.has(e.from) || !assetKind.has(e.to)) return fail(`edge ${e.from} -> ${e.to}: unknown asset`);
    if (e.from === e.to) return fail(`edge ${e.from} -> ${e.to}: self edge`);
    if (assetKind.get(e.from) === 'session' || assetKind.get(e.to) === 'session') return fail(`edge ${e.from} -> ${e.to}: sessions cannot be edge endpoints`);
  }
  if (!topoOrder(spec.assets.map((x) => x.id), spec.edges)) return fail('edges contain a cycle');
  for (const j of spec.jobs) {
    if (!staff.has(j.ownerId)) return fail(`job ${j.id}: unknown owner ${j.ownerId}`);
    for (const dep of j.deps) if (!assetKind.has(dep)) return fail(`job ${j.id}: unknown dependency ${dep}`);
  }
  for (const m of spec.maintenance) {
    if (!assetKind.has(m.assetId)) return fail(`maintenance: unknown asset ${m.assetId}`);
    if (m.end <= m.start) return fail(`maintenance ${m.assetId}: empty window`);
  }
  for (const w of spec.aiWorkers) if (assetKind.get(w) !== 'worker') return fail(`aiWorkers: ${w} is not a worker asset`);
  const sessions = spec.assets.filter((a) => a.kind === 'session');
  if (sessions.length < 2) return fail('at least 2 sessions are required');
  const b = spec.binding;
  const isSession = (x: string) => assetKind.get(x) === 'session';
  const isAsset = (x: string) => assetKind.has(x) && !isSession(x);
  for (const t of [b.primary.targetId, b.benign.targetId, b.secondary.targetId]) if (!isAsset(t)) return fail(`binding: target ${t} must be an existing non-session asset`);
  for (const c of [b.primary.carrierId, b.secondary.carrierId, b.decoySessionId]) if (!isSession(c)) return fail(`binding: ${c} must be a session`);
  if (b.primary.targetId === b.secondary.targetId) return fail('binding: primary and secondary targets must differ');
  if (b.primary.carrierId === b.secondary.carrierId) return fail('binding: carriers must differ');
  if (assetKind.get(b.backupDefaultId) !== 'backup') return fail('binding: backupDefaultId must be a backup store');
  const owner = new Map(spec.assets.map((x) => [x.id, x.owner]));
  for (const [c, t] of [[b.primary.carrierId, b.primary.targetId], [b.secondary.carrierId, b.secondary.targetId]] as const) {
    const o = owner.get(c);
    const ok = !!o && spec.permissions.some((p) => p.staffId === o && p.assetId === t && (p.level === 'write' || p.level === 'admin'));
    if (!ok) return fail(`binding: owner of ${c} lacks write permission on ${t}`);
  }
  return { ok: true, spec };
}
