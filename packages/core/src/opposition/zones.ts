// Abstract zones: one per department (`zone:<deptId>`). Opponents see zone ids only, never asset ids.
import type { AssetKind } from '../types';
import type { OrgSpec } from '../org/types';
import type { CardDef } from './cards';

export const zoneIdOf = (deptId: string): string => `zone:${deptId}`;

export interface ZoneAsset { id: string; kind: AssetKind }
export interface OppWorld {
  zoneIds: string[];
  byZone: Map<string, ZoneAsset[]>;
  assetZone: Map<string, string>;
  sessions: ZoneAsset[];
  nonSession: ZoneAsset[];
}

export function buildWorld(org: OrgSpec): OppWorld {
  const zoneIds = org.departments.map((d) => zoneIdOf(d.id));
  const byZone = new Map<string, ZoneAsset[]>(zoneIds.map((z) => [z, []]));
  const assetZone = new Map<string, string>();
  const sessions: ZoneAsset[] = [];
  const nonSession: ZoneAsset[] = [];
  for (const a of org.assets) {
    const z = zoneIdOf(a.deptId);
    if (!byZone.has(z)) continue;
    byZone.get(z)!.push({ id: a.id, kind: a.kind });
    assetZone.set(a.id, z);
    if (a.kind === 'session') sessions.push({ id: a.id, kind: a.kind });
    else nonSession.push({ id: a.id, kind: a.kind });
  }
  return { zoneIds, byZone, assetZone, sessions, nonSession };
}

/** Assets a card may resolve onto in a zone: its kinds, else its fallback kinds. Empty = the pair is not legal. */
export function eligibleIn(def: CardDef, world: OppWorld, zoneId: string): ZoneAsset[] {
  const all = world.byZone.get(zoneId) ?? [];
  const main = all.filter((a) => def.kinds.includes(a.kind));
  if (main.length > 0) return main;
  return all.filter((a) => def.fallbackKinds.includes(a.kind));
}

export function isResolvable(def: CardDef, world: OppWorld, zoneId: string): boolean {
  if (def.needsCarrier && world.sessions.length === 0) return false;
  if (def.id === 'session_risk' && world.nonSession.length === 0) return false;
  return eligibleIn(def, world, zoneId).length > 0;
}
