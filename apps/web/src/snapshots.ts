import { useEffect, useMemo, useState } from 'react';
import { api, type RunView, type Snapshot, type View } from './api';

/**
 * Client-side snapshot cache. The run view only carries the latest snapshot; older ticks are fetched on demand.
 * Only ticks before the latest are cached (the latest tick can still change, e.g. after a retry or an incident start).
 */
const cache = new Map<string, Snapshot>();
const inflight = new Map<string, Promise<Snapshot>>();
const key = (id: string, view: View, tick: number) => `${id}|${view}|${tick}`;

export function useSnapshots(run: RunView | null, wanted: number[]): Map<number, Snapshot> {
  const [version, setVersion] = useState(0);
  const latest = run?.snapshots[run.snapshots.length - 1];
  const wantedKey = wanted.join(',');
  useEffect(() => {
    if (!run || !latest) return;
    let alive = true;
    for (const t of wanted) {
      const k = key(run.id, run.view, t);
      if (t >= latest.tick || cache.has(k) || !run.snapshotTicks.includes(t)) continue;
      const pending = inflight.get(k) ?? api.snapshot(run.id, t, run.view).then((snapshot) => {
        cache.set(k, snapshot);
        if (cache.size > 160) cache.delete(cache.keys().next().value!);
        return snapshot;
      }).finally(() => inflight.delete(k));
      inflight.set(k, pending);
      void pending.then(() => { if (alive) setVersion((v) => v + 1); }, () => undefined);
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.view, latest?.tick, wantedKey]);
  return useMemo(() => {
    const m = new Map<number, Snapshot>();
    if (!run) return m;
    for (const t of wanted) {
      const s = cache.get(key(run.id, run.view, t));
      if (s) m.set(t, s);
    }
    if (latest) m.set(latest.tick, latest);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.view, latest, wantedKey, version]);
}
