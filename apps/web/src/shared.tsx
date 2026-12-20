import { Component, type ReactNode, useMemo } from 'react';
import { ASSET_STATUS, assetStatus } from './OperationsMap';
import { useSnapshots } from './snapshots';
import { ApiError, type DefenderKind, type RunView, type Snapshot, type TimelineEvent } from './api';

export const DEFENDERS: { value: DefenderKind; label: string }[] = [
  { value: 'none', label: 'None (no defender)' },
  { value: 'playbook', label: 'Playbook (fixed rules)' },
  { value: 'adaptive', label: 'Adaptive rules' },
  { value: 'model', label: 'Model (local provider)' },
  { value: 'specialists', label: 'Sequential specialists' },
  { value: 'multi-provider', label: 'Multi-provider specialists' },
  { value: 'hybrid', label: 'Hybrid rules and model' },
];
export const DECISION_TYPES = new Set(['decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled', 'verification_passed', 'verification_failed', 'restore_completed', 'restore_failed', 'incident_begun', 'operator_hint', 'run_frozen']);
export const SPEEDS = [0.5, 1, 2, 4] as const;

export class CinematicBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div><p className="panel" role="status">The 3D view could not load. The network map is active.</p>{this.props.fallback}</div>;
  }
}
export type EventFilter = 'decisions' | 'work' | 'evidence' | 'all';

export function matchesEvent(event: TimelineEvent, filter: EventFilter) {
  if (filter === 'all') return true;
  if (filter === 'decisions') return DECISION_TYPES.has(event.type);
  if (filter === 'work') return event.type.startsWith('job_');
  return event.type === 'evidence' || event.type.startsWith('opposition_') || event.type === 'stress_applied';
}

/** Health band with redundant cues: symbol + word + colour. */
export function band(v: number): { cls: string; sym: string; word: string } {
  if (v >= 90) return { cls: 'ok', sym: '●', word: 'healthy' };
  if (v >= 60) return { cls: 'warn', sym: '▲', word: 'degraded' };
  return { cls: 'bad', sym: '■', word: 'harmed' };
}
export const msg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

export function eventSummary(e: TimelineEvent): { result: string; cls: string; sym: string; action: string; target: string; detail: string } {
  const d = e.data as Record<string, any>;
  switch (e.type) {
    case 'opposition_play': return { result: 'opposition play', cls: 'dim', sym: '?', action: String(d.cardId ?? ''), target: String(d.targetId ?? d.zoneId ?? ''), detail: String(d.actorId ?? '') };
    case 'opposition_refused': return { result: 'opposition refused', cls: 'warn', sym: '?', action: String(d.cardId ?? ''), target: '', detail: String(d.reason ?? '') };
    case 'decision_accepted': return { result: 'accepted', cls: 'ok', sym: '✔', action: d.decision?.action ?? '', target: d.decision?.targetId ?? '', detail: d.decision?.explanation ?? '' };
    case 'decision_rejected': return { result: 'rejected', cls: 'bad', sym: '✖', action: '', target: '', detail: String(d.reason ?? '') };
    case 'missed_decision': return { result: 'missed', cls: 'warn', sym: '○', action: '', target: '', detail: `${d.code}: ${d.message ?? ''}` };
    case 'decision_cancelled': return { result: 'cancelled', cls: 'warn', sym: '○', action: '', target: '', detail: String(d.reason ?? '') };
    case 'verification_passed': return { result: 'verification passed', cls: 'ok', sym: '✔', action: d.action ?? '', target: d.targetId ?? '', detail: String(d.detail ?? '') };
    case 'verification_failed': return { result: 'verification failed', cls: 'bad', sym: '✖', action: d.action ?? '', target: d.targetId ?? '', detail: String(d.detail ?? '') };
    default: return { result: e.type.replace(/_/g, ' '), cls: 'dim', sym: '·', action: '', target: String(d.targetId ?? d.assetId ?? d.jobId ?? ''), detail: '' };
  }
}

export function AssetList({ snap }: { snap: Snapshot | undefined }) {
  if (!snap) return <p className="muted">—</p>;
  const graph = new Map(snap.graph?.map((node) => [node.id, node]));
  return (
    <table className="assets">
      <thead><tr><th>Asset</th><th>Integrity</th><th>Availability</th><th>Status</th></tr></thead>
      <tbody>
        {snap.assets.map((a) => {
          const b = ASSET_STATUS[assetStatus(a, graph.get(a.id))];
          const flags = [a.restricted && 'restricted', a.quarantined && 'quarantined', a.suspended && 'suspended'].filter(Boolean).join(', ');
          return (
            <tr key={a.id}>
              <th scope="row">{a.label} <span className="muted small">{a.id}</span></th>
              <td className={band(a.integrity).cls}>{band(a.integrity).sym} {a.integrity}</td>
              <td className={band(a.availability).cls}>{band(a.availability).sym} {a.availability}</td>
              <td className={b.cls}>{b.label}{flags ? ` · ${flags}` : ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function AssetInspector({ snap, before, run, assetId, select }: {
  snap: Snapshot | undefined; before: Snapshot | undefined; run: RunView; assetId: string | null; select: (id: string) => void;
}) {
  const asset = snap?.assets.find((a) => a.id === assetId);
  if (!snap) return <p className="small muted">Loading snapshot…</p>;
  if (!asset) return <div className="asset-inspector"><h2>Inspect an asset</h2><p className="muted">Select a node to see its health, dependencies, and affected jobs.</p>
    {run.view === 'defender' && snap.tick === run.tick && run.projection?.unresolvedIssues.map((issue) => <button key={issue.key} className="link" onClick={() => select(issue.targetId)}>{snap.assets.find(({ id }) => id === issue.targetId)?.label ?? issue.targetId} · {issue.state}</button>)}
  </div>;
  const old = before?.assets.find((a) => a.id === asset.id);
  const dependency = snap.graph?.find(({ id }) => id === asset.id);
  const flags = [asset.restricted && 'Restricted', asset.quarantined && 'Quarantined', asset.suspended && 'Suspended'].filter(Boolean);
  const jobs = run.org.jobs.filter((job) => job.deps.includes(asset.id));
  const jobEvents = run.events.filter((event) => event.tick === snap.tick && event.type.startsWith('job_'));
  const statusOf = (id: string) => {
    const t = jobEvents.find((event) => event.data.jobId === id)?.type;
    return t ? t.replace('job_', '') : null;
  };
  const dependencies = (ids: string[]) => ids.map((id) => <button className="link" key={id} onClick={() => select(id)}>{snap.assets.find((a) => a.id === id)?.label ?? id}</button>);
  return <div className="asset-inspector" data-asset-inspected={asset.id}>
    <p className="asset-kind muted">{asset.kind} · Tick {snap.tick}</p><h2>{asset.label}</h2>
    <dl className="asset-readings"><dt>Integrity</dt><dd className={band(asset.integrity).cls}>{old && old.integrity !== asset.integrity ? `${old.integrity} → ` : ''}{asset.integrity}</dd>
      <dt>Availability</dt><dd className={band(asset.availability).cls}>{old && old.availability !== asset.availability ? `${old.availability} → ` : ''}{asset.availability}</dd>
      <dt>Traffic</dt><dd>{snap.traffic?.[asset.id] ?? '—'}</dd>
      <dt>Controls</dt><dd>{flags.length ? flags.join(', ') : 'None active'}</dd></dl>
    {dependency?.cause && <p className="warn small">Reported cause · {dependency.cause}</p>}
    {!!dependency?.upstream.length && <><h3>Depends on</h3><div className="asset-links">{dependencies(dependency.upstream)}</div></>}
    {!!dependency?.downstream.length && <><h3>Dependent assets</h3><div className="asset-links">{dependencies(dependency.downstream)}</div></>}
    {!!jobs.length && <><h3>Dependent jobs</h3><ul className="asset-jobs">{jobs.map((job) => <li key={job.id}>{job.name} {statusOf(job.id) && <span className={statusOf(job.id) === 'blocked' ? 'warn' : 'muted'}>· {statusOf(job.id)}</span>}</li>)}</ul></>}
  </div>;
}

export function SpectatorBrief({ run, snap, assetId, inspect }: { run: RunView; snap: Snapshot | undefined; assetId: string | null; inspect: (event: TimelineEvent) => void }) {
  if (!snap) return <p className="muted">Loading snapshot…</p>;
  const asset = snap.assets.find((item) => item.id === assetId);
  const health = asset && ASSET_STATUS[assetStatus(asset, snap.graph?.find(({ id }) => id === assetId))];
  const signals = run.events.filter((event) => event.tick === snap.tick && matchesEvent(event, 'decisions'));
  const blocked = run.events.filter((event) => event.tick === snap.tick && event.type === 'job_blocked');
  return <div className="asset-inspector spectator-brief">
    <p className="asset-kind muted">Tick {snap.tick}</p>
    <h2>{asset?.label ?? 'Operations at a glance'}</h2>
    {health && <p className={health.cls}>{health.symbol} {health.label}</p>}
    <p>{blocked.length ? `${blocked.length} ${blocked.length === 1 ? 'job was' : 'jobs were'} blocked at this tick.` : 'No new job blockers at this tick.'}</p>
    {signals.length > 0 && <><h3>Significant events</h3><ul className="asset-jobs">{signals.slice(-4).toReversed().map((event) => {
      const item = eventSummary(event);
      return <li key={event.seq}><button className="link" onClick={() => inspect(event)}>{[item.action, item.target, item.result].filter(Boolean).join(' · ')}</button></li>;
    })}</ul></>}
  </div>;
}

export function EventDetail({ event, run }: { event: TimelineEvent; run: RunView }) {
  const wanted = useMemo(() => [Math.max(0, event.tick - 1), event.tick], [event.tick]);
  const byTick = useSnapshots(run, wanted);
  const before = byTick.get(Math.max(0, event.tick - 1));
  const after = byTick.get(event.tick);
  const changes: string[] = [];
  if (before && after) {
    const previousAssets = new Map(before.assets.map((a) => [a.id, a]));
    const previousGraph = new Map(before.graph?.map((node) => [node.id, node]));
    const nextGraph = new Map(after.graph?.map((node) => [node.id, node]));
    for (const a of after.assets) {
      const b = previousAssets.get(a.id);
      if (!b) continue;
      const parts: string[] = [];
      if (a.integrity !== b.integrity) parts.push(`integrity ${b.integrity} → ${a.integrity}`);
      if (a.availability !== b.availability) parts.push(`availability ${b.availability} → ${a.availability}`);
      for (const f of ['restricted', 'quarantined', 'suspended'] as const) if (a[f] !== b[f]) parts.push(`${f} ${b[f]} → ${a[f]}`);
      const previous = previousGraph.get(a.id), next = nextGraph.get(a.id);
      if (previous && next && previous.status !== next.status) parts.push(`dependency status ${previous.status} → ${next.status}`);
      if (previous && next && previous.cause !== next.cause) parts.push(`dependency cause ${previous.cause ?? 'none'} → ${next.cause ?? 'none'}`);
      if (parts.length) changes.push(`${a.label}: ${parts.join(', ')}`);
    }
  }
  const s = eventSummary(event);
  return (
    <div className="detail" role="region" aria-label="Event detail">
      <h3>Tick {event.tick} · {s.action ? `${s.action} ` : ''}{s.result}</h3>
      <p className="small muted">Before = end of tick {Math.max(0, event.tick - 1)}; after = end of tick {event.tick} (includes the world advancing and any decision applied during that tick).</p>
      {!before || !after ? <p>Loading snapshot comparison…</p> : changes.length ? <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p>No asset changes between these snapshots.</p>}
      {before && after && <p className="small">Jobs: completed {before.work.completed} → {after.work.completed}, blocked {before.work.blocked} → {after.work.blocked}, dropped {before.work.dropped} → {after.work.dropped}. Budget left {before.budgetRemaining} → {after.budgetRemaining}.</p>}
      <details><summary>Recorded event data</summary><pre>{JSON.stringify(event.data, null, 2)}</pre></details>
    </div>
  );
}
