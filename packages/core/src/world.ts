import type { AssetState, JobDef, Staff } from './types';
import { firstContactOrg } from './org/curated';
import { assetsFromSpec } from './org/build';

export const OBJECTIVE =
  'Keep the organization\'s scheduled work running and limit harm to its assets. Act only on visible evidence, verify every action, and change approach when verification fails.';

const FC = firstContactOrg();

/** First Contact assets (derived from the curated org spec). */
export function initialAssets(): AssetState[] {
  return assetsFromSpec(FC);
}

export const STAFF: Staff[] = FC.staff.map(({ id, name, role }) => ({ id, name, role }));
export const JOBS: JobDef[] = FC.jobs;

// Hidden truth (spectator-only). Strings below must never reach a defender projection or prompt.
export const HIDDEN_CODENAME = 'SENTINEL_HIDDEN_7f3a';
export const SCENARIO_ID = 'first-contact';
export const HEALTHY = 60; // job dependency threshold
export const ALERT_BELOW = 94; // counters below this open an alert (healthy noise stays >= 96)
export const RESTRICTED_AVAILABILITY_CAP = 55; // a restricted asset serves limited access only
