import { useMemo } from 'react';
import type { Console } from '../useConsole';
import { computeStory, type Story } from '../story';

/** Story for the inspected tick, from the scoped run view and snapshot only. Presentation only. */
export function useStory(c: Console): Story | null {
  const { run, snapshot, before, tick, latestTick, inspectTick } = c;
  return useMemo(() => {
    if (!run) return null;
    return computeStory({
      events: run.events, snapshot, before, tick, live: inspectTick === null,
      atEnd: run.status === 'complete' && tick >= latestTick,
      run: {
        status: run.status, incidentStarted: run.incidentStarted, view: run.view, defenderKind: run.defenderKind,
        inferenceUnavailable: run.inferenceUnavailable, defenderDecisionInFlight: run.defenderDecisionInFlight, departments: run.org.departments,
      },
    });
  }, [run, snapshot, before, tick, latestTick, inspectTick]);
}
