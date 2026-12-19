import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityFeed, OrgPanel, OrgPicker, type OrgPick } from './Org';
import { OppositionPanel, OppositionPicker } from './Opposition';
import { FixturePanel, SavesPanel } from './Saves';
import { useSnapshots } from './snapshots';
import { HarnessSetup, LessonPanel, ProviderSettings, RoleInspector, defaultHarness } from './Harness';
import { api, ApiError, type CompareRow, type DefenderKind, type Lessons, type ListedRoute, type OppositionSelection, type ProviderTestResult, type RunView, type Snapshot, type Status, type TimelineEvent, type View } from './api';

const DEFENDERS: { value: DefenderKind; label: string }[] = [
  { value: 'none', label: 'None (no defender)' },
  { value: 'playbook', label: 'Playbook (fixed rules)' },
  { value: 'adaptive', label: 'Adaptive rules' },
  { value: 'model', label: 'Model (local provider)' },
  { value: 'specialists', label: 'Sequential specialists' },
  { value: 'multi-provider', label: 'Multi-provider specialists' },
  { value: 'hybrid', label: 'Hybrid rules and model' },
];
const DECISION_TYPES = new Set(['decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled', 'verification_passed', 'verification_failed', 'restore_completed', 'restore_failed', 'incident_begun', 'run_frozen']);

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
  const [showAll, setShowAll] = useState(false);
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
  viewRef.current = view;
  runIdRef.current = runId;

  const refresh = useCallback(async () => {
    if (!runId) return;
    const requestedView = viewRef.current;
    try {
      const next = await api.run(runId, requestedView);
      if (viewRef.current !== requestedView || runIdRef.current !== runId) return;
      setRun(next);
      setErr(null);
    } catch (e) {
      if (viewRef.current === requestedView && runIdRef.current === runId) setErr(msg(e));
    }
  }, [runId]);
  const refreshCompare = useCallback(() => { api.compare().then((r) => setCompare(r.rows)).catch(() => undefined); }, []);

  useEffect(() => { api.status().then(setStatus).catch((e) => setErr(msg(e))); refreshCompare(); }, [refreshCompare]);
  useEffect(() => { void refreshRoutes().catch((error) => setErr(msg(error))); void refreshLessons().catch((error) => setErr(msg(error))); }, [refreshLessons, refreshRoutes]);
  useEffect(() => { void refresh(); }, [view, refresh]);
  const busy = loadedRun?.id === runId && loadedRun.activity !== 'idle';
  useEffect(() => {
    if (!runId || !busy) return;
    const t = setInterval(() => { void refresh(); }, 500);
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
    try {
      const r = await api.createRun(s, defender, useMock && modelSelected, orgPick.choice, opposition, useHarness || advanced ? harness : undefined);
      setRunId(r.id); setSelected(null); setErr(null);
    } catch (e) { setErr(msg(e)); }
  };
  const runTest = async () => {
    setTesting(true); setTest(null);
    try { setTest(await api.providerTest(useMock)); } catch (e) { setErr(msg(e)); }
    setTesting(false);
  };
  const switchRun = (id: string) => { setRunId(id); setSelected(null); setErr(null); };

  const finished = run ? run.status === 'complete' || run.status === 'stopped' : false;
  const can = {
    begin: !!run && !busy && !finished && !run.incidentStarted,
    step: !!run && !busy && !finished,
    runEnd: !!run && !busy && !finished,
    stop: !!run && !finished,
    retry: !!run && run.canRetry,
  };
  const events = run ? run.events.filter((e) => showAll || DECISION_TYPES.has(e.type)) : [];
  const sel = run && selected !== null ? run.events.find((e) => e.seq === selected) ?? null : null;
  const scenarioLabel = run?.opposition?.label ?? 'First Contact';

  return (
    <div className="app">
      <header className="top">
        <h1>Blackwall Lab</h1>
        <p className="sub">Offline numerical defence game · fictional, nothing real is touched · v{status?.version ?? '…'}</p>
      </header>
      {err && <div role="alert" className="banner bad">■ {err}</div>}

      <main className="grid">
        <section aria-labelledby="h-setup" className="panel">
          <h2 id="h-setup">Run setup</h2>
          <OrgPicker disabled={busy} onChange={setOrgPick} />
          <OppositionPicker disabled={busy} selection={opposition} onChange={setOpposition} />
          <label>Seed <input inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} disabled={busy} /></label>
          <label>Defender
            <select value={defender} onChange={(e) => setDefender(e.target.value as DefenderKind)} disabled={busy}>
              {DEFENDERS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={useMock && modelSelected} onChange={(e) => setUseMock(e.target.checked)} disabled={busy || !modelSelected} /> Use mock provider <span className="tag mock">MOCK</span></label>
          <label className="check"><input type="checkbox" checked={useHarness || advanced} onChange={(e) => setUseHarness(e.target.checked)} disabled={busy || advanced} /> Configure visibility, memory, and routes</label>
          {(useHarness || advanced) && <HarnessSetup config={harness} change={setHarness} kind={defender} modelOpposition={opposition.opponent === 'model'} disabled={busy} routes={routes} lessons={lessons} />}
        </section>

        <section aria-labelledby="h-prov" className="panel">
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

        <section aria-labelledby="h-ctl" className="panel wide">
          <h2 id="h-ctl">Controls</h2>
          <div className="row" role="group" aria-label="Run controls">
            <button onClick={() => void start()} disabled={busy}>Start (new run)</button>
            <button onClick={() => void act(() => api.action(runId!, 'begin-incident'))} disabled={!can.begin}>Begin incident</button>
            <button onClick={() => void act(() => api.action(runId!, 'step'))} disabled={!can.step}>Step</button>
            <button onClick={() => void act(() => api.action(runId!, 'run-to-end'))} disabled={!can.runEnd}>Run to end</button>
            <button className="danger" onClick={() => void act(() => api.action(runId!, 'stop'))} disabled={!can.stop}>Stop</button>
            <button onClick={() => void act(() => api.action(runId!, 'retry'))} disabled={!can.retry}>Retry decision</button>
          </div>
          <div className="row status" aria-live="polite">
            {!run && <span className="muted">No run yet. Press Start.</span>}
            {run && <>
              <span>Run <code>{run.id}</code></span>
              <span>Tick {run.tick}/{run.episodeLength}</span>
              <span className="pill">{run.status === 'complete' ? '■ complete' : run.status === 'stopped' ? '■ stopped (frozen)' : busy ? '▶ running' : '❙❙ ready'}</span>
              <span className="pill">{run.incidentStarted ? '▲ incident active' : '● normal operations'}</span>
              <span>Origin: <strong>{run.originLabel}</strong> {run.source === 'mock' && <span className="tag mock">MOCK</span>}{run.source === 'live' && <span className="tag live">LIVE</span>}{run.source === 'imported' && <span className="tag mock">imported (unverified telemetry)</span>}</span>
              {run.lastLatencyMs !== null && <span>Last decision: {run.lastLatencyMs} ms</span>}
              {run.decisionInFlight && <span className="pill wait" role="status">⏳ waiting for model… {Math.floor(run.decisionElapsedMs / 1000)}s</span>}
            </>}
          </div>
          <div className="row">
            <fieldset className="toggle">
              <legend>Visibility</legend>
              <label><input type="radio" name="view" checked={view === 'defender'} onChange={() => setView('defender')} /> Defender view</label>
              <label><input type="radio" name="view" checked={view === 'observer'} onChange={() => setView('observer')} /> Observer view</label>
            </fieldset>
            {view === 'observer'
              ? <p className="observer-banner" role="note">◆ Observer — ground truth shown.{run && ` Scenario: ${scenarioLabel}.`}</p>
              : <p className="muted small">Defender view shows observed operations. Open the role inspector for model inputs.</p>}
          </div>
          {run?.error && <p className="bad">Run error: {run.error}</p>}
        </section>

        {run && <ActivityFeed run={run} />}
        {view === 'observer' && run?.opposition && <OppositionPanel opposition={run.opposition} />}
        {run?.harness && <RoleInspector key={run.id} run={run} view={view} selectedTick={sel?.tick} />}
        {run && <OrgPanel run={run} />}

        <section aria-labelledby="h-assets" className="panel">
          <h2 id="h-assets">Assets {view === 'observer' && <span className="tag obs">OBSERVER</span>}</h2>
          {run ? <AssetList snap={run.snapshots[run.snapshots.length - 1]} /> : <p className="muted">—</p>}
          {run && view === 'defender' && run.projection && (
            <div className="small">
              <p>Objective: {run.projection.objective}</p>
              <p>Budget: {run.projection.budget.remaining}/{run.projection.budget.total}</p>
              {run.projection.unresolvedIssues.length > 0 && <p>Unresolved: {run.projection.unresolvedIssues.map((i) => `${i.targetId} (${i.state}, ${i.trend})`).join('; ')}</p>}
              {run.projection.failedApproaches.length > 0 && <p className="warn">Failed approaches: {run.projection.failedApproaches.map((f) => `${f.action} ${f.targetId}`).join('; ')}</p>}
            </div>
          )}
        </section>

        <section aria-labelledby="h-jobs" className="panel">
          <h2 id="h-jobs">Job counts</h2>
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

        <section aria-labelledby="h-time" className="panel wide">
          <h2 id="h-time">Decision timeline</h2>
          <label className="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show every event (ticks, jobs, evidence)</label>
          <div className="tablewrap" tabIndex={0} aria-label="Timeline events">
            <table className="timeline">
              <thead><tr><th>Tick</th><th>Origin</th><th>Event / action</th><th>Target</th><th>Result</th><th>Latency</th></tr></thead>
              <tbody>
                {events.length === 0 && <tr><td colSpan={6} className="muted">No events yet.</td></tr>}
                {events.map((e) => {
                  const s = eventSummary(e);
                  return (
                    <tr key={e.seq} className={selected === e.seq ? 'sel' : ''}>
                      <td>{e.tick}</td><td>{e.origin ?? '—'}</td>
                      <td><button className="link" onClick={() => setSelected(e.seq)} aria-pressed={selected === e.seq}>{s.action || s.result}</button></td>
                      <td>{s.target || '—'}</td>
                      <td className={s.cls}><span aria-hidden="true">{s.sym}</span> {s.result}{s.detail ? ` — ${s.detail}` : ''}</td>
                      <td>{e.latencyMs !== undefined ? `${e.latencyMs} ms${e.attempts && e.attempts > 1 ? ` (${e.attempts} tries)` : ''}` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {sel && run && <EventDetail event={sel} run={run} />}
        </section>

        <SavesPanel run={run} runId={runId} busy={busy} selectedTick={sel ? sel.tick : null} useMock={useMock} onSwitch={switchRun} />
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
  return (
    <table className="assets">
      <thead><tr><th>Asset</th><th>Integrity</th><th>Availability</th><th>Status</th></tr></thead>
      <tbody>
        {snap.assets.map((a) => {
          const worst = Math.min(a.integrity, a.availability);
          const b = band(worst);
          const flags = [a.restricted && 'restricted', a.quarantined && 'quarantined', a.suspended && 'suspended'].filter(Boolean).join(', ');
          return (
            <tr key={a.id}>
              <th scope="row">{a.label} <span className="muted small">{a.id}</span></th>
              <td className={band(a.integrity).cls}>{band(a.integrity).sym} {a.integrity}</td>
              <td className={band(a.availability).cls}>{band(a.availability).sym} {a.availability}</td>
              <td className={b.cls}>{b.word}{flags ? ` · ${flags}` : ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function EventDetail({ event, run }: { event: TimelineEvent; run: RunView }) {
  const wanted = useMemo(() => [Math.max(0, event.tick - 1), event.tick], [event.tick]);
  const byTick = useSnapshots(run, wanted);
  const before = byTick.get(Math.max(0, event.tick - 1));
  const after = byTick.get(event.tick);
  const changes: string[] = [];
  if (before && after) {
    for (const a of after.assets) {
      const b = before.assets.find((x) => x.id === a.id);
      if (!b) continue;
      const parts: string[] = [];
      if (a.integrity !== b.integrity) parts.push(`integrity ${b.integrity} → ${a.integrity}`);
      if (a.availability !== b.availability) parts.push(`availability ${b.availability} → ${a.availability}`);
      for (const f of ['restricted', 'quarantined', 'suspended'] as const) if (a[f] !== b[f]) parts.push(`${f} ${b[f]} → ${a[f]}`);
      if (parts.length) changes.push(`${a.label}: ${parts.join(', ')}`);
    }
  }
  const s = eventSummary(event);
  return (
    <div className="detail" role="region" aria-label="Event detail">
      <h3>Tick {event.tick}: {s.action ? `${s.action} ` : ''}{s.result}</h3>
      <p className="small muted">Before = end of tick {Math.max(0, event.tick - 1)}; after = end of tick {event.tick} (includes the world advancing and any decision applied during that tick).</p>
      {changes.length ? <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p>No asset changes between these snapshots.</p>}
      {before && after && <p className="small">Jobs: completed {before.work.completed} → {after.work.completed}, blocked {before.work.blocked} → {after.work.blocked}, dropped {before.work.dropped} → {after.work.dropped}. Budget left {before.budgetRemaining} → {after.budgetRemaining}.</p>}
      <pre>{JSON.stringify(event.data, null, 2)}</pre>
    </div>
  );
}
