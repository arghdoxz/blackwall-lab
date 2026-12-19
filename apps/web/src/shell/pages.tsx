import type { ReactNode } from 'react';
import { OrgPanel, ActivityFeed, OrgPicker } from '../Org';
import { OppositionPanel, OppositionPicker } from '../Opposition';
import { FixturePanel, SavesPanel } from '../Saves';
import { HarnessSetup, LessonPanel, ProviderSettings } from '../Harness';
import { AfterAction } from '../EvidencePanels';
import { AssetList, DEFENDERS } from '../shared';
import { GuardianGlyph } from '../design/GuardianGlyph';
import type { ClockSettings, DefenderKind } from '../api';
import type { Console } from '../useConsole';
import { go } from './route';

function Page({ title, lead, children, wide }: { title: string; lead?: string; children: ReactNode; wide?: boolean }) {
  return <div className="page-scroll"><div className={`page${wide ? ' wide-page' : ''}`}>
    <header className="page-head"><h1>{title}</h1>{lead && <p className="muted">{lead}</p>}</header>
    {children}
  </div></div>;
}

export function SetupPage({ c }: { c: Console }) {
  const { busy, starting, opposition, setOpposition, setOrgPick, seed, setSeed, defender, setDefender, clock, setClock, useMock, setUseMock, modelSelected, advanced, useHarness, setUseHarness, harness, setHarness, routes, lessons } = c;
  return <Page title="Run setup" lead="Choose a synthetic organization, a fictional numerical opponent, a defender and a clock. Nothing here connects to a live service.">
    <section id="run-setup" aria-labelledby="h-setup" className="panel console-settings setup">
      <h2 id="h-setup" className="visually-hidden">Run setup</h2>
      <div className="setup-grid">
        <div className="setup-col">
          <OrgPicker disabled={busy} onChange={setOrgPick} />
          <OppositionPicker disabled={busy} selection={opposition} onChange={setOpposition} />
        </div>
        <div className="setup-col">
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
          <div className="setup-actions"><button className="primary" onClick={() => void c.start()} disabled={busy || starting}>Start new run</button></div>
        </div>
      </div>
    </section>
  </Page>;
}

export function ResultsPage({ c }: { c: Console }) {
  const { run, snapshot, before, view, compare, inspectTick, visibleAsset, inspect, orgExpanded, setOrgExpanded } = c;
  if (!run) return <Page title="Results"><p className="muted">No run yet. Start one in Setup.</p></Page>;
  return <Page title="Results" lead={`${run.org.name} · seed ${run.seed} · ${run.originLabel}`} wide>
    <section aria-labelledby="h-jobs" className="panel results-totals">
      <h2 id="h-jobs">Run totals</h2>
      <div className="totals">
        <span><small>Completed</small><strong className="ok">{run.metrics.jobs.completed}</strong></span>
        <span><small>Blocked</small><strong className="warn">{run.metrics.jobs.blocked}</strong></span>
        <span><small>Dropped</small><strong className="bad">{run.metrics.jobs.dropped}</strong></span>
        <span><small>Pending</small><strong>{run.metrics.jobs.pending}</strong></span>
      </div>
      <p className="small muted">Decisions: {run.metrics.decisions.accepted} accepted · {run.metrics.decisions.rejected} rejected · {run.metrics.decisions.missed} missed · {run.metrics.decisions.cancelled} cancelled. Verification: {run.metrics.verification.passed} passed / {run.metrics.verification.failed} failed.</p>
    </section>
    <AfterAction run={run} snapshot={snapshot} assetId={visibleAsset} onEvent={(e) => { inspect(e); go('sim'); }} />
    <details className="panel console-detail">
      <summary>Asset inventory and observations</summary>
      <section aria-labelledby="h-assets">
        <h2 id="h-assets">Assets {view === 'observer' && <span className="tag obs">OBSERVER</span>}</h2>
        <AssetList snap={snapshot} />
        {inspectTick === null && view === 'defender' && run.projection && (
          <div className="small">
            <p>Objective: {run.projection.objective}</p>
            <p>Budget: {run.projection.budget.remaining}/{run.projection.budget.total}</p>
            {run.projection.unresolvedIssues.length > 0 && <p>Unresolved: {run.projection.unresolvedIssues.map((i) => `${i.targetId} (${i.state}, ${i.trend})`).join('; ')}</p>}
            {run.projection.failedApproaches.length > 0 && <p className="warn">Failed approaches: {run.projection.failedApproaches.map((f) => `${f.action} ${f.targetId}`).join('; ')}</p>}
          </div>
        )}
      </section>
    </details>
    <details className="panel console-detail" onToggle={(event) => setOrgExpanded(event.currentTarget.open)}><summary>Organization and live activity</summary>
      {orgExpanded && <><OrgPanel run={run} snapshot={snapshot} before={before} /><ActivityFeed run={run} /></>}
    </details>
    {view === 'observer' && snapshot?.opposition && <OppositionPanel opposition={snapshot.opposition} />}
    <section aria-labelledby="h-cmp" className="panel">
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
  </Page>;
}

export function SavesPage({ c }: { c: Console }) {
  return <Page title="Saves" lead="Save, load, branch from a recorded tick, export and import run records." wide>
    <SavesPanel run={c.run} runId={c.runId} busy={c.busy} selectedTick={c.inspectTick} useMock={c.useMock} onSwitch={(id) => { c.switchRun(id); go('sim'); }} />
  </Page>;
}

export function ProvidersPage({ c }: { c: Console }) {
  const { status, test, testing, useMock, routes, refreshRoutes, run, lessons, refreshLessons } = c;
  return <Page title="Providers" lead="Model routes are optional. Rules and mock runs never count as live inference.">
    <section id="provider-settings" aria-labelledby="h-prov" className="panel console-settings">
      <h2 id="h-prov">Provider</h2>
      <p className="muted small">
        {status?.provider.error ? status.provider.error : <>Configured: <code>{status?.provider.model}</code> at <code>{status?.provider.baseUrl}</code> ({status?.provider.source})</>}
      </p>
      <button onClick={() => void c.runTest()} disabled={testing}>{testing ? 'Testing… (may take a while)' : `Test provider${useMock ? ' (MOCK)' : ''}`}</button>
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
  </Page>;
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play or pause'], [', and .', 'Previous / next recorded tick'], ['[ and ]', 'Previous / next event'], ['1 / 2', 'Operator / Spectator'],
];

export function SettingsPage({ c }: { c: Console }) {
  return <Page title="Settings" lead="Appearance and keyboard. Preferences are stored in this browser only.">
    <section className="panel" aria-labelledby="h-look">
      <h2 id="h-look">Appearance</h2>
      <label>Theme<select value={c.theme} onChange={(event) => c.setTheme(event.target.value as typeof c.theme)}><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option></select></label>
      <label>Default view<select value={c.display} onChange={(event) => c.setDisplay(event.target.value as typeof c.display)}><option value="2d">2D map</option><option value="3d">3D terrarium</option></select></label>
      <p className="small muted">Graphics quality, frame-rate limit and motion are in the 3D view's settings menu. The system reduced-motion preference is always honoured.</p>
    </section>
    <section className="panel" aria-labelledby="h-keys">
      <h2 id="h-keys">Keyboard</h2>
      <dl className="keys">{SHORTCUTS.map(([k, d]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{d}</dd></div>)}</dl>
    </section>
    <FixturePanel />
    <div className="about"><GuardianGlyph state="monitoring" size={40} /><p className="small muted">Blackwall Lab is an offline defensive research simulation. All adversarial behaviour is a fictional numerical game.</p></div>
  </Page>;
}
