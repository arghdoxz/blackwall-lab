import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityFeed, OrgPanel, OrgPicker, type OrgPick } from './Org';
import { OppositionPanel, OppositionPicker } from './Opposition';
import { FixturePanel, SavesPanel } from './Saves';
import { useSnapshots } from './snapshots';
import { HarnessSetup, LessonPanel, ProviderSettings, RoleInspector, defaultHarness } from './Harness';
import { ASSET_STATUS, OperationsMap, assetStatus } from './OperationsMap';
import { AfterAction, EvidenceChat, eventAsset } from './EvidencePanels';
import { OperatorPanel } from './OperatorPanel';
import { api, ApiError, type ClockSettings, type CompareRow, type DefenderKind, type Lessons, type ListedRoute, type OppositionSelection, type ProviderTestResult, type RunView, type Snapshot, type Status, type TimelineEvent, type View } from './api';

const DEFENDERS: { value: DefenderKind; label: string }[] = [
  { value: 'none', label: 'None (no defender)' },
  { value: 'playbook', label: 'Playbook (fixed rules)' },
  { value: 'adaptive', label: 'Adaptive rules' },
  { value: 'model', label: 'Model (local provider)' },
  { value: 'specialists', label: 'Sequential specialists' },
  { value: 'multi-provider', label: 'Multi-provider specialists' },
  { value: 'hybrid', label: 'Hybrid rules and model' },
];
const DECISION_TYPES = new Set(['decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled', 'verification_passed', 'verification_failed', 'restore_completed', 'restore_failed', 'incident_begun', 'operator_hint', 'run_frozen']);
const SPEEDS = [0.5, 1, 2, 4] as const;
const CinematicView = lazy(() => import('./cinematic/CinematicView'));

class CinematicBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div><p className="panel" role="status">The 3D view could not load. The network map is active.</p>{this.props.fallback}</div>;
  }
}
type EventFilter = 'decisions' | 'work' | 'evidence' | 'all';

function matchesEvent(event: TimelineEvent, filter: EventFilter) {
  if (filter === 'all') return true;
  if (filter === 'decisions') return DECISION_TYPES.has(event.type);
  if (filter === 'work') return event.type.startsWith('job_');
  return event.type === 'evidence' || event.type.startsWith('opposition_') || event.type === 'stress_applied';
}

/** Health band with redundant cues: symbol + word + colour. */
function band(v: number): { cls: string; sym: string; word: string } {
  if (v >= 90) return { cls: 'ok', sym: '●', word: 'healthy' };
  if (v >= 60) return { cls: 'warn', sym: '▲', word: 'degraded' };
  return { cls: 'bad', sym: '■', word: 'harmed' };
}
const msg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

function eventSummary(e: TimelineEvent): { result: string; cls: string; sym: string; action: string; target: string; detail: string } {
  const d = e.data as Record<string, any>;
  switch (e.type) {
    case 'decision_accepted': return { result: 'accepted', cls: 'ok', sym: '✔', action: d.decision?.action ?? '', target: d.decision?.targetId ?? '', detail: d.decision?.explanation ?? '' };
    case 'decision_rejected': return { result: 'rejected', cls: 'bad', sym: '✖', action: '', target: '', detail: String(d.reason ?? '') };
    case 'missed_decision': return { result: 'missed', cls: 'warn', sym: '○', action: '', target: '', detail: `${d.code}: ${d.message ?? ''}` };
    case 'decision_cancelled': return { result: 'cancelled', cls: 'warn', sym: '○', action: '', target: '', detail: String(d.reason ?? '') };
    case 'verification_passed': return { result: 'verification passed', cls: 'ok', sym: '✔', action: d.action ?? '', target: d.targetId ?? '', detail: String(d.detail ?? '') };
    case 'verification_failed': return { result: 'verification failed', cls: 'bad', sym: '✖', action: d.action ?? '', target: d.targetId ?? '', detail: String(d.detail ?? '') };
    default: return { result: e.type.replace(/_/g, ' '), cls: 'dim', sym: '·', action: '', target: String(d.targetId ?? d.assetId ?? d.jobId ?? ''), detail: '' };
  }
}

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [seed, setSeed] = useState('42');
  const [defender, setDefender] = useState<DefenderKind>('playbook');
  const [useMock, setUseMock] = useState(false);
  const [view, setView] = useState<View>('defender');
  const [runId, setRunId] = useState<string | null>(null);
  const [loadedRun, setRun] = useState<RunView | null>(null);
  const run = loadedRun?.view === view && loadedRun.id === runId ? loadedRun : null;
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<ProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [compare, setCompare] = useState<CompareRow[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [assetId, setAssetId] = useState<string | null>(null);
  const [inspectTick, setInspectTick] = useState<number | null>(null);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [filter, setFilter] = useState<EventFilter>('decisions');
  const [page, setPage] = useState(0);
  const [layout, setLayout] = useState<'operator' | 'spectator'>(() => localStorage.getItem('blackwall-layout') === 'operator' ? 'operator' : 'spectator');
  const [display, setDisplay] = useState<'2d' | '3d'>(() => localStorage.getItem('blackwall-display') === '2d' ? '2d' : '3d');
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    const saved = localStorage.getItem('blackwall-theme');
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  });
  const [clock, setClock] = useState<ClockSettings['mode']>('turn');
  const [starting, setStarting] = useState(false);
  const [inspector, setInspector] = useState<'asset' | 'chat'>('asset');
  const [orgExpanded, setOrgExpanded] = useState(false);
  const [orgPick, setOrgPick] = useState<OrgPick>({ choice: { preset: 'first-contact' }, error: null });
  const [opposition, setOpposition] = useState<OppositionSelection>({ scenario: 'first-contact' });
  const [useHarness, setUseHarness] = useState(false);
  const [harness, setHarness] = useState(defaultHarness);
  const [routes, setRoutes] = useState<ListedRoute[]>([]);
  const [lessons, setLessons] = useState<Lessons>({ active: null, snapshots: [] });
  const advanced = ['specialists', 'multi-provider', 'hybrid'].includes(defender) || opposition.opponent === 'model';
  const modelSelected = defender === 'model' || advanced;
  const refreshRoutes = useCallback(async () => { setRoutes((await api.routes()).routes); }, []);
  const refreshLessons = useCallback(async () => { setLessons(await api.lessons()); }, []);
  const viewRef = useRef(view);
  const runIdRef = useRef(runId);
  const requestNumber = useRef(0);
  const initiallyPrepared = useRef(false);
  viewRef.current = view;
  runIdRef.current = runId;

  const refresh = useCallback(async () => {
    if (!runId) return;
    const requestedView = viewRef.current;
    const sequence = ++requestNumber.current;
    try {
      const next = await api.run(runId, requestedView);
      if (sequence !== requestNumber.current || viewRef.current !== requestedView || runIdRef.current !== runId) return;
      setRun(next);
    } catch (e) {
      if (sequence === requestNumber.current && viewRef.current === requestedView && runIdRef.current === runId) setErr(msg(e));
    }
  }, [runId]);
  const refreshCompare = useCallback(() => { api.compare().then((r) => setCompare(r.rows)).catch(() => undefined); }, []);

  useEffect(() => { api.status().then(setStatus).catch((e) => setErr(msg(e))); refreshCompare(); }, [refreshCompare]);
  useEffect(() => { void refreshRoutes().catch((error) => setErr(msg(error))); void refreshLessons().catch((error) => setErr(msg(error))); }, [refreshLessons, refreshRoutes]);
  useEffect(() => { void refresh(); }, [view, refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('blackwall-theme', theme);
  }, [theme]);
  useEffect(() => { localStorage.setItem('blackwall-layout', layout); }, [layout]);
  useEffect(() => { localStorage.setItem('blackwall-display', display); }, [display]);
  useEffect(() => {
    if (initiallyPrepared.current) return;
    initiallyPrepared.current = true;
    setStarting(true);
    void api.createRun(42, 'playbook', false, { preset: 'first-contact' }, undefined, undefined, { mode: 'turn', speed: 1 })
      .then(({ id }) => setRunId(id)).catch((error) => setErr(msg(error))).finally(() => setStarting(false));
  }, []);
  const busy = loadedRun?.id === runId && loadedRun.activity !== 'idle';
  useEffect(() => {
    if (!runId || !busy) return;
    const t = setInterval(() => { void refresh(); }, 400);
    return () => clearInterval(t);
  }, [runId, busy, refresh]);
  useEffect(() => { if (run && run.activity === 'idle') refreshCompare(); }, [run?.activity, run?.status, refreshCompare]);

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); setErr(null); } catch (e) { setErr(msg(e)); }
    await refresh();
  };
  const start = async () => {
    const s = Number(seed);
    if (!Number.isInteger(s) || s < 0 || s > 4294967295) return setErr('Seed must be a whole number from 0 to 4294967295.');
    if (orgPick.error || !orgPick.choice) return setErr(orgPick.error ?? 'Choose a valid organization.');
    setStarting(true);
    try {
      const r = await api.createRun(s, defender, useMock && modelSelected, orgPick.choice, opposition, useHarness || advanced ? harness : undefined, { mode: clock, speed: 1 });
      switchRun(r.id);
    } catch (e) { setErr(msg(e)); }
    finally { setStarting(false); }
  };
  const runTest = async () => {
    setTesting(true); setTest(null);
    try { setTest(await api.providerTest(useMock)); } catch (e) { setErr(msg(e)); }
    setTesting(false);
  };
  const switchRun = (id: string) => {
    setRunId(id); setSelected(null); setInspectTick(null); setReplayPlaying(false); setAssetId(null); setPage(0); setErr(null);
  };

  const finished = run ? run.status === 'complete' || run.status === 'stopped' : false;
  const can = {
    begin: !!run && !busy && !finished && !run.incidentStarted,
    step: !!run && !busy && !finished,
    runEnd: !!run && !busy && !finished,
    stop: !!run && !finished,
    retry: !!run && run.canRetry,
  };
  const latestTick = run?.snapshotTicks.at(-1) ?? 0;
  const tick = inspectTick ?? latestTick;
  const snapshots = useSnapshots(run, [Math.max(0, tick - 1), tick]);
  const snapshot = snapshots.get(tick);
  const before = snapshots.get(Math.max(0, tick - 1));
  const visibleAsset = snapshot?.assets.some((asset) => asset.id === assetId) ? assetId : null;
  const events = useMemo(() => run ? run.events.filter((event) => matchesEvent(event, filter)).toReversed() : [], [run, filter]);
  const pageStart = Math.min(page * 30, Math.max(0, Math.floor((events.length - 1) / 30) * 30));
  const sel = run && selected !== null ? run.events.find((e) => e.seq === selected) ?? null : null;
  const selectAsset = (id: string) => { setAssetId(current => current === id ? null : id); setInspector('asset'); };
  const map = run && <OperationsMap key={run.id} run={run} snapshot={snapshot} before={before} assetId={visibleAsset} theme={theme} onSelect={selectAsset} />;
  const scenarioLabel = run?.opposition?.label ?? 'First Contact';
  const inspect = (event: TimelineEvent) => {
    setSelected(event.seq);
    setInspectTick(event.tick);
    setReplayPlaying(false);
    const id = eventAsset(event);
    if (id) setAssetId(id);
    if (!matchesEvent(event, filter)) {
      setFilter('all');
      const index = run?.events.toReversed().findIndex((item) => item.seq === event.seq) ?? 0;
      setPage(Math.max(0, Math.floor(index / 30)));
    }
  };
  const scrub = (value: number | null) => { setInspectTick(value); setSelected(null); setReplayPlaying(false); };
  useEffect(() => {
    if (!replayPlaying) return;
    if (tick >= latestTick) { setReplayPlaying(false); return; }
    const timer = setTimeout(() => { setInspectTick(tick + 1); setSelected(null); }, 1000 / (run?.clock.speed ?? 1));
    return () => clearTimeout(timer);
  }, [tick, latestTick, replayPlaying, run?.clock.speed]);

  return (
    <div className={`app ${layout}`}>
      <header className="top">
        <div className="brand"><span className="brand-mark" aria-hidden="true">◈</span><div><h1>Blackwall Lab</h1><p className="sub">Offline simulation · {run?.org.name ?? 'First Contact'}</p></div></div>
        <nav aria-label="Console settings"><a href="#run-setup">Setup</a><a href="#run-files">Saves</a><a href="#provider-settings">Providers</a><label>Theme<select value={theme} onChange={(event) => setTheme(event.target.value as typeof theme)}><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option></select></label></nav>
      </header>
      {err && <div role="alert" className="banner bad">■ {err}</div>}

      <main className="grid">
        <section aria-labelledby="h-ctl" className="panel wide console-controls">
          <div className="control-heading"><h2 id="h-ctl">Run controls</h2><div role="group" aria-label="Layout" className="segments">
            <button aria-pressed={layout === 'operator'} onClick={() => setLayout('operator')}>Operator</button><button aria-pressed={layout === 'spectator'} onClick={() => setLayout('spectator')}>Spectator</button>
          </div></div>
          <div className="row" role="group" aria-label="Run controls">
            <button className="primary" onClick={() => void act(() => api.action(runId!, 'begin-incident'))} disabled={!can.begin || inspectTick !== null}>Begin incident</button>
            <button onClick={() => void act(() => api.action(runId!, 'step'))} disabled={!can.step || inspectTick !== null}>Step</button>
            {run?.activity === 'play' ? <button onClick={() => void act(() => api.action(runId!, 'pause'))} disabled={run.pausePending}>{run.pausePending ? 'Pausing…' : 'Pause'}</button>
              : <button onClick={() => { scrub(null); void act(() => api.action(runId!, 'play')); }} disabled={!can.runEnd}>{run?.tick ? 'Resume' : 'Play'}</button>}
            {run?.clock.mode === 'turn' && <button onClick={() => { scrub(null); void act(() => api.action(runId!, 'run-to-end')); }} disabled={!can.runEnd}>Run to end</button>}
            <button className="danger" onClick={() => void act(() => api.action(runId!, 'stop'))} disabled={!can.stop}>Emergency stop</button>
            {run?.canRetry && <button onClick={() => void act(() => api.action(runId!, 'retry'))} disabled={!can.retry || inspectTick !== null}>Retry decision</button>}
            {run && <label className="speed-label">Speed<select value={run.clock.speed} disabled={finished} onChange={(event) => void act(() => api.speed(run.id, Number(event.target.value) as ClockSettings['speed']))}>{SPEEDS.map((speed) => <option key={speed} value={speed}>{speed}×</option>)}</select></label>}
          </div>
          <div className="row status" aria-live="polite">
            {!run && <span className="muted">{starting ? 'Preparing First Contact…' : 'Choose a run in Setup.'}</span>}
            {run && <>
              <span data-testid="live-tick" data-tick={run.tick}>Tick {run.tick}/{run.episodeLength}</span>
              <span className="pill" data-testid="run-state" data-activity={run.activity} data-status={run.status}>{run.status === 'complete' ? '■ Complete' : run.status === 'stopped' ? '■ Frozen' : run.pausePending ? '❙❙ Finishing tick' : busy ? '▶ Running' : '❙❙ Paused'}</span>
              <span className={`pill ${run.incidentStarted ? 'wait' : 'normal'}`}>{run.incidentStarted ? '▲ Incident active' : '● Normal operations'}</span>
              <span className="muted">{run.clock.mode === 'turn' ? 'Turn mode' : 'Real time'} · Seed {run.seed}</span>
              {run.assisted && <span className="tag mock">Assisted</span>}
              <span>Origin: <strong>{run.originLabel}</strong> {run.source === 'mock' && <span className="tag mock">MOCK</span>}{run.source === 'live' && <span className="tag live">LIVE</span>}{run.source === 'imported' && <span className="tag mock">imported (unverified telemetry)</span>}</span>
              {run.lastLatencyMs !== null && <span>Last decision: {run.lastLatencyMs} ms</span>}
              {run.decisionInFlight && <span className="pill wait" role="status">⏳ waiting for model… {Math.floor(run.decisionElapsedMs / 1000)}s</span>}
            </>}
          </div>
          <div className="row">
            <div role="group" aria-label="Visibility" className="segments">
              <button aria-pressed={view === 'defender'} onClick={() => setView('defender')}>Defender view</button>
              <button aria-pressed={view === 'observer'} onClick={() => setView('observer')}>Observer view</button>
            </div>
            <div role="group" aria-label="Visualization" className="segments">
              <button aria-pressed={display === '2d'} onClick={() => setDisplay('2d')}>2D map</button>
              <button aria-pressed={display === '3d'} onClick={() => setDisplay('3d')}>3D terrarium</button>
            </div>
            {view === 'observer'
              ? <p className="observer-banner" role="note">◆ Observer — ground truth shown.{run && ` Scenario: ${scenarioLabel}.`}</p>
              : null}
            {run && layout === 'operator' && <label className="check small"><input type="checkbox" checked={run.inferenceUnavailable} disabled={busy || finished} onChange={(event) => void act(() => api.outage(run.id, event.target.checked))} /> Simulate inference outage</label>}
          </div>
          {run?.error && <p className="bad">Run error: {run.error}</p>}
        </section>

        {run && <section className="workspace wide" aria-label="Operations workspace" data-testid="workspace" data-run-id={run.id}>
          <div className="workstrip"><span><small>Completed</small><strong className="ok" data-testid="jobs-completed">{snapshot?.work.completed ?? '—'}</strong></span>
            <span><small>Blocked</small><strong className="warn">{snapshot?.work.blocked ?? '—'}</strong></span>
            <span><small>Dropped</small><strong className="bad">{snapshot?.work.dropped ?? '—'}</strong></span>
            <span><small>Actions left</small><strong>{snapshot?.budgetRemaining ?? '—'}</strong></span>
            <span className="inspected-tick"><small>{inspectTick === null ? 'Live tick' : 'Replay tick'}</small><strong>{tick}</strong></span></div>
          {display === '2d' ? map : <CinematicBoundary key={`${run.id}/${run.view}`} fallback={map}>
            <Suspense fallback={<section className="panel" aria-live="polite">Loading the 3D terrarium…</section>}>
              <CinematicView run={run} snapshot={snapshot} before={before} selected={visibleAsset} event={sel}
                live={inspectTick === null} animate={inspectTick === null || replayPlaying} theme={theme} onSelect={selectAsset} fallback={map} />
            </Suspense>
          </CinematicBoundary>}
          <aside className="panel workspace-inspector" aria-label="Inspector">
            <div className="segments" role="group" aria-label="Inspector panel"><button aria-pressed={inspector === 'asset'} onClick={() => setInspector('asset')}>Inspector</button><button aria-pressed={inspector === 'chat'} onClick={() => setInspector('chat')}>Evidence chat</button></div>
            {inspector === 'asset'
              ? <>{layout === 'spectator' ? <SpectatorBrief run={run} snap={snapshot} assetId={visibleAsset} inspect={inspect} /> : <AssetInspector snap={snapshot} before={before} run={run} assetId={visibleAsset} select={setAssetId} />}
                {layout === 'operator' && inspectTick === null && view === 'defender' && <OperatorPanel key={`${run.id}/${visibleAsset ?? ''}`} run={run} assetId={visibleAsset} refresh={refresh} />}</>
              : <EvidenceChat key={`${run.id}/${view}`} run={run} snapshot={snapshot} assetId={visibleAsset} onEvent={inspect} />}
          </aside>
          <div className="replay-bar panel" aria-label="Replay controls">
            <label>Review tick <input type="range" min={0} max={latestTick} value={tick} onChange={(event) => scrub(Number(event.target.value))} /></label>
            <button aria-label="Previous recorded tick" disabled={tick <= 0} onClick={() => scrub(tick - 1)}>‹</button>
            <button aria-label="Next recorded tick" disabled={tick >= latestTick} onClick={() => scrub(tick + 1)}>›</button>
            <button aria-pressed={replayPlaying} disabled={!latestTick} onClick={() => { if (replayPlaying) setReplayPlaying(false); else { setInspectTick(tick >= latestTick ? 0 : tick); setReplayPlaying(true); } }}>{replayPlaying ? 'Pause replay' : 'Play replay'}</button>
            <button disabled={inspectTick === null} onClick={() => scrub(null)}>Go to live tick</button>
            <a className="file-link" href="#run-files">Branch / export</a>
          </div>
        </section>}

        <details className="panel console-detail">
          <summary>Asset inventory and observations</summary>
          <section aria-labelledby="h-assets">
          <h2 id="h-assets">Assets {view === 'observer' && <span className="tag obs">OBSERVER</span>}</h2>
          {run ? <AssetList snap={snapshot} /> : <p className="muted">—</p>}
          {run && inspectTick === null && view === 'defender' && run.projection && (
            <div className="small">
              <p>Objective: {run.projection.objective}</p>
              <p>Budget: {run.projection.budget.remaining}/{run.projection.budget.total}</p>
              {run.projection.unresolvedIssues.length > 0 && <p>Unresolved: {run.projection.unresolvedIssues.map((i) => `${i.targetId} (${i.state}, ${i.trend})`).join('; ')}</p>}
              {run.projection.failedApproaches.length > 0 && <p className="warn">Failed approaches: {run.projection.failedApproaches.map((f) => `${f.action} ${f.targetId}`).join('; ')}</p>}
            </div>
          )}
          </section>
        </details>

        <section aria-labelledby="h-jobs" className="panel console-detail">
          <h2 id="h-jobs">Live run totals</h2>
          {run ? (
            <table><tbody>
              <tr><th scope="row">● Completed</th><td className="ok">{run.metrics.jobs.completed}</td></tr>
              <tr><th scope="row">▲ Blocked</th><td className="warn">{run.metrics.jobs.blocked}</td></tr>
              <tr><th scope="row">■ Dropped</th><td className="bad">{run.metrics.jobs.dropped}</td></tr>
              <tr><th scope="row">○ Pending</th><td>{run.metrics.jobs.pending}</td></tr>
            </tbody></table>
          ) : <p className="muted">—</p>}
          {run && <p className="small muted">Decisions: {run.metrics.decisions.accepted} accepted · {run.metrics.decisions.rejected} rejected · {run.metrics.decisions.missed} missed · {run.metrics.decisions.cancelled} cancelled. Verification: {run.metrics.verification.passed} passed / {run.metrics.verification.failed} failed.</p>}
        </section>

        <section aria-labelledby="h-time" className="panel wide console-timeline">
          <h2 id="h-time">Decision timeline</h2>
          <label>Timeline filter <select value={filter} onChange={(e) => { setFilter(e.target.value as EventFilter); setPage(0); }}>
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
                      <td><button className="link" onClick={() => inspect(e)} aria-pressed={selected === e.seq}>{s.action || s.result}</button></td>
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
          {sel && run && <EventDetail event={sel} run={run} />}
        </section>

        {run && <AfterAction run={run} snapshot={snapshot} assetId={visibleAsset} onEvent={inspect} />}
        <SavesPanel run={run} runId={runId} busy={busy} selectedTick={inspectTick} useMock={useMock} onSwitch={switchRun} />
        {run && <details className="panel wide console-detail" onToggle={(event) => setOrgExpanded(event.currentTarget.open)}><summary>Organization and live activity</summary>
          {orgExpanded && <><OrgPanel run={run} snapshot={snapshot} before={before} /><ActivityFeed run={run} /></>}
        </details>}
        {view === 'observer' && snapshot?.opposition && <OppositionPanel opposition={snapshot.opposition} />}
        {run && <RoleInspector key={`${run.id}/${view}`} run={run} view={view} selectedTick={tick} />}
        <section id="run-setup" aria-labelledby="h-setup" className="panel console-settings">
          <h2 id="h-setup">Run setup</h2>
          <OrgPicker disabled={busy} onChange={setOrgPick} />
          <OppositionPicker disabled={busy} selection={opposition} onChange={setOpposition} />
          <label>Seed <input inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} disabled={busy} /></label>
          <label>Defender
            <select id="setup-defender" value={defender} onChange={(e) => setDefender(e.target.value as DefenderKind)} disabled={busy}>
              {DEFENDERS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label>Clock mode<select id="setup-clock" value={clock} disabled={busy} onChange={(event) => setClock(event.target.value as ClockSettings['mode'])}><option value="turn">Turn mode</option><option value="real-time">Real time</option></select></label>
          <label className="check"><input id="setup-mock" type="checkbox" checked={useMock && modelSelected} onChange={(e) => setUseMock(e.target.checked)} disabled={busy || !modelSelected} /> Use mock provider <span className="tag mock">MOCK</span></label>
          <label className="check"><input type="checkbox" checked={useHarness || advanced} onChange={(e) => setUseHarness(e.target.checked)} disabled={busy || advanced} /> Configure visibility, memory, and routes</label>
          {(useHarness || advanced) && <HarnessSetup config={harness} change={setHarness} kind={defender} modelOpposition={opposition.opponent === 'model'} disabled={busy} routes={routes} lessons={lessons} />}
          <button className="primary" onClick={() => void start()} disabled={busy || starting}>Start new run</button>
        </section>

        <section id="provider-settings" aria-labelledby="h-prov" className="panel console-settings">
          <h2 id="h-prov">Provider</h2>
          <p className="muted small">
            {status?.provider.error ? status.provider.error : <>Configured: <code>{status?.provider.model}</code> at <code>{status?.provider.baseUrl}</code> ({status?.provider.source})</>}
          </p>
          <button onClick={() => void runTest()} disabled={testing}>{testing ? 'Testing… (may take a while)' : `Test provider${useMock ? ' (MOCK)' : ''}`}</button>
          {test && (
            <dl className={`result ${test.ok ? 'ok' : 'bad'}`} aria-live="polite">
              <dt>Result</dt><dd>{test.ok ? '✔ valid decision' : '✖ not usable'} <span className={`tag ${test.label === 'MOCK' ? 'mock' : 'live'}`}>{test.label}</span></dd>
              <dt>Reported model id</dt><dd>{test.reportedModel ?? '—'}</dd>
              <dt>Decision valid</dt><dd>{test.decisionValid ? 'yes' : 'no'}</dd>
              <dt>Latency</dt><dd>{test.latencyMs} ms (models list {test.modelsLatencyMs} ms)</dd>
              {test.usage && <><dt>Tokens</dt><dd>{test.usage.promptTokens ?? '?'} in / {test.usage.completionTokens ?? '?'} out</dd></>}
              {test.error && <><dt>Error</dt><dd>{test.error.code}: {test.error.message}</dd></>}
              {test.diagnostics.length > 0 && <><dt>Diagnostics</dt><dd><ul>{test.diagnostics.map((d, i) => <li key={i}>{d}</li>)}</ul></dd></>}
            </dl>
          )}
          <ProviderSettings routes={routes} refresh={refreshRoutes} />
          <LessonPanel run={run} learned={lessons} refresh={refreshLessons} />
        </section>

        <FixturePanel />

        <section aria-labelledby="h-cmp" className="panel wide">
          <h2 id="h-cmp">Compare — latest completed run per defender</h2>
          <table>
            <thead><tr><th>Defender</th><th>Source</th><th>Seed</th><th>Completed</th><th>Blocked</th><th>Dropped</th><th>Verified ✔/✖</th><th>Missed</th><th>First containment</th></tr></thead>
            <tbody>
              {compare.length === 0 && <tr><td colSpan={9} className="muted">No completed runs yet.</td></tr>}
              {compare.map((r) => (
                <tr key={r.defender}>
                  <td>{r.defender}</td>
                  <td><span className={`tag ${r.label === 'MOCK' ? 'mock' : r.label === 'live' ? 'live' : 'rules'}`}>{r.label === 'rules' ? 'RULES' : r.label.toUpperCase()}</span></td>
                  <td>{r.seed}</td><td>{r.metrics.jobs.completed}</td><td>{r.metrics.jobs.blocked}</td><td>{r.metrics.jobs.dropped}</td>
                  <td>{r.metrics.verification.passed}/{r.metrics.verification.failed}</td><td>{r.metrics.decisions.missed}</td><td>{r.metrics.firstContainmentTick ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </div>
  );
}

function AssetList({ snap }: { snap: Snapshot | undefined }) {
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

function AssetInspector({ snap, before, run, assetId, select }: {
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

function SpectatorBrief({ run, snap, assetId, inspect }: { run: RunView; snap: Snapshot | undefined; assetId: string | null; inspect: (event: TimelineEvent) => void }) {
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

function EventDetail({ event, run }: { event: TimelineEvent; run: RunView }) {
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
