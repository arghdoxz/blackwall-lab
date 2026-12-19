import { AssetInspector, EventDetail, SpectatorBrief, eventSummary, type EventFilter } from '../shared';
import { EvidenceChat } from '../EvidencePanels';
import { OperatorPanel } from '../OperatorPanel';
import { RoleInspector } from '../Harness';
import { OppositionPanel } from '../Opposition';
import { Icon, type IconName } from '../design/icons';
import type { Console } from '../useConsole';
import { Intelligence } from './Intelligence';

type Tab = Console['inspector'];
const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'asset', label: 'Asset', icon: 'service' },
  { id: 'chat', label: 'Evidence chat', icon: 'chat' },
  { id: 'roles', label: 'Roles', icon: 'roles' },
  { id: 'events', label: 'Events', icon: 'events' },
  { id: 'opposition', label: 'Opposition', icon: 'adversary' },
];

/** Operator right column: guardian intelligence on top, then asset / evidence / roles / events / opposition tabs. */
export function InspectorColumn({ c }: { c: Console }) {
  const { run, snapshot, before, tick, inspectTick, view, layout, visibleAsset: asset, inspector, setInspector } = c;
  if (!run) return <p className="muted pad">Choose a run in Setup.</p>;
  const tabs = TABS.filter((t) => t.id !== 'opposition' || view === 'observer');
  const active = tabs.some((t) => t.id === inspector) ? inspector : 'asset';
  return <div className="inspector-col">
    <Intelligence run={run} snapshot={snapshot} before={before} tick={tick} live={inspectTick === null} onInspect={c.inspect} />
    <div className="segments tabs" role="group" aria-label="Inspector panel">
      {tabs.map((t) => <button key={t.id} aria-pressed={active === t.id} onClick={() => setInspector(t.id)}><Icon name={t.icon} size={13} />{t.label}</button>)}
    </div>
    <div className="tab-body" aria-label="Inspector" role="region">
      {active === 'asset' && <>
        {layout === 'spectator' ? <SpectatorBrief run={run} snap={snapshot} assetId={asset} inspect={c.inspect} /> : <AssetInspector snap={snapshot} before={before} run={run} assetId={asset} select={c.setAssetId} />}
        {layout === 'operator' && inspectTick === null && view === 'defender' && <OperatorPanel key={`${run.id}/${asset ?? ''}`} run={run} assetId={asset} refresh={c.refresh} />}
      </>}
      {active === 'chat' && <EvidenceChat key={`${run.id}/${view}`} run={run} snapshot={snapshot} assetId={asset} onEvent={c.inspect} />}
      {active === 'roles' && <RoleInspector key={`${run.id}/${view}`} run={run} view={view} selectedTick={tick} />}
      {active === 'events' && <EventsTab c={c} />}
      {active === 'opposition' && (snapshot?.opposition ? <OppositionPanel opposition={snapshot.opposition} /> : <p className="muted">No opposition summary at this tick.</p>)}
    </div>
  </div>;
}

function EventsTab({ c }: { c: Console }) {
  const { run, events, filter, setFilter, setPage, selected, pageStart, sel } = c;
  if (!run) return null;
  return <div className="events-tab">
    <label className="inline-field">Timeline filter <select value={filter} onChange={(e) => { setFilter(e.target.value as EventFilter); setPage(0); }}>
      <option value="decisions">Decisions and verification</option><option value="work">Business activity</option><option value="evidence">Evidence</option><option value="all">All events</option>
    </select></label>
    <div className="tablewrap" tabIndex={0} aria-label="Timeline events">
      <table className="timeline">
        <thead><tr><th>Tick</th><th>Origin</th><th>Event / action</th><th>Target</th><th>Result</th><th>Latency</th></tr></thead>
        <tbody>
          {events.length === 0 && <tr><td colSpan={6} className="muted">No events yet.</td></tr>}
          {events.slice(pageStart, pageStart + 30).map((e) => {
            const s = eventSummary(e);
            return (
              <tr key={e.seq} className={selected === e.seq ? 'sel' : ''} data-event-type={e.type} data-event-tick={e.tick}>
                <td>{e.tick}</td><td>{e.origin ?? '—'}</td>
                <td><button className="link" onClick={() => c.inspect(e)} aria-pressed={selected === e.seq}>{s.action || s.result}</button></td>
                <td>{s.target || '—'}</td>
                <td className={s.cls}><span aria-hidden="true">{s.sym}</span> {s.result}{s.detail ? ` — ${s.detail}` : ''}</td>
                <td>{e.latencyMs !== undefined ? `${e.latencyMs} ms${e.attempts && e.attempts > 1 ? ` (${e.attempts} tries)` : ''}` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    {events.length > 30 && <div className="row timeline-pages"><button disabled={!pageStart} onClick={() => setPage(Math.floor(pageStart / 30) - 1)}>Newer events</button><span>{pageStart + 1}–{Math.min(pageStart + 30, events.length)} of {events.length}</span><button disabled={pageStart + 30 >= events.length} onClick={() => setPage(Math.floor(pageStart / 30) + 1)}>Older events</button></div>}
    {sel && <EventDetail event={sel} run={run} />}
  </div>;
}
