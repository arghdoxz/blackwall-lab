import { useEffect } from 'react';
import { api } from '../api';
import { Icon, type IconName } from '../design/icons';
import { DECISION_TYPES } from '../shared';
import type { Console } from '../useConsole';
import { ProvidersPage, ResearchPage, ResultsPage, SavesPage, SettingsPage, SetupPage } from './pages';
import { runProvenance } from './provenance';
import { SimulationPage } from './SimulationPage';
import { useRoute, type Route } from './route';
import { WelcomeWizard, useFirstRunRedirect } from '../pages/WelcomeWizard';
import './shell.css';

const NAV: { route: Route; label: string; icon: IconName }[] = [
  { route: 'sim', label: 'Simulation', icon: 'simulation' },
  { route: 'setup', label: 'Setup', icon: 'setup' },
  { route: 'results', label: 'Results', icon: 'results' },
  { route: 'research', label: 'Research', icon: 'research' },
  { route: 'saves', label: 'Saves', icon: 'saves' },
  { route: 'providers', label: 'Providers', icon: 'providers' },
  { route: 'settings', label: 'Settings', icon: 'settings' },
];

const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable);
};

/** Keyboard: Space play/pause, comma/period step ticks, brackets step events, 1/2 switch mode. Ignored while typing. */
function useShortcuts(c: Console, route: Route) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || typing(e.target)) return;
      if (e.key === '1') { c.setLayout('operator'); return; }
      if (e.key === '2') { c.setLayout('spectator'); return; }
      if (route !== 'sim' || !c.run) return;
      const run = c.run;
      const interactive = (e.target as HTMLElement | null)?.closest('button, a, summary, [role=separator]');
      if (e.key === ' ' && !interactive) {
        e.preventDefault();
        if (run.activity === 'play') void c.act(() => api.action(run.id, 'pause'));
        else if (c.can.runEnd) { c.scrub(null); void c.act(() => api.action(run.id, 'play')); }
      } else if (e.key === ',') c.scrub(Math.max(0, c.tick - 1));
      else if (e.key === '.') c.scrub(Math.min(c.latestTick, c.tick + 1));
      else if (e.key === '[' || e.key === ']') {
        const list = run.events.filter((ev) => DECISION_TYPES.has(ev.type) || ev.type === 'evidence');
        const current = c.sel?.seq ?? run.events.findLast((ev) => ev.tick <= c.tick)?.seq ?? -1;
        const next = e.key === ']' ? list.find((ev) => ev.seq > current) : list.findLast((ev) => ev.seq < current);
        if (next) c.inspect(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
}

export function AppShell({ c }: { c: Console }) {
  const route = useRoute();
  useShortcuts(c, route);
  useFirstRunRedirect(route);
  const { run, layout, setLayout, view, setView, theme, setTheme, inspectTick, latestTick, tick, err, can } = c;
  const prov = runProvenance(run);
  const replay = inspectTick !== null;
  return <div className={`app ${layout}`} data-route={route}>
    <header className="top">
      <a className="brand" href="#/sim" aria-label="Blackwall Lab, simulation"><span className="brand-mark" aria-hidden="true"><Icon name="shield" size={18} /></span><span className="brand-name">Blackwall Lab</span></a>
      <div className="run-id" title="Run identity">{run ? <><strong>{run.org.name}</strong><span className="mono muted">seed {run.seed}</span></> : <span className="muted">{c.starting ? 'Preparing…' : 'No run'}</span>}</div>
      <div role="group" aria-label="Visibility" className="segments scope">
        <button aria-pressed={view === 'defender'} onClick={() => setView('defender')} title="Defender scope: observed state only"><Icon name="shield" size={13} />Defender view</button>
        <button aria-pressed={view === 'observer'} onClick={() => setView('observer')} title="Observer scope: ground truth, research only"><Icon name="eye" size={13} />Observer view</button>
      </div>
      <span className={`prov prov-${prov.kind}`} title={prov.hint} data-testid="provenance">{prov.label}</span>
      <span className={`mode-chip ${replay ? 'is-replay' : 'is-live'}`} data-testid="mode-chip" role="status">
        <Icon name={replay ? 'replay' : 'live'} size={13} />{replay ? `REPLAY · tick ${tick} of ${latestTick}` : `LIVE · tick ${run?.tick ?? 0}`}
      </span>
      <span className="grow" />
      <nav aria-label="Appearance" className="theme-nav">
        <label><span className="visually-hidden">Theme</span><select aria-label="Theme" value={theme} onChange={(event) => setTheme(event.target.value as typeof theme)}><option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option></select></label>
      </nav>
      <div role="group" aria-label="Layout" className="segments mode">
        <button aria-pressed={layout === 'operator'} onClick={() => setLayout('operator')} title="Operator (1)">Operator</button>
        <button aria-pressed={layout === 'spectator'} onClick={() => setLayout('spectator')} title="Spectator (2)">Spectator</button>
      </div>
      <button className="danger stop" onClick={() => void c.act(() => api.action(c.runId!, 'stop'))} disabled={!can.stop}><Icon name="stop" size={15} />Emergency stop</button>
    </header>
    {err && <div role="alert" className="banner bad toast">■ {err}</div>}
    <nav className="rail" aria-label="Primary">
      {NAV.map((item) => <a key={item.route} href={`#/${item.route}`} aria-current={route === item.route ? 'page' : undefined} title={item.label}><Icon name={item.icon} size={20} /><span>{item.label}</span></a>)}
    </nav>
    <main className="main">
      <SimulationPage c={c} active={route === 'sim'} />
      <div hidden={route !== 'setup'} className="page-keep"><SetupPage c={c} /></div>
      {route === 'results' && <ResultsPage c={c} />}
      {route === 'research' && <ResearchPage />}
      {route === 'saves' && <SavesPage c={c} />}
      {route === 'providers' && <ProvidersPage c={c} />}
      {route === 'settings' && <SettingsPage c={c} />}
      {route === 'welcome' && <WelcomeWizard c={c} />}
    </main>
  </div>;
}
