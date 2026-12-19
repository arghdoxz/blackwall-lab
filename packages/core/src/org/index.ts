import { getCuratedOrg } from './curated';
import { generateOrg } from './generate';
import type { OrgSource, OrgSpec } from './types';

export * from './types';
export { firstContactOrg, getCuratedOrg, curatedOrgIds, FIRST_CONTACT_ID } from './curated';
export { generateOrg, clampOrgSize, type GenerateOptions } from './generate';
export { validateOrg, orgSpecSchema, topoOrder, type OrgValidation } from './validate';
export { assetsFromSpec } from './build';

/** Rebuild an org from its source config (curated lookup or deterministic generation). Null if unknown. */
export function resolveOrg(source: OrgSource): OrgSpec | null {
  return source.kind === 'curated' ? getCuratedOrg(source.id) : generateOrg({ seed: source.seed, size: source.size, template: source.template });
}
