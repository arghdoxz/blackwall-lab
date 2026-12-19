import './pages.css';
import { useEffect, useState, type ReactNode } from 'react';
import { OrgPicker } from '../Org';
import { OppositionPicker } from '../Opposition';
import { HarnessSetup } from '../Harness';
import { DEFENDERS } from '../shared';
import { GuardianGlyph } from '../design/GuardianGlyph';
import { api, type ClockSettings, type DefenderKind, type ScenarioOptions } from '../api';
import type { Console } from '../useConsole';

const title = (id: string) => id.replace(/[-_]/g, ' ').replace(/^./, (l) => l.toUpperCase());

const GROUPS: { name: string; blurb: string; items: { value: DefenderKind; label: string; text: string }[] }[] = [
  { name: 'Rule-driven', blurb: 'Deterministic. No model inference.', items: [
    { value: 'none', label: 'None', text: 'No defender acts. A baseline for comparison.' },
    { value: 'playbook', label: 'Playbook', text: 'Fixed rules applied in order.' },
  ] },
  { name: 'Adaptive', blurb: 'Rules that change approach after a failed attempt.', items: [
    { value: 'adaptive', label: 'Adaptive rules', text: 'Tries a different response when verification fails.' },
  ] },
  { name: 'Model-driven', blurb: 'Needs a model route, or the clearly labelled mock provider.', items: [
    { value: 'model', label: 'Model', text: 'One model decides each turn.' },
    { value: 'specialists', label: 'Specialists', text: 'Analyst and coordinator roles in sequence.' },
    { value: 'multi-provider', label: 'Multi-provider', text: 'Specialist roles on separate routes.' },
    { value: 'hybrid', label: 'Hybrid', text: 'Rules first, model for the rest.' },
  ] },
];
const MODEL_KINDS = new Set<DefenderKind>(['model', 'specialists', 'multi-provider', 'hybrid']);

function Stage({ n, name, lead, children, id }: { n: number; name: string; lead?: string; children: ReactNode; id?: string }) {
  return <section className="stage" aria-labelledby={`st-${n}`} {...(id ? { id } : {})}>
    <h2 id={`st-${n}`}><span className="stage-n" aria-hidden="true">{n}</span>{name}</h2>
    {lead && <p className="small muted stage-lead">{lead}</p>}
    {children}
  </section>;
}

export function SetupPage({ c }: { c: Console }) {
  const { busy, starting, opposition, setOpposition, setOrgPick, seed, setSeed, defender, setDefender, clock, setClock, useMock, setUseMock, modelSelected, advanced, useHarness, setUseHarness, harness, setHarness, routes, lessons, status, orgPick } = c;
  const [options, setOptions] = useState<ScenarioOptions | null>(null);
  useEffect(() => { let on = true; api.scenarios().then((o) => { if (on) setOptions(o); }).catch(() => undefined); return () => { on = false; }; }, []);
  const scenarios = options?.scenarios ?? [{ id: 'first-contact' }];
  const difficulties = options?.difficulties ?? [];
  const org = orgPick.choice;
  const orgText = !org ? 'Needs attention' : org.preset === 'first-contact' ? 'First Contact (curated)' : `Generated · ${org.template} · ${org.size} assets`;
  const defLabel = DEFENDERS.find((d) => d.value === defender)?.label ?? defender;
  const routeText = routes.length ? `${routes.length} model route${routes.length === 1 ? '' : 's'} configured` : 'No model route configured';
  const providerNote = status?.provider.error ? status.provider.error : routeText;
  const source = modelSelected ? (useMock ? 'MOCK' : 'Live model') : 'RULES';
  return <div className="page-scroll"><div className="page setup-page">
    <header className="page-head"><h1>Run setup</h1><p className="muted">Choose a synthetic organization, a fictional numerical opponent, a defender and a clock. Nothing here connects to a live service.</p></header>
    <div id="run-setup" className="setup-layout">
      <div className="setup-stages">
        <Stage n={1} name="Organization" lead="The synthetic company the guardian protects."><OrgPicker disabled={busy} onChange={setOrgPick} /></Stage>
        <Stage n={2} name="Scenario and difficulty" lead="Fictional numerical scenarios. Options come from this installation.">
          <div className="card-grid" role="group" aria-label="Scenario">
            {scenarios.map(({ id }) => <button key={id} type="button" disabled={busy} className={`card${opposition.scenario === id ? ' on' : ''}`} aria-pressed={opposition.scenario === id} onClick={() => setOpposition({ ...opposition, scenario: id })}>
              <strong>{id === 'first-contact' ? 'First Contact' : title(id)}</strong><span className="small muted">{id === 'first-contact' ? 'The curated introductory scenario.' : 'Alternative fictional scenario.'}</span></button>)}
          </div>
          <div className="chip-row" role="group" aria-label="Difficulty">
            <button type="button" disabled={busy} className={`chip${opposition.difficulty ? '' : ' on'}`} aria-pressed={!opposition.difficulty} onClick={() => { const { difficulty: _d, ...rest } = opposition; setOpposition(rest); }}>Scenario default</button>
            {difficulties.map((d) => <button key={d} type="button" disabled={busy} className={`chip${opposition.difficulty === d ? ' on' : ''}`} aria-pressed={opposition.difficulty === d} onClick={() => setOpposition({ ...opposition, difficulty: d })}>{title(d)}</button>)}
          </div>
        </Stage>
        <Stage n={3} name="Defender architecture" lead="Who decides how the guardian responds.">
          {GROUPS.map((g) => <div key={g.name} className="arch-group"><h3>{g.name} <span className="small muted">{g.blurb}</span></h3>
            <div className="card-grid" role="group" aria-label={g.name}>
              {g.items.map((it) => <button key={it.value} type="button" disabled={busy} className={`card${defender === it.value ? ' on' : ''}`} aria-pressed={defender === it.value} onClick={() => setDefender(it.value)}>
                <strong>{it.label}</strong><span className="small muted">{it.text}</span></button>)}
            </div></div>)}
          <div className="setup-fields">
            <label>Defender <select id="setup-defender" value={defender} onChange={(e) => setDefender(e.target.value as DefenderKind)} disabled={busy}>
              {DEFENDERS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select></label>
            <label className="check"><input id="setup-mock" type="checkbox" checked={useMock && modelSelected} onChange={(e) => setUseMock(e.target.checked)} disabled={busy || !modelSelected} /> Use mock provider <span className="tag mock">MOCK</span></label>
          </div>
          {MODEL_KINDS.has(defender) && <p className="small muted" role="status">Provider status: {providerNote}. A mock run is never reported as live inference.</p>}
        </Stage>
        <Stage n={4} name="Visibility and memory" lead="What the defender can see, and what it remembers between runs.">
          <label className="check"><input type="checkbox" checked={useHarness || advanced} onChange={(e) => setUseHarness(e.target.checked)} disabled={busy || advanced} /> Configure visibility, memory, and routes</label>
          {(useHarness || advanced) && <HarnessSetup config={harness} change={setHarness} kind={defender} modelOpposition={opposition.opponent === 'model'} disabled={busy} routes={routes} lessons={lessons} />}
        </Stage>
        <Stage n={5} name="Reproducibility" lead="The same seeds and clock reproduce the same run.">
          <div className="setup-fields">
            <label>Seed <input inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} disabled={busy} /></label>
            <label>Clock mode<select id="setup-clock" value={clock} disabled={busy} onChange={(e) => setClock(e.target.value as ClockSettings['mode'])}><option value="turn">Turn mode</option><option value="real-time">Real time</option></select></label>
          </div>
          <p className="small muted">The organization seed is set with a generated organization in step 1.</p>
        </Stage>
        <details className="stage advanced"><summary>6 · Advanced</summary>
          <OppositionPicker disabled={busy} selection={opposition} onChange={setOpposition} />
        </details>
      </div>
      <aside className="setup-rail" aria-label="Run summary">
        <div className="rail-glyph"><GuardianGlyph state="monitoring" size={72} /></div>
        <h2>Your run</h2>
        <dl className="rail-sum">
          <dt>Organization</dt><dd>{orgText}</dd>
          <dt>Scenario</dt><dd>{opposition.scenario === 'first-contact' ? 'First Contact' : title(opposition.scenario)}{opposition.difficulty ? ` · ${title(opposition.difficulty)}` : ''}</dd>
          <dt>Defender</dt><dd>{defLabel}</dd>
          <dt>Source</dt><dd><span className={`tag ${source === 'MOCK' ? 'mock' : source === 'RULES' ? 'rules' : 'live'}`}>{source}</span></dd>
          <dt>Seed · clock</dt><dd>{seed} · {clock === 'turn' ? 'turn' : 'real time'}</dd>
        </dl>
        {orgPick.error && <p className="bad small" role="alert">■ {orgPick.error}</p>}
        <button className="primary launch" onClick={() => void c.start()} disabled={busy || starting}>Start new run</button>
      </aside>
    </div>
  </div></div>;
}
