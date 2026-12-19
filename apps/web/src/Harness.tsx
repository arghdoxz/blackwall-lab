import { useEffect, useRef, useState } from 'react';
import { api, type DefenderKind, type HarnessConfig, type Lessons, type ListedRoute, type RoleAudit, type RoleReport, type RoutePreview, type RouteSettings, type RunView, type View } from './api';

export const defaultHarness: HarnessConfig = { visibility: 'sensors', memory: 'cold', routes: {}, maxRequests: 160, maxTokens: 500_000, maxSpendMicros: 0 };
const description = (error: unknown) => error instanceof Error ? error.message : String(error);
const json = (value: unknown) => JSON.stringify(value, null, 2);

export function HarnessSetup({ config, change, kind, modelOpposition, disabled, routes, lessons }: {
  config: HarnessConfig; change: (config: HarnessConfig) => void; kind: DefenderKind; modelOpposition: boolean; disabled: boolean; routes: ListedRoute[]; lessons: Lessons;
}) {
  const roles = kind === 'specialists' || kind === 'multi-provider' ? ['analyst', 'coordinator'] as const : kind === 'model' || kind === 'hybrid' ? ['defender'] as const : [];
  return <fieldset className="orgpick" disabled={disabled}>
    <legend>Defender harness</legend>
    <label>Model visibility <select value={config.visibility} onChange={(event) => {
      const visibility = event.target.value as HarnessConfig['visibility'];
      if (visibility === 'current' || (visibility === 'debug' && config.memory === 'learning')) {
        const { snapshot: _snapshot, ...rest } = config;
        change({ ...rest, visibility, memory: 'cold' });
      } else change({ ...config, visibility });
    }}>
      <option value="sensors">Sensors with memory</option><option value="current">Current observations only</option>
      <option value="investigation">Investigation</option><option value="debug">Omniscient debug (local, unranked)</option>
    </select></label>
    <label>Memory <select disabled={config.visibility === 'current'} value={config.memory} onChange={(event) => {
      const { snapshot: _snapshot, ...rest } = config;
      const memory = event.target.value as HarnessConfig['memory'];
      change({ ...rest, memory, ...(memory === 'frozen' && lessons.active ? { snapshot: lessons.active } : {}) });
    }}>
      <option value="cold">Cold start</option><option value="frozen" disabled={!lessons.active}>Frozen active snapshot</option>
      <option value="learning" disabled={config.visibility === 'debug'}>Lesson proposals (unranked)</option><option value="ablation">Memory ablation</option>
    </select></label>
    {config.snapshot && <p className="small">Snapshot <code>{config.snapshot}</code></p>}
    {[...roles, ...(modelOpposition ? ['opposition' as const] : [])].map((role) => <label key={role}>{role} route <select value={config.routes[role] ?? 'basalt'} onChange={(event) => change({ ...config, routes: { ...config.routes, [role]: event.target.value } })}>
      <option value="basalt">Basalt</option>
      {routes.map((route) => <option key={route.id} value={route.id}>{route.id} · {route.model}</option>)}
    </select></label>)}
    <label>Request ceiling <input className="narrow" type="number" min={1} max={5000} value={config.maxRequests} onChange={(event) => change({ ...config, maxRequests: Number(event.target.value) })} /></label>
    <label>Token ceiling <input type="number" min={256} max={10_000_000} value={config.maxTokens} onChange={(event) => change({ ...config, maxTokens: Number(event.target.value) })} /></label>
    <label>Spend ceiling (USD millionths) <input type="number" min={0} max={1_000_000_000} value={config.maxSpendMicros} onChange={(event) => change({ ...config, maxSpendMicros: Number(event.target.value) })} /></label>
  </fieldset>;
}

export function ProviderSettings({ routes, refresh }: { routes: ListedRoute[]; refresh: () => Promise<void> }) {
  const [kind, kindChange] = useState<RouteSettings['kind']>('compatible');
  const [preview, setPreview] = useState<RoutePreview | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const credential = useRef<HTMLInputElement>(null);
  async function act(fn: () => Promise<void>) {
    setBusy(true); setError(null); setStatus(null);
    try { await fn(); } catch (e) { setError(description(e)); } finally { setBusy(false); }
  }
  return <details className="detail">
    <summary>Session provider settings</summary>
    <form onChange={() => { setPreview(null); setConsent(false); }} onSubmit={(event) => {
      event.preventDefault();
      const body = new FormData(event.currentTarget);
      const number = (name: string) => Number(body.get(name));
      void act(async () => {
        const result = await api.previewRoute({ kind, id: body.get('id'), model: body.get('model'),
          ...(kind === 'compatible' ? { baseUrl: body.get('endpoint'), compatibleOutputLimit: body.get('outputLimit') } : {}),
          timeoutMs: number('timeout'), maxOutputTokens: number('output'), requestsPerMinute: number('rate'),
          inputMicrosPerMillion: number('inputPrice'), outputMicrosPerMillion: number('outputPrice'),
        });
        setPreview(result); setConsent(false);
      });
    }}>
      <label>Provider <select value={kind} onChange={(event) => kindChange(event.target.value as RouteSettings['kind'])}>
        <option value="compatible">OpenAI-compatible</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
      </select></label>
      <label>Route ID <input name="id" required pattern="[a-z0-9][a-z0-9\-]{0,39}" /></label>
      <label>Model ID <input name="model" required maxLength={120} /></label>
      {kind === 'compatible' && <>
        <label>Endpoint <input name="endpoint" type="url" placeholder="http://127.0.0.1:8080/v1" required /></label>
        <label>Output limit field <select name="outputLimit"><option>max_tokens</option><option>max_completion_tokens</option></select></label>
      </>}
      <label>Timeout (ms) <input name="timeout" type="number" min={50} max={120000} defaultValue={30000} required /></label>
      <label>Max output tokens <input name="output" type="number" min={32} max={4096} defaultValue={200} required /></label>
      <label>Requests per minute <input name="rate" type="number" min={1} max={600} defaultValue={60} required /></label>
      <label>Input price (millionths USD per million tokens) <input name="inputPrice" type="number" min={0} max={1000000000} required /></label>
      <label>Output price (millionths USD per million tokens) <input name="outputPrice" type="number" min={0} max={1000000000} required /></label>
      <button disabled={busy}>Preview route</button>
    </form>
    {preview && <div className="detail">
      <p>{preview.remote ? 'Remote inference' : 'Local inference'} at <code>{preview.destination}</code></p>
      <details><summary>Preview synthetic data</summary><pre>{json(preview.sample)}</pre></details>
      <label>Session API key <input ref={credential} type="password" autoComplete="off" /></label>
      {preview.remote && <label className="check"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> Allow this destination to receive synthetic model inputs and bill inference for configured runs</label>}
      <button disabled={busy || (preview.remote && !consent)} onClick={() => void act(async () => {
        const key = credential.current?.value ?? '';
        if (credential.current) credential.current.value = '';
        const route = await api.activateRoute(preview.previewId, consent, key);
        await refresh(); setPreview(null); setConsent(false); setStatus(`${route.id} is active for this session.`);
      })}>Activate route</button>
    </div>}
    {routes.map((route) => <div className="row" key={route.id}>
      <span><strong>{route.id}</strong> · {route.model} · {route.remote ? 'Remote' : 'Local'}</span>
      {!route.remote && <button disabled={busy} onClick={() => void act(async () => {
        const tested = await api.testRoute(route.id);
        setStatus(tested.ok ? `${route.id} returned a valid decision.` : tested.roles?.[0]?.reason ?? 'Provider test failed.');
      })}>Test</button>}
      <button disabled={busy} onClick={() => void act(async () => { await api.removeRoute(route.id); await refresh(); })}>Remove</button>
    </div>)}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="bad">{error}</p>}
  </details>;
}

function RoleEntry({ audit }: { audit: RoleAudit }) {
  return <details className="detail">
    <summary>{audit.role} · {audit.provider} · {audit.source ?? 'source unavailable'} · {audit.status} · {audit.latencyMs} ms</summary>
    {audit.model && <p>Reported model <code>{audit.model}</code></p>}
    {audit.usage && <p>{audit.usage.promptTokens ?? '—'} input and {audit.usage.completionTokens ?? '—'} output tokens</p>}
    {audit.reason && <p className="warn">{audit.reason}</p>}
    {audit.input != null && <details><summary>Role input</summary><pre>{json(audit.input)}</pre></details>}
    {audit.output && <pre aria-label="Role choice">{json(audit.output)}</pre>}
  </details>;
}

export function RoleInspector({ run, view, selectedTick }: { run: RunView; view: View; selectedTick: number | undefined }) {
  const [tick, setTick] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; data?: RoleReport; error?: string } | null>(null);
  const offered = tick ?? selectedTick ?? run.decisions.at(-1)?.tick ?? run.tick;
  const key = `${run.id}/${offered}/${view}`;
  useEffect(() => {
    let alive = true;
    api.roles(run.id, offered, view).then((data) => { if (alive) setLoaded({ key, data }); }).catch((e) => { if (alive) setLoaded({ key, error: description(e) }); });
    return () => { alive = false; };
  }, [key, offered, run.id, run.status, run.tick, run.activity, view]);
  const result = loaded?.key === key ? loaded : undefined;
  return <section className="panel wide" aria-labelledby="h-roles">
    <h2 id="h-roles">Role inspector</h2>
    <label>Decision tick <input type="number" min={0} max={run.tick} value={offered} onChange={(event) => setTick(Math.max(0, Math.min(run.tick, Number(event.target.value))))} /></label>
    {tick !== null && <button onClick={() => setTick(null)}>Follow timeline</button>}
    {result?.error && <p role="alert">{result.error}</p>}
    {result?.data?.decisions.map((decision, index) => <div key={`${decision.origin}/${index}`}>
      <p>{decision.status} · {decision.origin}{decision.reason ? ` · ${decision.reason}` : ''}</p>
      {decision.roles?.map((audit) => <RoleEntry key={audit.role} audit={audit} />)}
      {!decision.roles?.length && <>
        {decision.sanitizedRequest != null && <details><summary>Sanitized request</summary><pre>{json(decision.sanitizedRequest)}</pre></details>}
        {decision.sanitizedResponse != null && <details><summary>Sanitized response</summary><pre>{json(decision.sanitizedResponse)}</pre></details>}
        {decision.candidate != null && <details><summary>Recorded decision</summary><pre>{json(decision.candidate)}</pre></details>}
      </>}
    </div>)}
    {result?.data?.opposition?.map((decision) => <div key={decision.actorId}>
      <p>{decision.actorId} · {decision.result.status}</p>
      {decision.audit && <RoleEntry audit={decision.audit} />}
    </div>)}
    {result?.data?.transitions.flatMap((transition) => transition.effects).filter((effect, index, all) => all.findIndex((item) => item.seq === effect.seq) === index).map((effect) => <p key={effect.seq}>Tick {effect.tick} · {effect.type.replaceAll('_', ' ')} · {String(effect.data.detail ?? '')}</p>)}
    {result?.data?.effects?.map((play) => <p key={`${play.actorId}/${play.cardId}/${play.zoneId}`}>{play.actorId} played {play.cardId} at {play.zoneId} · {play.reward === null ? 'Outcome pending' : `Reward ${play.reward}`}</p>)}
    {result?.data?.refusals?.map((refusal) => <p key={refusal.seq}>Vetoed · {String(refusal.data.actorId)} · {String(refusal.data.reason)}</p>)}
    {result?.data && !result.data.decisions.length && !result.data.opposition?.length && !result.data.effects?.length && <p className="muted">No role decisions at tick {offered} in this view.</p>}
  </section>;
}

export function LessonPanel({ run, learned, refresh }: { run: RunView | null; learned: Lessons; refresh: () => Promise<void> }) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'restrict' | 'suspend' | 'quarantine'>('restrict');
  const [counter, setCounter] = useState<'integrity' | 'availability'>('integrity');
  const [prefer, setPrefer] = useState<'inspect' | 'quarantine' | 'release' | 'suspend'>('release');
  async function exec(fn: () => Promise<string>) {
    setBusy(true);
    try { setMessage(await fn()); } catch (e) { setMessage(description(e)); } finally { setBusy(false); }
  }
  return <details className="detail">
    <summary>Lesson experiments</summary>
    <div className="row">
      <label>Failed action <select value={failed} onChange={(event) => setFailed(event.target.value as typeof failed)}><option>restrict</option><option>quarantine</option><option>suspend</option></select></label>
      <label>Observed counter <select value={counter} onChange={(event) => setCounter(event.target.value as typeof counter)}><option>integrity</option><option>availability</option></select></label>
      <label>Preferred action <select value={prefer} onChange={(event) => setPrefer(event.target.value as typeof prefer)}><option>suspend</option><option>quarantine</option><option>inspect</option><option>release</option></select></label>
      <button disabled={busy || failed === prefer} onClick={() => void exec(async () => {
        const snapshot = await api.validateLesson({ failed, counter, prefer }); await refresh(); return snapshot.passed ? 'Lesson passed validation.' : 'Lesson did not pass validation.';
      })}>Validate on training seeds</button>
    </div>
    {run?.harness?.memory === 'learning' && run.status === 'complete' && <button disabled={busy} onClick={() => void exec(async () => {
      const { proposals } = await api.propose(run.id);
      const next = proposals[0];
      if (!next) return 'No eligible proposals from this run.';
      setFailed(next.failed); setCounter(next.counter); setPrefer(next.prefer);
      return 'A proposal from a verified outcome is ready for validation.';
    })}>Use episode proposal</button>}
    {message && <p role="status">{message}</p>}
    {learned.snapshots.map((snapshot) => <div className="row" key={snapshot.id}>
      <span>{snapshot.lesson.failed} → {snapshot.lesson.prefer} · {snapshot.passed ? 'Passed' : 'Failed'}{learned.active === snapshot.id && ' · Active'}</span>
      <details><summary>Training results</summary><pre>{json(snapshot.trials)}</pre></details>
      {snapshot.passed && learned.active !== snapshot.id && <button disabled={busy} onClick={() => void exec(async () => {
        await api.promoteLesson(snapshot.id); await refresh(); return 'Snapshot promoted.';
      })}>Make active</button>}
    </div>)}
  </details>;
}
