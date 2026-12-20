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
import { DesktopVersion } from '../pages/WelcomeWizard';

function Page({ title, lead, children, wide }: { title: string; lead?: string; children: ReactNode; wide?: boolean }) {
  return <div className="page-scroll"><div className={`page${wide ? ' wide-page' : ''}`}>
    <header className="page-head"><h1>{title}</h1>{lead && <p className="muted">{lead}</p>}</header>
    {children}
  </div></div>;
}

export { SetupPage } from '../pages/SetupPage';
export { ResultsPage } from '../pages/ResultsPage';
export { ResearchPage } from '../pages/ResearchPage';

export function SavesPage({ c }: { c: Console }) {
  return <Page title="Saves" lead="Save, load, branch from a recorded tick, export and import run records." wide>
    <SavesPanel run={c.run} runId={c.runId} busy={c.busy} selectedTick={c.inspectTick} useMock={c.useMock} onSwitch={(id, sandbox) => { c.switchRun(id, sandbox); go('sim'); }} />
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
    <section className="panel" aria-labelledby="h-wiz">
      <h2 id="h-wiz">Setup wizard</h2>
      <p className="small muted">Re-run the first-run guide to check settings, pick demo or a local provider, and test it.</p>
      <div className="row"><button onClick={() => go('welcome')}>Run setup wizard again</button>
        {window.blackwallDesktop && <><button onClick={() => void window.blackwallDesktop?.openDataFolder()}>Open data folder</button><DesktopVersion /></>}</div>
    </section>
    <FixturePanel />
    <div className="about"><GuardianGlyph state="monitoring" size={40} /><p className="small muted">Blackwall Lab is an offline defensive research simulation. All adversarial behaviour is a fictional numerical game.</p></div>
  </Page>;
}
