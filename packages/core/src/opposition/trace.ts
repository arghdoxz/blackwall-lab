import type { RunRecord } from '../run';
import { AMBIENT } from './opposition';
import { traceSchema } from './config';
import type { OppositionTrace } from './types';

/** Extract the actors' plays (not the regenerated ambient events) from a record so a fixed-trace run can replay them. */
export function extractTrace(record: RunRecord): OppositionTrace {
  const plays = (record.opposition?.plays ?? [])
    .filter((p) => p.actorId !== AMBIENT)
    .map((p) => ({ tick: p.tick, actorId: p.actorId, cardId: p.cardId, zoneId: p.zoneId }));
  return traceSchema.parse({ plays });
}
