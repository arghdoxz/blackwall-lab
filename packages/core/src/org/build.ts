import type { AssetState } from '../types';
import type { OrgSpec } from './types';

/** Fresh, healthy runtime asset states for an org. Owner is exposed as the staff display name. */
export function assetsFromSpec(spec: OrgSpec): AssetState[] {
  const names = new Map(spec.staff.map((s) => [s.id, s.name]));
  return spec.assets.map((a) => {
    const owner = a.owner ? (names.get(a.owner) ?? a.owner) : undefined;
    return {
      id: a.id, kind: a.kind, label: a.label, ...(owner ? { owner } : {}),
      integrity: 100, availability: 100, restricted: false, quarantined: false, suspended: false, restoreAt: null,
    };
  });
}
