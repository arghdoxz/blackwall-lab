import { useEffect, useMemo, useState } from 'react';
import { useSnapshots } from './snapshots';
import { MiniPreview } from './pages/MiniPreview';
import { api, type GraphNode, type OrgChoice, type OrgPreview, type RunView, type Snapshot, type TimelineEvent } from './api';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ---------------- Setup: organization picker ---------------- */

export interface OrgPick { choice: OrgChoice | null; error: string | null }

export function OrgPicker({ disabled, onChange }: { disabled: boolean; onChange: (p: OrgPick) => void }) {
  const [preset, setPreset] = useState<'first-contact' | 'generated'>('first-contact');
  const [sizeText, setSizeText] = useState('50');
  const [template, setTemplate] = useState('finance');
  const [orgSeed, setOrgSeed] = useState('1');
  const [range, setRange] = useState<{ sizeMin: number; sizeMax: number; templates: string[] }>({ sizeMin: 12, sizeMax: 200, templates: ['finance', 'healthcare-admin', 'manufacturing', 'software'] });
  const [preview, setPreview] = useState<OrgPreview | null>(null);
  const [pvErr, setPvErr] = useState<string | null>(null);

  const size = Number(sizeText);
  const seedN = Number(orgSeed);
  const problem = useMemo(() => {
    if (preset === 'first-contact') return null;
    if (!Number.isInteger(size) || size < range.sizeMin || size > range.sizeMax) return `Organization size must be a whole number from ${range.sizeMin} to ${range.sizeMax}.`;
    if (!Number.isInteger(seedN) || seedN < 0 || seedN > 4294967295) return 'Organization seed must be a whole number from 0 to 4294967295.';
    return null;
  }, [preset, size, seedN, range]);

  const choice: OrgChoice | null = problem ? null : preset === 'first-contact' ? { preset } : { preset, seed: seedN, size, template };
  const key = JSON.stringify(choice);
  useEffect(() => { onChange({ choice, error: problem }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key, problem]);
  useEffect(() => {
    if (!choice) { setPreview(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api.orgPreview(choice).then((p) => { if (!live) return; setPreview(p); setPvErr(null); setRange(p.range); })
        .catch((e) => { if (live) { setPreview(null); setPvErr(msg(e)); } });
    }, 200);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const TEMPLATE_NAMES: Record<string, string> = { finance: 'Finance', 'healthcare-admin': 'Healthcare admin', manufacturing: 'Manufacturing', software: 'Software' };
  const pickTemplate = (t: string) => { setPreset('generated'); setTemplate(t); };
  return (
    <fieldset className="orgpick org-cards" disabled={disabled}>
      <legend className="visually-hidden">Organization</legend>
      <div className="org-cardrow" role="group" aria-label="Organization">
        <label className={`card${preset === 'first-contact' ? ' on' : ''}`}><input type="radio" name="orgpreset" checked={preset === 'first-contact'} onChange={() => setPreset('first-contact')} /><strong>First Contact</strong><span className="small muted">Curated small organization</span></label>
        <label className={`card${preset === 'generated' ? ' on' : ''}`}><input type="radio" name="orgpreset" checked={preset === 'generated'} onChange={() => setPreset('generated')} /><strong>Generated</strong><span className="small muted">Synthetic, from a template</span></label>
      </div>
      {preset === 'generated' && (
        <div className="org-gen">
          <div className="org-cardrow" role="group" aria-label="Template">
            {range.templates.map((t) => <button key={t} type="button" className={`card${template === t ? ' on' : ''}`} aria-pressed={template === t} onClick={() => pickTemplate(t)}><strong>{TEMPLATE_NAMES[t] ?? t}</strong><span className="small muted">Generated template</span></button>)}
          </div>
          <div className="row" role="group" aria-label="Size presets">
            {[12, 50, 200].map((n) => <button key={n} type="button" aria-pressed={size === n} className={size === n ? 'on' : ''} onClick={() => setSizeText(String(n))}>{n} assets</button>)}
          </div>
          <div className="org-fields">
            <label>Custom size ({range.sizeMin}–{range.sizeMax}) <input inputMode="numeric" value={sizeText} onChange={(e) => setSizeText(e.target.value)} aria-invalid={!!problem} /></label>
            <label>Organization seed <input inputMode="numeric" value={orgSeed} onChange={(e) => setOrgSeed(e.target.value)} /></label>
          </div>
        </div>
      )}
      {problem && <p className="bad small" role="alert">■ {problem}</p>}
      {pvErr && <p className="bad small" role="alert">■ Preview failed: {pvErr}</p>}
      {preview && <MiniPreview preview={preview} />}
      {preview && (
        <dl className="result preview" aria-live="polite">
          <dt>Name</dt><dd>{preview.name} <span className="muted small">({preview.kind}, {preview.template})</span></dd>
          <dt>Departments</dt><dd>{preview.departments}</dd>
          <dt>Staff</dt><dd>{preview.staff}</dd>
          <dt>Assets</dt><dd>{preview.assets} <span className="muted small">{Object.entries(preview.assetsByKind).map(([k, v]) => `${k} ${v}`).join(' · ')}</span></dd>
          <dt>Jobs</dt><dd>{preview.jobs}</dd>
          <dt>Dependency edges</dt><dd>{preview.edges}</dd>
          <dt>Sessions</dt><dd>{preview.sessions}</dd>
          <dt>Maintenance windows</dt><dd>{preview.maintenanceWindows}</dd>
          <dt>Org hash</dt><dd><code>{preview.orgHash.slice(0, 12)}</code></dd>
        </dl>
      )}
    </fieldset>
  );
}

/* ---------------- Activity feed ---------------- */

interface FeedItem { key: string; tick: number; sym: string; cls: string; text: string }

/** Traffic changes are derived from consecutive snapshots of the last FEED_TICKS ticks (fetched on demand and cached). */
const FEED_TICKS = 30;
function feedItems(run: RunView, jobName: Map<string, string>, byTick: Map<number, Snapshot>): FeedItem[] {
  const out: FeedItem[] = [];
  const nm = (id: unknown) => jobName.get(String(id)) ?? String(id);
  for (const e of run.events as TimelineEvent[]) {
    const d = e.data as Record<string, any>;
    if (e.type === 'job_completed') out.push({ key: `e${e.seq}`, tick: e.tick, sym: '●', cls: 'ok', text: `Job completed: ${nm(d.jobId)}` });
    else if (e.type === 'job_blocked') out.push({ key: `e${e.seq}`, tick: e.tick, sym: '▲', cls: 'warn', text: `Job blocked: ${nm(d.jobId)}${Array.isArray(d.deps) && d.deps.length ? ` (waiting on ${d.deps.join(', ')})` : ''}` });
    else if (e.type === 'job_dropped') out.push({ key: `e${e.seq}`, tick: e.tick, sym: '■', cls: 'bad', text: `Job dropped: ${nm(d.jobId)}` });
    else if (e.type === 'evidence' && d.kind === 'maintenance_notice') out.push({ key: `e${e.seq}`, tick: e.tick, sym: '◇', cls: 'dim', text: `Maintenance: ${d.assetId} planned window started${typeof d.until === 'number' ? ` (until tick ${d.until})` : ''}` });
  }
  const snaps = [...byTick.values()].sort((x, y) => x.tick - y.tick);
  for (let i = 1; i < snaps.length; i++) {
    const a = snaps[i - 1]!.traffic ?? {}, b = snaps[i]!.traffic ?? {};
    const moved = Object.keys(b).filter((id) => a[id] !== undefined && b[id] !== a[id]);
    if (moved.length && snaps[i]!.tick === snaps[i - 1]!.tick + 1) {
      const big = [...moved].sort((x, y) => Math.abs(b[y]! - a[y]!) - Math.abs(b[x]! - a[x]!)).slice(0, 3).map((id) => `${id} ${a[id]}→${b[id]}`).join(', ');
      out.push({ key: `t${snaps[i]!.tick}`, tick: snaps[i]!.tick, sym: '≈', cls: 'dim', text: `Traffic changed on ${moved.length} asset${moved.length === 1 ? '' : 's'} (${big}${moved.length > 3 ? ', …' : ''})` });
    }
  }
  return out.sort((x, y) => y.tick - x.tick);
}

export function ActivityFeed({ run }: { run: RunView }) {
  const jobName = useMemo(() => new Map(run.org.jobs.map((j) => [j.id, j.name])), [run.org.jobs]);
  const wanted = useMemo(() => run.snapshotTicks.slice(-FEED_TICKS), [run.snapshotTicks]);
  const byTick = useSnapshots(run, wanted);
  const items = useMemo(() => feedItems(run, jobName, byTick), [run, jobName, byTick]);
  const completedNow = run.org.jobs.filter((j) => j.completed).length;
  const dueNow = run.org.jobs.filter((j) => j.due).length;
  const totalDone = run.metrics.jobs.completed;
  return (
    <section aria-labelledby="h-feed" className="panel wide">
      <h2 id="h-feed">Activity feed</h2>
      {!run.incidentStarted && run.status !== 'complete' && run.status !== 'stopped' && (
        <p className="normal-banner" role="status">● Normal operations — incident not started. Tick {run.tick}: {completedNow} job{completedNow === 1 ? '' : 's'} completed this tick ({dueNow} due); {totalDone} completed so far.</p>
      )}
      {run.incidentStarted && <p className="muted small" role="status">▲ Incident active. Tick {run.tick}: {completedNow} job{completedNow === 1 ? '' : 's'} completed this tick; {run.metrics.jobs.blocked} blocked and {run.metrics.jobs.dropped} dropped in total.</p>}
      <div className="tablewrap feed" tabIndex={0} aria-label="Activity feed, newest first">
        <table>
          <thead><tr><th>Tick</th><th>Activity</th></tr></thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={2} className="muted">No activity yet — press Step to advance the clock.</td></tr>}
            {items.slice(0, 150).map((it) => <tr key={it.key}><td>{it.tick}</td><td className={it.cls}><span aria-hidden="true">{it.sym}</span> {it.text}</td></tr>)}
          </tbody>
        </table>
      </div>
      {items.length > 150 && <p className="muted small">Showing newest 150 of {items.length} entries.</p>}
    </section>
  );
}

/* ---------------- Organization panel ---------------- */

const STATUS = {
  ok: { sym: '●', word: 'ok', cls: 'ok' },
  flag: { sym: '▲', word: 'flagged', cls: 'warn' },
  degraded: { sym: '■', word: 'degraded', cls: 'bad' },
} as const;

export function OrgPanel({ run, snapshot: snap, before: prev }: { run: RunView; snapshot: Snapshot | undefined; before: Snapshot | undefined }) {
  const { org } = run;
  const tick = snap?.tick;
  const graph = useMemo(() => new Map<string, GraphNode>(snap?.graph?.map((g) => [g.id, g])), [snap?.graph]);
  const [filter, setFilter] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [staffOpen, setStaffOpen] = useState<Record<string, boolean>>({});

  const assets = snap?.assets ?? [];
  const traffic = snap?.traffic ?? {};
  const maxTraffic = Math.max(1, ...Object.values(traffic));
  const f = filter.trim().toLowerCase();
  const shown = assets.filter((a) => !f || a.id.toLowerCase().includes(f) || a.label.toLowerCase().includes(f) || a.kind.toLowerCase().includes(f));
  const kinds = useMemo(() => {
    const m = new Map<string, typeof shown>();
    for (const a of shown) m.set(a.kind, [...(m.get(a.kind) ?? []), a]);
    return [...m.entries()].sort((x, y) => x[0].localeCompare(y[0]));
  }, [shown]);
  const large = assets.length > 30;
  const isOpen = (k: string) => (f ? true : open[k] ?? !large);
  const selNode = sel ? graph.get(sel) : undefined;
  const selAsset = sel ? assets.find((a) => a.id === sel) : undefined;
  const ownerName = (id: string) => org.staff.find((s) => s.id === id)?.name ?? id;
  const completed = new Set(run.events.filter((event) => event.tick === tick && event.type === 'job_completed').map((event) => event.data.jobId));
  const blocked = new Set(run.events.filter((event) => event.tick === tick && event.type === 'job_blocked').map((event) => event.data.jobId));
  const dueJobs = tick === undefined ? [] : org.jobs.map((job) => ({ ...job,
    due: tick >= job.offset && (tick - job.offset) % job.period === 0, completed: completed.has(job.id), blocked: blocked.has(job.id),
  })).filter((job) => job.due || job.completed || job.blocked);
  const shifts = new Set(snap?.staffOnShift);
  const label = (id: string) => assets.find((a) => a.id === id)?.label ?? id;

  return (
    <>
      <section aria-labelledby="h-org" className="panel wide">
        <h2 id="h-org">Organization <span className="muted small">— {org.name} · {org.kind} · {org.template} · hash <code>{org.orgHash.slice(0, 12)}</code></span></h2>
        <p className="small muted">{org.counts.departments} departments · {org.counts.staff} staff · {org.counts.assets} assets · {org.counts.jobs} jobs · {org.counts.edges} dependency edges</p>
        <div className="cols">
          <div>
            <h3>Departments and staff</h3>
            <div className="scroll" tabIndex={0} aria-label="Departments and staff">
              {org.departments.map((d) => {
                const staff = org.staff.filter((s) => s.deptId === d.id);
                const on = staff.filter((s) => shifts.has(s.id)).length;
                const exp = staffOpen[d.id] ?? org.departments.length <= 6;
                return (
                  <div key={d.id} className="grp">
                    <button type="button" className="link grphead" aria-expanded={exp} onClick={() => setStaffOpen({ ...staffOpen, [d.id]: !exp })}>{exp ? '▾' : '▸'} {d.name}</button>
                    <span className="muted small"> {staff.length} staff · {on} on shift</span>
                    {exp && (
                      <ul className="plain">
                        {staff.map((s) => (
                            <li key={s.id}>{s.name} <span className="muted small">{s.role} · {s.shift.end - s.shift.start >= 1_000_000 ? 'always on' : `ticks ${s.shift.start}–${s.shift.end}`}</span> {tick !== undefined && (shifts.has(s.id) ? <span className="tag live">● ON SHIFT</span> : <span className="tag rules">○ OFF SHIFT</span>)}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div>
            <h3>{tick === undefined ? 'Loading jobs…' : `Jobs at tick ${tick}`}</h3>
            <div className="scroll" tabIndex={0} aria-label="Jobs this tick">
              <table>
                <thead><tr><th>Job</th><th>Owner</th><th>Due</th><th>Done</th><th>Blocked</th></tr></thead>
                <tbody>
                  {dueJobs.length === 0 && <tr><td colSpan={5} className="muted">No jobs due this tick ({org.jobs.length} defined).</td></tr>}
                  {dueJobs.map((j) => (
                    <tr key={j.id}>
                      <th scope="row">{j.name}</th><td>{ownerName(j.ownerId)}</td>
                      <td>{j.due ? 'yes' : 'no'}</td>
                      <td className={j.completed ? 'ok' : 'dim'}>{j.completed ? '● yes' : '○ no'}</td>
                      <td className={j.blocked ? 'warn' : 'dim'}>{j.blocked ? '▲ yes' : '○ no'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="h-orga" className="panel wide">
        <h2 id="h-orga">Assets, traffic and dependencies</h2>
        <div className="row">
          <label className="inline">Filter assets <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="id, name or kind" /></label>
          <span className="muted small">{shown.length} of {assets.length} assets shown</span>
          {!f && large && <>
            <button type="button" onClick={() => setOpen(Object.fromEntries(kinds.map(([k]) => [k, true])))}>Expand all</button>
            <button type="button" onClick={() => setOpen(Object.fromEntries(kinds.map(([k]) => [k, false])))}>Collapse all</button>
          </>}
        </div>
        <div className="cols">
          <div className="scroll tall" tabIndex={0} aria-label="Assets grouped by kind">
            {kinds.length === 0 && <p className="muted">No assets match.</p>}
            {kinds.map(([kind, list]) => (
              <div key={kind} className="grp">
                <button type="button" className="link grphead" aria-expanded={isOpen(kind)} onClick={() => setOpen({ ...open, [kind]: !isOpen(kind) })}>{isOpen(kind) ? '▾' : '▸'} {kind} ({list.length})</button>
                {isOpen(kind) && (
                  <table className="assets">
                    <thead><tr><th>Asset</th><th>Status</th><th>Traffic</th></tr></thead>
                    <tbody>
                      {list.map((a) => {
                        const g = graph.get(a.id);
                        const st = STATUS[g?.status ?? 'ok'];
                        const t = traffic[a.id];
                        const p = prev?.traffic?.[a.id];
                        const delta = t !== undefined && p !== undefined ? t - p : null;
                        return (
                          <tr key={a.id} className={sel === a.id ? 'sel' : ''}>
                            <th scope="row"><button type="button" className="link" aria-pressed={sel === a.id} onClick={() => setSel(sel === a.id ? null : a.id)}>{a.label}</button> <span className="muted small">{a.id}</span></th>
                            <td className={st.cls}><span aria-hidden="true">{st.sym}</span> {st.word}</td>
                            <td>
                              {t === undefined ? '—' : <>
                                <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (t / maxTraffic) * 100)}%` }} /></span> {t}
                                {delta !== null && delta !== 0 && <span className={delta > 0 ? 'warn' : 'dim'}> {delta > 0 ? '▲ +' : '▼ '}{delta}</span>}
                              </>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
          <div className="trace" role="region" aria-label="Dependency trace" aria-live="polite">
            <h3>Dependency trace</h3>
            {!sel && <p className="muted">Select an asset name to see what it depends on and what depends on it.</p>}
            {sel && !selNode && <p className="muted">No graph data for {sel}.</p>}
            {selNode && selAsset && (
              <>
                <p><strong>{selAsset.label}</strong> <span className="muted small">{selAsset.id} · {selAsset.kind}</span></p>
                <p className={STATUS[selNode.status].cls}>{STATUS[selNode.status].sym} Effective status: {STATUS[selNode.status].word}</p>
                {selNode.status !== 'ok' && selNode.cause && <p className="warn">Cause: {selNode.cause === selNode.id ? 'this asset itself' : `${label(selNode.cause)} (${selNode.cause})`}</p>}
                <p className="small">Own state: integrity {selAsset.integrity}, availability {selAsset.availability}{[selAsset.restricted && 'restricted', selAsset.quarantined && 'quarantined', selAsset.suspended && 'suspended'].filter(Boolean).map((x) => ` · ${x}`).join('')}</p>
                <h4>Upstream — depends on ({selNode.upstream.length})</h4>
                <IdList ids={selNode.upstream} graph={graph} label={label} onPick={setSel} />
                <h4>Downstream — depended on by ({selNode.downstream.length})</h4>
                <IdList ids={selNode.downstream} graph={graph} label={label} onPick={setSel} />
              </>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

function IdList({ ids, graph, label, onPick }: { ids: string[]; graph: Map<string, GraphNode>; label: (id: string) => string; onPick: (id: string) => void }) {
  if (ids.length === 0) return <p className="muted small">None.</p>;
  return (
    <ul className="plain">
      {ids.slice(0, 40).map((id) => {
        const st = STATUS[graph.get(id)?.status ?? 'ok'];
        return <li key={id}><span className={st.cls} aria-hidden="true">{st.sym}</span> <button type="button" className="link" onClick={() => onPick(id)}>{label(id)}</button> <span className="muted small">{id} · {st.word}</span></li>;
      })}
      {ids.length > 40 && <li className="muted small">… and {ids.length - 40} more</li>}
    </ul>
  );
}
