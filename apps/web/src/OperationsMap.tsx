import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode, RunView, Snapshot } from './api';
import { Icon, assetIconFor } from './design/icons';
import './operations-map.css';

type Props = { run: RunView; snapshot: Snapshot | undefined; before: Snapshot | undefined; assetId: string | null; theme?: 'light' | 'dark' | 'system'; onSelect: (id: string) => void; targets?: ReadonlyMap<string, string> | undefined };
type Asset = Snapshot['assets'][number];
type Status = 'ok' | 'flag' | 'degraded';
type Box = { x: number; y: number; width: number; height: number };
type EdgeKind = 'dep' | 'flow' | 'interrupted' | 'isolated';
type Edge = { from: string; to: string; changed: boolean; active: boolean; kind: EdgeKind };
/** Semantic zoom: dots when far out, compact pills mid-range, full cards with health bars up close. */
type Mode = 'card' | 'pill' | 'dot';
const MODE_SIZE: Record<Mode, { w: number; h: number; gx: number; gy: number; inGroup3: number; inGroup1: number }> = {
  card: { w: 120, h: 52, gx: 128, gy: 60, inGroup3: 2, inGroup1: 6 },
  pill: { w: 104, h: 24, gx: 110, gy: 30, inGroup3: 2, inGroup1: 7 },
  dot: { w: 26, h: 26, gx: 32, gy: 32, inGroup3: 7, inGroup1: 24 },
};
const modeFor = (scale: number): Mode => scale < .5 ? 'dot' : scale < .75 ? 'pill' : 'card';
const isolatedAsset = (asset: Asset | undefined) => !!asset && (asset.restricted || asset.quarantined || asset.suspended);
export const ASSET_STATUS: Record<Status, { symbol: string; label: string; cls: string }> = {
  ok: { symbol: '●', label: 'Healthy', cls: 'ok' },
  flag: { symbol: '▲', label: 'Flagged', cls: 'warn' },
  degraded: { symbol: '■', label: 'Degraded', cls: 'bad' },
};
const CARD_W = 120;
const CARD_H = 52;
const WIDTH_ONE = 800;
const WIDTH_THREE = 850;
const EMPTY: Asset[] = [];

export function assetStatus(asset: Asset, node: GraphNode | undefined): Status {
  if (node?.status === 'degraded' || Math.min(asset.availability, asset.integrity) < 60) return 'degraded';
  return node?.status === 'flag' || asset.integrity < 90 || asset.availability < 90 || asset.restricted || asset.quarantined || asset.suspended ? 'flag' : 'ok';
}

function trace(graph: Map<string, GraphNode>, id: string | null): Set<string> {
  const result = new Set<string>();
  if (!id || !graph.has(id)) return result;
  for (const dir of ['upstream', 'downstream'] as const) {
    const queue = [id];
    const seen = new Set<string>();
    for (const next of queue) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(graph.get(next)?.[dir] ?? []));
      result.add(next);
    }
  }
  return result;
}

export function OperationsMap({ run, snapshot, before, assetId, onSelect, targets }: Props) {
  const [department, setDepartment] = useState('');
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState<number | null>(null);
  const [viewport, setViewport] = useState({ width: 750, height: 450 });
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const all = snapshot?.assets ?? EMPTY;
  const fallback = run.snapshots.at(-1);
  const topology = snapshot?.graph ?? (snapshot?.tick === fallback?.tick ? run.graph : []);
  const graph = useMemo(() => new Map(topology.map((node) => [node.id, node])), [topology]);
  const oldGraph = new Map(before?.graph?.map((node) => [node.id, node]));
  const past = new Map(before?.assets.map((asset) => [asset.id, asset]));
  const byId = new Map(all.map((asset) => [asset.id, asset]));
  const selected = all.find((asset) => asset.id === assetId);
  const focus = trace(graph, assetId);
  const large = run.org.counts.assets > 50;
  const filter = query.trim().toLowerCase();
  const activeDepartment = department || (large ? selected?.deptId ?? '' : '');
  const overview = large && !activeDepartment && !filter;
  const isMatch = (asset: Asset) => `${asset.label} ${asset.id} ${asset.kind}`.toLowerCase().includes(filter);
  const departments = run.org.departments.filter((item) =>
    (filter || !activeDepartment || activeDepartment === item.id) && all.some((asset) => asset.deptId === item.id && isMatch(asset)));
  const changed = new Set(all.filter((asset) => {
    const old = past.get(asset.id);
    const node = graph.get(asset.id);
    const prior = oldGraph.get(asset.id);
    return old && (asset.integrity !== old.integrity || asset.availability !== old.availability || asset.restricted !== old.restricted ||
      asset.quarantined !== old.quarantined || asset.suspended !== old.suspended || node?.status !== prior?.status || node?.cause !== prior?.cause);
  }).map(({ id }) => id));
  const statusChanges = new Set(all.filter((asset) => {
    const old = past.get(asset.id);
    return old && (assetStatus(asset, graph.get(asset.id)) !== assetStatus(old, oldGraph.get(asset.id)) ||
      asset.restricted !== old.restricted || asset.quarantined !== old.quarantined || asset.suspended !== old.suspended);
  }).map(({ id }) => id));

  const columns = departments.length > 1 ? 3 : 1;
  const maxWidth = columns === 1 ? WIDTH_ONE : WIDTH_THREE;

  /** Places departments and assets for one zoom mode. Deterministic; no state is touched. */
  function arrange(mode: Mode) {
    const size = MODE_SIZE[mode];
    const positions = new Map<string, Box>();
    const groups: { id: string; name: string; count: number; changes: number; box: Box }[] = [];
    let rowBottom = 16;
    let rowTop = rowBottom;
    for (const [index, item] of departments.entries()) {
      if (index % columns === 0) rowTop = rowBottom;
      const assets = all.filter((asset) => asset.deptId === item.id);
      const shown = filter ? assets.filter(isMatch) : assets;
      const inGroup = columns === 1 ? size.inGroup1 : size.inGroup3;
      const x = 16 + index % columns * 278;
      const width = columns === 1 ? maxWidth - 32 : 262;
      const height = overview ? 62 : 36 + Math.ceil(shown.length / inGroup) * size.gy;
      const box = { x, y: rowTop, width, height };
      groups.push({ ...item, count: assets.length, changes: assets.filter((a) => changed.has(a.id)).length, box });
      if (!overview) for (const [i, asset] of shown.entries()) {
        positions.set(asset.id, { x: x + 8 + i % inGroup * size.gx, y: rowTop + 29 + Math.floor(i / inGroup) * size.gy, width: size.w, height: size.h });
      }
      rowBottom = Math.max(rowBottom, rowTop + height + 15);
    }
    return { positions, groups, rowBottom };
  }
  const fitLayout = arrange('card');
  const fitHeight = Math.max(272, fitLayout.rowBottom + 95);
  const fit = Math.min(1.22, Math.max(0.84, Math.min(viewport.width / maxWidth, viewport.height / fitHeight)));
  const scale = zoom ?? fit;
  const mode: Mode = overview ? 'card' : modeFor(scale);
  const { positions, groups, rowBottom } = mode === 'card' ? fitLayout : arrange(mode);

  // First Contact's real dependencies lead from assets to jobs, even when it has no asset-to-asset edges.
  const jobs = selected ? run.org.jobs.filter((job) => job.deps.includes(selected.id)) : snapshot && !large && all.length <= 12 && !filter ? run.org.jobs : [];
  const tick = snapshot?.tick;
  const blockedJobs = new Set(run.events.filter((event) => event.tick === tick && event.type === 'job_blocked').map((event) => event.data.jobId));
  const completedJobs = new Set(run.events.filter((event) => event.tick === tick && event.type === 'job_completed').map((event) => event.data.jobId));
  const priorBlocked = new Set(run.events.filter((event) => event.tick === before?.tick && event.type === 'job_blocked').map((event) => event.data.jobId));
  const displayedJobs = jobs.slice(0, 6);
  const jobBoxes = displayedJobs.map((job, i) => {
    const id = `job:${job.id}`;
    const box = { x: 16 + i * 128, y: rowBottom + 25, width: CARD_W, height: CARD_H };
    positions.set(id, box);
    return { ...job, mapId: id, box };
  });
  const edges: Edge[] = [];
  const groupEdges = new Map<string, Edge>();
  const assetGroup = new Map(all.map((asset) => [asset.id, asset.deptId]));
  const flowing = (id: string) => (snapshot?.traffic?.[id] ?? 0) > 0;
  for (const node of graph.values()) for (const upstream of node.upstream) {
    const changedDependency = statusChanges.has(upstream) || (node.cause !== oldGraph.get(node.id)?.cause && before !== undefined);
    if (overview) {
      const from = assetGroup.get(upstream);
      const to = assetGroup.get(node.id);
      if (!from || !to || from === to) continue;
      const key = `${from}/${to}`;
      groupEdges.set(key, { from, to, changed: changedDependency || !!groupEdges.get(key)?.changed, active: false, kind: 'dep' });
    } else {
      const a = byId.get(upstream);
      const b = byId.get(node.id);
      const broken = graph.get(upstream)?.status === 'degraded' || node.status === 'degraded';
      const kind: EdgeKind = isolatedAsset(a) || isolatedAsset(b) ? 'isolated' : broken ? 'interrupted' : flowing(upstream) && flowing(node.id) ? 'flow' : 'dep';
      edges.push({ from: upstream, to: node.id, changed: changedDependency, active: focus.has(upstream) && focus.has(node.id), kind });
    }
  }
  if (overview) {
    for (const g of groups) positions.set(g.id, g.box);
    edges.push(...groupEdges.values());
  }
  for (const job of jobBoxes) for (const dep of job.deps) {
    const blocked = blockedJobs.has(job.id);
    edges.push({
      from: dep, to: job.mapId, changed: statusChanges.has(dep) || (before !== undefined && blocked !== priorBlocked.has(job.id)), active: dep === assetId,
      kind: blocked ? 'interrupted' : isolatedAsset(byId.get(dep)) ? 'isolated' : completedJobs.has(job.id) ? 'flow' : 'dep',
    });
  }
  const height = Math.max(272, rowBottom + (jobBoxes.length ? 85 : 0));
  const drawnEdges = edges.filter(({ from, to }) => positions.has(from) && positions.has(to));

  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewport({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function reset() {
    setZoom(null);
    stage.current?.scrollTo(0, 0);
  }

  return <section className="opmap" aria-label="Operations map" data-testid="operations-map" data-tick={tick} data-assets={run.org.counts.assets} data-mode={mode}>
    <header className="opmap-head"><div><h2>Organization map</h2><p>{run.org.counts.assets} assets · {run.org.counts.departments} departments</p></div>
      <input type="search" placeholder="Find an asset" aria-label="Find an asset" value={query} onChange={(e) => { setQuery(e.target.value); reset(); }} />
      <div role="group" aria-label="Map zoom" className="opmap-zoom">
        <button type="button" aria-label="Zoom out" onClick={() => setZoom(Math.max(.3, scale - .15))}>−</button>
        <button type="button" onClick={reset}>Fit</button>
        <button type="button" aria-label="Zoom in" onClick={() => setZoom(Math.min(2, scale + .15))}>+</button>
      </div>
    </header>
    {(activeDepartment || filter) && <div className="opmap-filter"><button onClick={() => { setDepartment(''); setQuery(''); if (selected) onSelect(selected.id); reset(); }}>All departments</button><span>{filter ? `Matches for “${query}”` : run.org.departments.find((d) => d.id === activeDepartment)?.name}</span></div>}
    <div className="opmap-stage" ref={stage} tabIndex={0} aria-label="Scrollable dependency map"
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as Element).closest('button')) return;
        const el = event.currentTarget;
        drag.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop };
        el.setPointerCapture(event.pointerId);
      }} onPointerMove={(event) => {
        if (!drag.current) return;
        event.currentTarget.scrollLeft = drag.current.left + drag.current.x - event.clientX;
        event.currentTarget.scrollTop = drag.current.top + drag.current.y - event.clientY;
      }} onLostPointerCapture={() => { drag.current = null; }}>
      {!snapshot ? <p className="opmap-empty">Loading tick snapshot…</p> : groups.length === 0 ? <p className="opmap-empty">No visible assets match.</p> :
        <div className="opmap-space" style={{ width: maxWidth * scale, height: height * scale, marginBlockStart: Math.max(0, (viewport.height - height * scale) / 2) }}>
          <div className="opmap-plane" style={{ width: maxWidth, height, transform: `scale(${scale})` }}>
            {groups.map((group) => overview
              ? <button className="opmap-group opmap-group-link" key={group.id} onClick={() => { setDepartment(group.id); reset(); }} style={position(group.box)}>{group.name}<small>{group.count} assets{group.changes > 0 && ` · ${group.changes} changed`}</small></button>
              : <div className="opmap-group" key={group.id} style={position(group.box)}><span>{group.name}</span></div>)}
            <svg aria-hidden="true" className="opmap-edges" style={{ width: maxWidth, height }} width={maxWidth} height={height} data-changed-edges={drawnEdges.filter((edge) => edge.changed).length}>
              {drawnEdges.map((edge, i) => <EdgeShape key={`${edge.from}>${edge.to}#${i}`} edge={edge} a={positions.get(edge.from)!} b={positions.get(edge.to)!} />)}
            </svg>
            {all.map((asset) => {
              const box = overview ? undefined : positions.get(asset.id);
              if (!box) return null;
              const status = assetStatus(asset, graph.get(asset.id));
              const { symbol, label } = ASSET_STATUS[status];
              const icon = assetIconFor(asset.kind, asset.id);
              const kind = asset.id.startsWith('id-') ? 'identity' : asset.kind;
              const controls = [asset.restricted && 'restricted', asset.quarantined && 'quarantined', asset.suspended && 'suspended'].filter(Boolean).join(', ');
              return <button key={asset.id} type="button" data-testid={`map-node-${asset.id}`} data-sandbox-target={targets?.has(asset.id)} disabled={targets !== undefined && !targets.has(asset.id)} data-status={status} data-changed={changed.has(asset.id)} data-kind={kind}
                className={`opmap-node opmap-${status} opmap-kind-${kind} opmap-${mode}${statusChanges.has(asset.id) ? ' opmap-changed' : ''}${focus.size && !focus.has(asset.id) ? ' opmap-dim' : ''}`}
                style={position(box)} title={`${asset.label} · ${label}${controls ? ` · ${controls}` : ''}`} aria-label={`${asset.label}, ${label}${targets?.has(asset.id) ? ", eligible card target" : ""}`} aria-pressed={assetId === asset.id} onClick={() => onSelect(asset.id)}>
                <span className="opmap-ico" aria-hidden="true"><Icon name={icon} size={mode === 'dot' ? 14 : 15} /></span>
                {mode !== 'dot' && <strong>{asset.label}</strong>}
                {mode === 'card' && <small><span aria-hidden="true">{symbol}</span> {label}{controls && ` · ${controls}`}</small>}
                {mode === 'pill' && <span className="opmap-state" aria-hidden="true">{symbol}</span>}
                {mode === 'card' && <span className="opmap-bars" aria-hidden="true"><i className={`opmap-bar-i ${bandClass(asset.integrity)}`} style={{ width: `${asset.integrity}%` }} /><i className={`opmap-bar-a ${bandClass(asset.availability)}`} style={{ width: `${asset.availability}%` }} /></span>}
              </button>;
            })}
            {jobBoxes.length > 0 && <span className="opmap-jobs-title" style={{ top: rowBottom }}>{selected ? 'Dependent jobs' : 'Business jobs'}{jobs.length > jobBoxes.length && ` · ${jobBoxes.length} of ${jobs.length}`}</span>}
            {jobBoxes.map((job) => <div key={job.mapId} title={job.name} className={`opmap-job ${blockedJobs.has(job.id) ? 'opmap-flag' : ''}`} style={position(job.box)}>
              <strong>{job.name}</strong><small>{blockedJobs.has(job.id) ? '▲ Blocked' : completedJobs.has(job.id) ? '● Completed' : '○ Scheduled'}</small>
            </div>)}
          </div>
        </div>}
    </div>
    <footer><span className="ok">● Healthy</span><span className="warn">▲ Flagged</span><span className="bad">■ Degraded</span><span className="opmap-legend-change">Changed this tick</span>
      <span className="opmap-key" data-edge="dep"><svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" /></svg>Dependency</span>
      <span className="opmap-key" data-edge="flow"><svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" /></svg>Active flow</span>
      <span className="opmap-key" data-edge="interrupted"><svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" /></svg>Interrupted</span>
      <span className="opmap-key" data-edge="isolated"><svg width="22" height="8" aria-hidden="true"><path d="M1 4h20" /></svg>Isolated</span>
      <span className="muted">Zoom out for pills and dots · arrows point to dependents{mode !== 'card' ? ` · ${mode} view` : ''}</span></footer>
  </section>;
}

const bandClass = (v: number) => v >= 90 ? 'ok' : v >= 60 ? 'warn' : 'bad';
function position(box: Box) { return { left: box.x, top: box.y, width: box.width, height: box.height }; }

/** One dependency edge as SVG so it can carry state classes: flow animates its dash, interrupted breaks, isolated gets a fence. */
function EdgeShape({ edge, a, b }: { edge: Edge; a: Box; b: Box }) {
  const vertical = Math.abs(a.x - b.x) < 50 || b.y > a.y + 120;
  const direction = vertical ? Math.sign(b.y - a.y) || 1 : Math.sign(b.x - a.x) || 1;
  const x1 = vertical ? a.x + a.width / 2 : a.x + (direction > 0 ? a.width : 0);
  const x2 = vertical ? b.x + b.width / 2 : b.x + (direction > 0 ? 0 : b.width);
  const y1 = vertical ? a.y + (direction > 0 ? a.height : 0) : a.y + a.height / 2;
  const y2 = vertical ? b.y + (direction > 0 ? 0 : b.height) : b.y + b.height / 2;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const curve = vertical ? `M${x1} ${y1}C${x1} ${cy} ${x2} ${cy} ${x2} ${y2}` : `M${x1} ${y1}C${cx} ${y1} ${cx} ${y2} ${x2} ${y2}`;
  const arrow = vertical
    ? `M${x2} ${y2}L${x2 - 4} ${y2 - direction * 8}L${x2 + 4} ${y2 - direction * 8}Z`
    : `M${x2} ${y2}L${x2 - direction * 8} ${y2 - 4}L${x2 - direction * 8} ${y2 + 4}Z`;
  const cls = `opmap-edge opmap-edge-${edge.kind}${edge.changed ? ' opmap-edge-changed' : ''}${edge.active ? ' opmap-edge-focus' : ''}`;
  return <g className={cls} data-kind={edge.kind}>
    <path className="opmap-edge-line" d={curve} fill="none" />
    <path className="opmap-edge-arrow" d={arrow} />
    {edge.kind === 'interrupted' && <path className="opmap-edge-break" d={`M${cx - 5} ${cy - 5}L${cx + 5} ${cy + 5}M${cx + 5} ${cy - 5}L${cx - 5} ${cy + 5}`} />}
    {edge.kind === 'isolated' && <g className="opmap-edge-fence" transform={`translate(${cx} ${cy})`}><rect x="-9" y="-7" width="18" height="14" rx="2" /><path d="M-5 -5V5M0 -5V5M5 -5V5" /></g>}
  </g>;
}
