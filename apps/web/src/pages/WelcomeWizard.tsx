import './wizard.css';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type ProviderTestResult, type SetupMode, type SetupState } from '../api';
import { GuardianGlyph } from '../design/GuardianGlyph';
import { go, type Route } from '../shell/route';
import type { Console } from '../useConsole';

const DISMISS_KEY = 'blackwall-wizard-dismissed';
const STEPS = ['Welcome', 'Settings check', 'Choose mode', 'Finish'] as const;
let redirectChecked = false;

const dismissed = () => {
  try { return /[?&]nowizard\b/.test(location.search) || /[?&]nowizard\b/.test(location.hash) || localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
};
const errText = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Request failed');

/** Checks /api/setup once per page load; sends first-run users to #/welcome. A missing endpoint counts as completed. */
export function useFirstRunRedirect(route: Route) {
  useEffect(() => {
    if (redirectChecked) return;
    redirectChecked = true;
    if (route === 'welcome' || dismissed()) return;
    api.setupState().then((s) => { if (!s.completed && dismissed() === false) go('welcome'); }).catch(() => undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Desktop version label; renders nothing outside the desktop shell. */
export function DesktopVersion() {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => { void window.blackwallDesktop?.getInfo().then((i) => setV(i.version)).catch(() => undefined); }, []);
  return v ? <span className="small muted">Version {v}</span> : null;
}

export function WelcomeWizard({ c }: { c: Console }) {
  const [step, setStep] = useState(0);
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [mode, setMode] = useState<SetupMode>('demo');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [saved, setSaved] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [backup, setBackup] = useState<string | null>(null);
  const [repairErr, setRepairErr] = useState<string | null>(null);
  const [testing, setTesting] = useState<'live' | 'mock' | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [test, setTest] = useState<ProviderTestResult | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [finishErr, setFinishErr] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [version, setVersion] = useState<string | null>(null);

  const apply = (s: SetupState) => { setSetup(s); setBaseUrl(s.config.baseUrl); setModel(s.config.model); };
  useEffect(() => { api.setupState().then(apply).catch((e) => setLoadErr(errText(e))); }, []);
  useEffect(() => { void window.blackwallDesktop?.getInfo().then((i) => setVersion(i.version)).catch(() => undefined); }, []);
  useEffect(() => { heading.current?.focus(); }, [step]);
  useEffect(() => {
    if (!testing) { setElapsed(0); return; }
    const t = setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [testing]);

  const malformed = setup?.config.state === 'malformed';
  const localBlocked = malformed || !setup;

  const repair = async () => {
    setRepairErr(null);
    try { const r = await api.setupRepair(); apply(r.setup); setBackup(r.backup.split(/[\\/]/).pop() ?? r.backup); } catch (e) { setRepairErr(errText(e)); }
  };
  const save = async () => {
    setSaveErr(null); setSaved(false);
    try { apply(await api.setupProvider(baseUrl.trim(), model.trim())); setSaved(true); setTest(null); } catch (e) { setSaveErr(errText(e)); }
  };
  const runTest = async (mock: boolean) => {
    setTesting(mock ? 'mock' : 'live'); setTest(null); setTestErr(null);
    try { setTest(await api.providerTest(mock)); } catch (e) { setTestErr(errText(e)); }
    setTesting(null);
  };
  const finish = async (target?: Route) => {
    setFinishing(true); setFinishErr(null);
    try {
      await api.setupComplete(mode);
      try { localStorage.removeItem(DISMISS_KEY); } catch { /* ignore */ }
      go(target ?? (mode === 'cloud' ? 'providers' : 'sim'));
    } catch (e) { setFinishErr(errText(e)); setFinishing(false); }
  };
  const skip = () => { try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* ignore */ } go('sim'); };
  const next = () => setStep((s) => Math.min(STEPS.length - 1, s + 1));
  const back = () => setStep((s) => Math.max(0, s - 1));
  const modeLabel = mode === 'demo' ? 'Demo without inference' : mode === 'local' ? 'Local provider' : 'Optional cloud';

  return <div className="page-scroll"><div className="wizard">
    <header className="wiz-head">
      <GuardianGlyph state={step === 3 ? 'complete' : 'monitoring'} size={48} />
      <div><p className="wiz-kicker small muted">First-run setup · step {step + 1} of {STEPS.length}</p>
        <h1 ref={heading} tabIndex={-1}>{step === 0 ? 'Welcome to Blackwall Lab' : STEPS[step]}</h1></div>
      <button className="link wiz-skip" onClick={skip}>Skip for now</button>
    </header>
    <ol className="wiz-steps" aria-label="Setup progress">
      {STEPS.map((s, i) => <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : i === step ? 'now' : ''}>{s}</li>)}
    </ol>
    {loadErr && <p role="alert" className="banner bad">Setup information is unavailable ({loadErr}). You can skip setup and use demo mode.</p>}

    <section className="wiz-body" aria-labelledby="wiz-step-label">
      <span id="wiz-step-label" className="visually-hidden">{STEPS[step]}</span>
      {step === 0 && <>
        <p>Blackwall Lab is an <strong>offline numerical defence game</strong>. A guardian protects a fictional organisation from a fictional opposition. Nothing here touches real systems, files, networks or accounts.</p>
        <p>When a model is used, it only returns <strong>one validated JSON decision</strong> per turn. It has no shell, browser, network or file access, and scenario text is treated as untrusted data.</p>
        {version && <p className="small muted">Desktop app version {version}</p>}
      </>}

      {step === 1 && <>
        {!setup && !loadErr && <p className="muted">Checking settings…</p>}
        {setup && !malformed && <p className="wiz-ok" role="status"><span className="ok">✔</span> Settings look fine ({setup.config.state === 'default' ? 'built-in defaults, no local file yet' : `from ${setup.config.source} file`}).</p>}
        {malformed && <div className="wiz-warn" role="alert">
          <p><strong>Your provider settings file could not be read.</strong>{setup?.config.reason ? ` ${setup.config.reason}` : ''}</p>
          <p className="small muted">Repair keeps a backup copy of the broken file and restores a working default. Demo mode works without repair; local provider needs it.</p>
          <button onClick={() => void repair()}>Repair settings</button>
        </div>}
        <div aria-live="polite">
          {backup && <p className="ok">Repaired. The previous file was saved as <code>{backup}</code>.</p>}
          {repairErr && <p className="bad">{repairErr}</p>}
        </div>
      </>}

      {step === 2 && <>
        <div role="radiogroup" aria-label="Mode" className="wiz-cards">
          <label className={`wiz-card ${mode === 'demo' ? 'sel' : ''}`}>
            <input type="radio" name="mode" checked={mode === 'demo'} onChange={() => setMode('demo')} />
            <span><strong>Demo without inference</strong> <span className="tag prov-rules">RECOMMENDED</span><br />
              <span className="small muted">Rules and replay only; no model is called. No inference — never counted as a model run.</span></span>
          </label>
          <label className={`wiz-card ${mode === 'local' ? 'sel' : ''} ${localBlocked ? 'off' : ''}`}>
            <input type="radio" name="mode" checked={mode === 'local'} disabled={localBlocked} onChange={() => setMode('local')} />
            <span><strong>Local provider</strong><br />
              <span className="small muted">{malformed ? 'Repair your settings (previous step) to enable this.' : 'An OpenAI-compatible server on this computer (loopback only).'}</span></span>
          </label>
          <label className={`wiz-card ${mode === 'cloud' ? 'sel' : ''}`}>
            <input type="radio" name="mode" checked={mode === 'cloud'} onChange={() => setMode('cloud')} />
            <span><strong>Optional cloud</strong><br />
              <span className="small muted">Off by default. Keys stay in memory for this session only. Requires explicit consent and a synthetic-data preview before any request.</span></span>
          </label>
        </div>

        {mode === 'local' && !localBlocked && <div className="wiz-local">
          <div className="wiz-fields">
            <label>Base URL<input value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setSaved(false); }} spellCheck={false} inputMode="url" /></label>
            <label>Model<input value={model} onChange={(e) => { setModel(e.target.value); setSaved(false); }} spellCheck={false} /></label>
            <button onClick={() => void save()} disabled={!baseUrl.trim() || !model.trim()}>Save</button>
          </div>
          <div aria-live="polite">
            {saved && <p className="ok small">Saved.</p>}
            {saveErr && <p className="bad small">{saveErr}</p>}
          </div>
          <div className="wiz-tests">
            <button className="primary" onClick={() => void runTest(false)} disabled={!!testing}>{testing === 'live' ? 'Testing…' : 'Test provider'}</button>
            <button onClick={() => void runTest(true)} disabled={!!testing}>{testing === 'mock' ? 'Testing…' : 'Test with mock'} <span className="tag mock">MOCK</span></button>
            {testing && <span className="small muted" role="status">Working, {elapsed}s. This can take up to two minutes; you can continue without waiting.</span>}
          </div>
          <div aria-live="polite">
            {testErr && <p className="bad small">{testErr}</p>}
            {test && <dl className={`result ${test.ok ? 'ok' : 'bad'}`}>
              <dt>Result</dt><dd>{test.ok ? '✔ valid decision' : '✖ not usable'} <span className={`tag ${test.label === 'MOCK' ? 'mock' : 'live'}`}>{test.label}</span></dd>
              <dt>Reported model id</dt><dd>{test.reportedModel ?? '—'}</dd>
              <dt>Decision valid</dt><dd>{test.decisionValid ? 'yes' : 'no'}</dd>
              <dt>Latency</dt><dd>{test.latencyMs} ms (models list {test.modelsLatencyMs} ms)</dd>
              {test.error && <><dt>Error</dt><dd>{test.error.code}: {test.error.message}</dd></>}
              {test.diagnostics.length > 0 && <><dt>Diagnostics</dt><dd><ul>{test.diagnostics.map((d, i) => <li key={i}>{d}</li>)}</ul></dd></>}
            </dl>}
          </div>
        </div>}

        {mode === 'cloud' && <div className="wiz-cloud">
          <p className="small muted">Cloud routes are configured on the Providers page, where you preview exactly what would be sent (synthetic data only) and give consent. Nothing is sent until then.</p>
          <button onClick={() => void finish('providers')} disabled={finishing}>Open provider settings</button>
        </div>}
      </>}

      {step === 3 && <>
        <p>Ready. Mode: <strong>{modeLabel}</strong>.{mode === 'demo' && ' The first run is First Contact, seed 42, with no inference.'}{mode === 'local' && ' Local-model runs are labelled live only when a real provider answers; mock runs are always labelled MOCK.'}{mode === 'cloud' && ' You will land on Providers to configure consent.'}</p>
        <div aria-live="polite">{finishErr && <p role="alert" className="bad">{finishErr}</p>}</div>
        <button className="primary" onClick={() => void finish()} disabled={finishing}>{finishing ? 'Finishing…' : mode === 'cloud' ? 'Finish and open Providers' : 'Finish and start First Contact'}</button>
      </>}
    </section>

    <footer className="wiz-nav">
      <button onClick={back} disabled={step === 0}>Back</button>
      {step < STEPS.length - 1 && <button className="primary" onClick={next}>Next</button>}
    </footer>
  </div></div>;
}
