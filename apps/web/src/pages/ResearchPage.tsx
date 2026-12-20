import './research.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { benchApi, type BenchArmStats, type BenchCreate, type BenchExperiment, type BenchPairing, type BenchPresets, type BenchReportView } from '../api';
import { msg } from '../shared';
// Chart builders are pure string functions shared with the HTML report; they escape every label themselves (escapeXml), and the
// page only ever feeds them numbers and ids from the report JSON.
import { historyChart, pairedDiffChart, scoreStripChart } from '../../../../packages/core/src/charts';

const POLL_MS = 1500;

const STATUS: Record<string, { glyph: string; label: string; tone: string }> = {
  created: { glyph: '○', label: 'Created', tone: 'dim' },
  running: { glyph: '▶', label: 'Running', tone: 'ok' },
  paused: { glyph: '❚❚', label: 'Paused', tone: 'warn' },
  stopped: { glyph: '■', label: 'Stopped', tone: 'warn' },
  budget_exhausted: { glyph: '▲', label: 'Budget used up', tone: 'warn' },
  complete: { glyph: '✔', label: 'Complete', tone: 'ok' },
  failed: { glyph: '✖', label: 'Failed', tone: 'bad' },
  interrupted: { glyph: '◇', label: 'Interrupted', tone: 'warn' },
};
/** The stored status of an experiment that is "running" but has no live runner is shown as interrupted. */
const effectiveStatus = (e: BenchExperiment): string => (e.status === 'running' && !e.active ? 'interrupted' : e.status);

export function StatusChip({ status }: { status: string }) {
  const s = STATUS[status] ?? { glyph: '?', label: status, tone: 'dim' };
  return <span className={`rs-chip ${s.tone}`} data-status={status}><span aria-hidden="true">{s.glyph}</span> {s.label}</span>;
}

const f1 = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : n.toFixed(1));
const sgn = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}`);
const dur = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 120_000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`);
const num = (n: number) => n.toLocaleString('en-US');

export function ResearchPage() {
  const [presets, setPresets] = useState<BenchPresets | null>(null);
  const [list, setList] = useState<BenchExperiment[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ experiment: BenchExperiment; report: BenchReportView } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const refresh = useCallback(async () => {
    try {
      const { experiments } = await benchApi.list();
      setList(experiments);
      const id = selectedRef.current;
      if (id) {
        const d = await benchApi.get(id);
        if (selectedRef.current === id) setDetail(d);
      }
    } catch (e) { setErr(msg(e)); }
  }, []);

  useEffect(() => {
    void benchApi.presets().then(setPresets).catch((e: unknown) => setErr(msg(e)));
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    setDetail((d) => (d?.experiment.id === selected ? d : null));
    void refresh();
  }, [selected, refresh]);

  const running = list.some((e) => e.active !== null) || (detail ? detail.experiment.active !== null : false);
  useEffect(() => {
    if (!running) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) await refresh();
      if (!stopped) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [running, refresh]);

  const act = async (fn: () => Promise<unknown>) => {
    setActing(true);
    setErr(null);
    try { await fn(); } catch (e) { setErr(msg(e)); } finally { setActing(false); await refresh(); }
  };

  return <div className="page-scroll"><div className="page wide-page research-page" data-testid="research-page">
    <header className="page-head">
      <h1>Research</h1>
      <p className="muted">Run repeatable experiments over a fictional numerical game and compare defenders by score. Nothing starts until you press a button here.</p>
    </header>
    {err && <div role="alert" className="banner bad rs-err">■ {err}</div>}
    <div className="rs-layout">
      <div className="rs-side">
        <ExperimentList list={list} selected={selected} onSelect={setSelected} />
        <NewExperiment presets={presets} busy={acting} onCreate={(body) => act(async () => { const e = await benchApi.create(body); setSelected(e.id); })} />
      </div>
      <div className="rs-main">
        {!selected && <p className="muted rs-empty">Select an experiment, or create one with the <b>trial</b> preset (two seeds, three rules defenders) to see how the bench works.</p>}
        {selected && !detail && <p className="muted" role="status">Loading experiment…</p>}
        {detail && <Detail d={detail} busy={acting} act={act} />}
      </div>
    </div>
  </div></div>;
}

function ExperimentList({ list, selected, onSelect }: { list: BenchExperiment[]; selected: string | null; onSelect: (id: string) => void }) {
  return <section className="rs-panel" aria-labelledby="rs-h-list">
    <h2 id="rs-h-list">Experiments <span className="muted small">({list.length})</span></h2>
    {list.length === 0 ? <p className="muted small">None yet.</p> : <div className="rs-tablewrap"><table className="rs-table" data-testid="experiment-list">
      <thead><tr><th scope="col">Name</th><th scope="col">Preset</th><th scope="col">Status</th><th scope="col" className="num">Done</th><th scope="col" className="num">Invalid</th><th scope="col">Created</th></tr></thead>
      <tbody>{list.map((e) => <tr key={e.id} className={e.id === selected ? 'sel' : undefined} data-experiment={e.id}>
        <th scope="row"><button type="button" className="link" aria-current={e.id === selected ? 'true' : undefined} onClick={() => onSelect(e.id)}>{e.name}</button>{e.mock && <> <span className="tag mock">MOCK</span></>}</th>
        <td>{e.preset}</td><td><StatusChip status={effectiveStatus(e)} /></td>
        <td className="num mono">{e.done}/{e.total}</td><td className="num mono">{e.counts.invalid ?? 0}</td><td className="mono small">{e.createdAt.slice(0, 16).replace('T', ' ')}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

interface Form { preset: string; name: string; scenario: string; arms: string[]; devFrom: string; devTo: string; heldFrom: string; heldTo: string; maxRequests: string; maxTokens: string; maxMinutes: string; mock: boolean; outage: boolean }
const MODEL_ARMS = ['model', 'specialists', 'hybrid'];

function formFor(p: BenchPresets | null, preset: string): Form {
  const info = p?.presets.find((x) => x.preset === preset);
  const b = p?.defaults.budgets;
  return {
    preset, name: '', scenario: '', arms: info?.arms ?? ['none', 'playbook', 'adaptive'],
    devFrom: info?.dev[0]?.toString() ?? '', devTo: info?.dev[1]?.toString() ?? '', heldFrom: info?.heldout[0]?.toString() ?? '', heldTo: info?.heldout[1]?.toString() ?? '',
    maxRequests: String(b?.maxRequests ?? 200000), maxTokens: String(b?.maxTokens ?? 100000000), maxMinutes: String(Math.round((b?.maxWallMs ?? 21_600_000) / 60_000)),
    mock: false, outage: false,
  };
}

function NewExperiment({ presets, busy, onCreate }: { presets: BenchPresets | null; busy: boolean; onCreate: (b: BenchCreate) => Promise<void> }) {
  const [f, setF] = useState<Form>(() => formFor(null, 'trial'));
  const [open, setOpen] = useState(true);
  useEffect(() => { if (presets) setF((cur) => (cur.name === '' ? formFor(presets, cur.preset) : cur)); }, [presets]);
  const info = presets?.presets.find((x) => x.preset === f.preset);
  const set = (patch: Partial<Form>) => setF((cur) => ({ ...cur, ...patch }));
  const hasModel = f.arms.some((a) => MODEL_ARMS.includes(a));
  const range = (a: string, b: string) => (a.trim() === '' || b.trim() === '' ? null : { from: Number(a), to: Number(b) });
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const body: BenchCreate = {
      preset: f.preset, arms: f.arms, dev: range(f.devFrom, f.devTo), heldout: range(f.heldFrom, f.heldTo),
      budgets: { maxRequests: Number(f.maxRequests), maxTokens: Number(f.maxTokens), maxWallMs: Math.max(1, Math.round(Number(f.maxMinutes) * 60_000)) },
      ...(f.name.trim() ? { name: f.name.trim() } : {}), ...(f.scenario ? { scenario: f.scenario } : {}),
      ...(hasModel ? { mockProvider: f.mock, mockOutage: f.mock && f.outage } : {}),
    };
    void onCreate(body);
  };
  return <details className="rs-panel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary><h2 className="rs-h2-inline">New experiment</h2></summary>
    <form onSubmit={submit} className="rs-form" aria-label="New experiment" data-testid="new-experiment">
      <label>Preset
        <select value={f.preset} onChange={(e) => setF(formFor(presets, e.target.value))} data-testid="preset-select">
          {(presets?.presets ?? [{ preset: 'trial', description: '', arms: [], dev: [], heldout: [], jobs: 0, needsScenario: false, modelArms: false }]).map((p) => <option key={p.preset} value={p.preset}>{p.preset}</option>)}
        </select>
      </label>
      {info && <p className="small muted rs-note">{info.description} <span className="mono">{info.jobs} jobs</span></p>}
      <label>Name (optional)<input type="text" value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} placeholder={`${f.preset} first-contact`} /></label>
      <label>Scenario{info?.needsScenario ? ' (required)' : ' (optional)'}
        <select value={f.scenario} onChange={(e) => set({ scenario: e.target.value })}><option value="">First Contact (legacy)</option>{(presets?.scenarios ?? []).map((s) => <option key={s} value={s}>{s}</option>)}</select>
      </label>
      <fieldset className="rs-arms"><legend>Arms</legend>
        {(presets?.arms ?? []).map((a) => <label key={a} className="check"><input type="checkbox" checked={f.arms.includes(a)} onChange={(e) => set({ arms: e.target.checked ? [...f.arms, a] : f.arms.filter((x) => x !== a) })} />{a}{MODEL_ARMS.includes(a) ? ' (model)' : ''}</label>)}
      </fieldset>
      <fieldset className="rs-range"><legend>Dev seeds</legend>
        <label>from<input type="number" inputMode="numeric" min={0} value={f.devFrom} onChange={(e) => set({ devFrom: e.target.value })} aria-label="Dev seeds from" /></label>
        <label>to<input type="number" inputMode="numeric" min={0} value={f.devTo} onChange={(e) => set({ devTo: e.target.value })} aria-label="Dev seeds to" /></label>
      </fieldset>
      <fieldset className="rs-range"><legend>Held-out seeds</legend>
        <label>from<input type="number" inputMode="numeric" min={0} value={f.heldFrom} onChange={(e) => set({ heldFrom: e.target.value })} aria-label="Held-out seeds from" /></label>
        <label>to<input type="number" inputMode="numeric" min={0} value={f.heldTo} onChange={(e) => set({ heldTo: e.target.value })} aria-label="Held-out seeds to" /></label>
      </fieldset>
      <fieldset className="rs-range"><legend>Budgets</legend>
        <label>requests<input type="number" inputMode="numeric" min={0} value={f.maxRequests} onChange={(e) => set({ maxRequests: e.target.value })} /></label>
        <label>tokens<input type="number" inputMode="numeric" min={0} value={f.maxTokens} onChange={(e) => set({ maxTokens: e.target.value })} /></label>
        <label>wall minutes<input type="number" inputMode="numeric" min={1} value={f.maxMinutes} onChange={(e) => set({ maxMinutes: e.target.value })} /></label>
      </fieldset>
      {hasModel && <fieldset className="rs-mock"><legend>Model arms</legend>
        <label className="check"><input type="checkbox" checked={f.mock} onChange={(e) => set({ mock: e.target.checked, outage: e.target.checked ? f.outage : false })} />Use the mock provider</label>
        <label className="check"><input type="checkbox" checked={f.outage} disabled={!f.mock} onChange={(e) => set({ outage: e.target.checked })} />Simulate an outage (mock only)</label>
        <p className="small muted">Mock is not live inference: mock results are marked invalid and never ranked. Without the mock, model arms call your configured local provider.</p>
      </fieldset>}
      <button type="submit" className="primary" disabled={busy || f.arms.length === 0}>Create experiment</button>
    </form>
  </details>;
}

function Detail({ d, busy, act }: { d: { experiment: BenchExperiment; report: BenchReportView }; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { experiment: e, report } = d;
  const status = effectiveStatus(e);
  const active = e.active !== null;
  const canStart = !active && e.status !== 'complete';
  const canResume = canStart && (e.done > 0 || status === 'interrupted');
  const [dlErr, setDlErr] = useState<string | null>(null);
  const download = async (format: 'json' | 'csv' | 'html') => {
    try {
      const blob = await benchApi.download(e.id, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `${format === 'csv' ? 'results' : format === 'html' ? 'summary' : 'report'}-${e.id}.${format}`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setDlErr(null);
    } catch (error) { setDlErr(msg(error)); }
  };
  const frac = (used: number, max: number) => (max > 0 ? Math.min(1, used / max) : 0);
  const meters: { label: string; used: string; max: string; f: number }[] = [
    { label: 'Wall time', used: dur(e.counters.wallMs), max: dur(e.budgets.maxWallMs), f: frac(e.counters.wallMs, e.budgets.maxWallMs) },
    { label: 'Requests', used: num(e.counters.requests), max: num(e.budgets.maxRequests), f: frac(e.counters.requests, e.budgets.maxRequests) },
    { label: 'Tokens', used: num(e.counters.tokens), max: num(e.budgets.maxTokens), f: frac(e.counters.tokens, e.budgets.maxTokens) },
  ];
  const progress = e.total ? e.done / e.total : 0;
  return <article className="rs-detail" aria-labelledby="rs-h-detail" data-testid="experiment-detail" data-status={status} data-done={e.done} data-total={e.total} data-experiment={e.id}>
    <header className="rs-dhead">
      <div>
        <h2 id="rs-h-detail">{e.name}</h2>
        <p className="muted small mono">{e.id} · preset {e.preset} · pairing {e.pairing} · {e.arms.join(', ')} · dev {e.seeds.dev} + held-out {e.seeds.heldout} seeds</p>
      </div>
      <StatusChip status={status} />
      {e.mock && <span className="tag mock" title="Mock provider: not live inference">MOCK</span>}
    </header>
    {e.mock && <p className="banner warn-banner small" role="note">Mock is not live inference. Model-arm results from the mock provider are marked invalid and never ranked.</p>}
    <div className="rs-actions" role="group" aria-label="Experiment actions">
      <button type="button" className="primary" disabled={busy || !canStart} onClick={() => void act(() => benchApi.start(e.id, { trial: 2 }))} title="Run only the first two dev seeds, then pause">Run trial (2 seeds)</button>
      <button type="button" disabled={busy || !canStart} onClick={() => void act(() => benchApi.start(e.id, {}))}>Start full</button>
      <button type="button" className="danger" disabled={busy || !active} onClick={() => void act(() => benchApi.stop(e.id))}>Stop</button>
      <button type="button" disabled={busy || !canResume} onClick={() => void act(() => benchApi.start(e.id, {}))}>Resume</button>
      <span className="grow" />
      <span className="small muted">Download</span>
      <button type="button" onClick={() => void download('json')}>JSON</button>
      <button type="button" onClick={() => void download('csv')}>CSV</button>
      <button type="button" onClick={() => void download('html')}>HTML report</button>
    </div>
    {dlErr && <p role="alert" className="bad small">■ {dlErr}</p>}
    {e.lastError && <p role="alert" className="bad small">■ Last run error: {e.lastError}</p>}
    <div className="rs-progress" data-testid="progress">
      <div className="rs-bar-row">
        <span className="rs-bar-label">Jobs</span>
        <div className="rs-bar" role="progressbar" aria-label="Jobs finished" aria-valuemin={0} aria-valuemax={e.total} aria-valuenow={e.done}><i style={{ width: `${Math.round(progress * 100)}%` }} /></div>
        <span className="mono small rs-bar-val">{e.done} / {e.total} · {Object.entries(e.counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(' · ')}</span>
      </div>
      {meters.map((m) => <div className="rs-bar-row" key={m.label}>
        <span className="rs-bar-label">{m.label}</span>
        <div className="rs-bar budget" role="progressbar" aria-label={`${m.label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(m.f * 100)} data-warn={m.f >= 0.9}><i style={{ width: `${Math.round(m.f * 100)}%` }} /></div>
        <span className="mono small rs-bar-val">{m.used} / {m.max}{m.f >= 0.9 ? ' ▲ nearly used up' : ''}</span>
      </div>)}
      {e.progress?.current && <p className="small muted mono" aria-live="polite">Now: {e.progress.current.split} seed {e.progress.current.seed} · {e.progress.current.arm}{e.progress.trial ? ` · trial of ${e.progress.trial} seeds` : ''}</p>}
      {e.active === 'elsewhere' && <p className="small warn">Another process (for example the CLI) holds this experiment. This page only watches it.</p>}
    </div>
    <ReportView report={report} />
  </article>;
}

const ARM_HEAD = ['Arm', 'n', 'Mean ± sd', 'Median', 'Δ vs ref (95% CI)', 'W/T/L', 'Invalid', 'Coverage', 'Latency p50/p95 ms', 'Tokens'];

function metricMean(a: BenchArmStats, k: string, digits = 2): string {
  const m = a.metrics[k];
  return m ? m.mean.toFixed(digits) : 'n/a';
}

function ArmTable({ p, arms }: { p: BenchPairing; arms: BenchArmStats[] }) {
  return <div className="rs-tablewrap"><table className="rs-table" data-testid="arm-table">
    <thead><tr>{ARM_HEAD.map((h, i) => <th key={h} scope="col" className={i > 0 && h !== 'Δ vs ref (95% CI)' ? 'num' : undefined}>{h}</th>)}</tr></thead>
    <tbody>{arms.map((a) => {
      const pr = p.paired.find((x) => x.arm === a.arm);
      const isRef = a.arm === p.reference;
      return <tr key={a.arm} data-arm={a.arm}>
        <th scope="row">{a.arm}{a.role === 'diagnostic' && <> <span className="tag rules">DIAG</span></>}{isRef && <> <span className="tag obs" title="Reference arm for paired differences">REF</span></>}</th>
        <td className="num mono">{a.n}</td>
        <td className="num mono">{a.score ? `${f1(a.score.mean)} ± ${f1(a.score.sd)}` : 'n/a'}</td>
        <td className="num mono">{a.score ? f1(a.score.median) : 'n/a'}</td>
        <td className="mono">{isRef ? 'reference' : pr ? `${sgn(pr.mean)} ${pr.ci ? `[${sgn(pr.ci[0])}, ${sgn(pr.ci[1])}]` : '(n<2)'}` : 'n/a'}</td>
        <td className="num mono">{isRef || !pr ? '–' : `${pr.wins} / ${pr.ties} / ${pr.losses}`}</td>
        <td className="num mono">{a.nInvalid}</td>
        <td className="num mono">{metricMean(a, 'coverage')}</td>
        <td className="num mono">{a.metrics.latencyP50Ms ? `${metricMean(a, 'latencyP50Ms', 0)} / ${metricMean(a, 'latencyP95Ms', 0)}` : 'n/a'}</td>
        <td className="num mono">{a.metrics.tokens ? num(Math.round(a.metrics.tokens.mean)) : '0'}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}

function PairingBlock({ split, p, idBase }: { split: string; p: BenchPairing; idBase: string }) {
  const all = useMemo(() => [...p.arms, ...p.diagnostics], [p]);
  const strip = useMemo(() => scoreStripChart(all.filter((a) => a.n > 0).map((a) => ({ arm: a.arm, label: `${a.arm}${a.role === 'diagnostic' ? ' (diag)' : ''}`, scores: a.scores })), { id: `${idBase}-strip`, title: `Score per arm (${split}, ${p.pairing})` }), [all, idBase, split, p.pairing]);
  const paired = useMemo(() => (p.reference ? pairedDiffChart({ reference: p.reference, arms: p.paired.map((x) => ({ arm: x.arm, label: x.arm, seeds: x.seeds, diffs: x.diffs, mean: x.mean, ci: x.ci, wins: x.wins, ties: x.ties, losses: x.losses })) }, { id: `${idBase}-paired` }) : ''), [p, idBase]);
  const verdict = p.degeneracy.pass === true ? { glyph: '✔', tone: 'ok', word: 'pass' } : p.degeneracy.pass === false ? { glyph: '✖', tone: 'bad', word: 'fail' } : { glyph: '–', tone: 'dim', word: 'not applicable' };
  return <section className="rs-block" aria-label={`${split} ${p.pairing}`} data-split={split}>
    <h4>{p.pairing === 'fixed-trace' ? 'Fixed-trace pairing' : 'Interactive pairing'} <span className="muted small">· {p.seeds.length} seeds · reference {p.reference ?? 'none'} · ranking {p.ranking.join(' > ') || 'n/a'}</span></h4>
    <p className="small muted">{p.label}</p>
    <ArmTable p={p} arms={p.arms} />
    {/* Chart strings come from our own builders (escapeXml on every label); never from raw server HTML. */}
    <div className="rs-chart" data-testid="chart-strip" dangerouslySetInnerHTML={{ __html: strip }} />
    {paired && <div className="rs-chart" data-testid="chart-paired" dangerouslySetInnerHTML={{ __html: paired }} />}
    <div className="rs-diag" data-testid="diagnostics">
      <h5>Diagnostics (never ranked)</h5>
      {p.diagnostics.length > 0 ? <ArmTable p={p} arms={p.diagnostics} /> : <p className="small muted">No diagnostic arms in this split.</p>}
      <p className="small"><span className={verdict.tone}><span aria-hidden="true">{verdict.glyph}</span> Degeneracy check: {verdict.word}.</span> {p.degeneracy.statement}</p>
      {p.degeneracy.checks.length > 0 && <ul className="small muted">{p.degeneracy.checks.map((c) => <li key={c.arm}>{c.statement}</li>)}</ul>}
    </div>
    <p className="small">Refused (not comparable) pairs: <b className="mono">{p.refusedPairs.count}</b></p>
    {p.refusedPairs.count > 0 && <div className="rs-tablewrap"><table className="rs-table"><thead><tr><th scope="col">Arm</th><th scope="col">Reference</th><th scope="col" className="num">Seed</th><th scope="col">Reason</th></tr></thead>
      <tbody>{p.refusedPairs.rows.map((r) => <tr key={`${r.arm}-${r.seed}`}><td>{r.arm}</td><td>{r.reference}</td><td className="num mono">{r.seed}</td><td>{r.reason}</td></tr>)}</tbody></table></div>}
  </section>;
}

function ReportView({ report }: { report: BenchReportView }) {
  const history = useMemo(() => report.history.splits.map((h) => ({ split: h.split, svg: historyChart({ experiments: h.experiments, arms: h.arms.map((a) => ({ arm: a.arm, label: a.arm, points: a.points })) }, { id: `rs-history-${h.split}`, title: `Score history (${h.split} split)` }) })), [report.history]);
  const emptyHistory = useMemo(() => (report.history.splits.length ? '' : historyChart({ experiments: [], arms: [] }, { id: 'rs-history-none' })), [report.history]);
  const fp = report.failedPredictions;
  const def = report.manifest.scoreDefinition;
  return <div className="rs-report">
    <div className="banner warn-banner small" role="note"><b>{report.disclaimer}</b>{report.labels.slice(1).map((l) => <span key={l}><br />{l}</span>)}</div>
    {report.splits.length === 0 && <p className="muted rs-empty">No finished jobs yet. Run the trial to see results.</p>}
    {report.splits.map((s) => <section key={s.split} className="rs-split" aria-labelledby={`rs-h-${s.split}`} data-testid={`split-${s.split}`}>
      <h3 id={`rs-h-${s.split}`}>{s.split === 'dev' ? 'Dev split' : 'Held-out split'} <span className="muted small">· {s.seedCount} seeds · reported separately, never pooled</span></h3>
      {s.pairings.map((p, i) => <PairingBlock key={p.pairing} split={s.split} p={p} idBase={`rs-${s.split}-${i}`} />)}
    </section>)}
    <section className="rs-split" aria-labelledby="rs-h-hist"><h3 id="rs-h-hist">History</h3>
      <p className="small muted">{report.history.note}</p>
      {history.map((h) => <div key={h.split} className="rs-chart" data-testid="chart-history" dangerouslySetInnerHTML={{ __html: h.svg }} />)}
      {emptyHistory && <div className="rs-chart" data-testid="chart-history" dangerouslySetInnerHTML={{ __html: emptyHistory }} />}
    </section>
    <section className="rs-split" aria-labelledby="rs-h-inv"><h3 id="rs-h-inv">Invalid runs <span className="muted small">· excluded from ranking</span></h3>
      {report.invalidRuns.length === 0 ? <p className="small muted">None.</p> : <div className="rs-tablewrap"><table className="rs-table" data-testid="invalid-table"><thead><tr><th scope="col">Split</th><th scope="col" className="num">Seed</th><th scope="col">Arm</th><th scope="col">Source</th><th scope="col">Reasons</th></tr></thead>
        <tbody>{report.invalidRuns.map((r) => <tr key={`${r.split}-${r.seed}-${r.arm}`}><td>{r.split}</td><td className="num mono">{r.seed}</td><td>{r.arm}</td><td>{r.source === 'mock' ? <span className="tag mock">MOCK</span> : r.source}</td><td>{r.reasons.join('; ')}</td></tr>)}</tbody></table></div>}
      {report.failedJobs.length > 0 && <><h4>Failed jobs</h4><div className="rs-tablewrap"><table className="rs-table"><thead><tr><th scope="col">Split</th><th scope="col" className="num">Seed</th><th scope="col">Arm</th><th scope="col" className="num">Attempt</th><th scope="col">Error</th></tr></thead>
        <tbody>{report.failedJobs.map((r) => <tr key={`${r.split}-${r.seed}-${r.arm}`}><td>{r.split}</td><td className="num mono">{r.seed}</td><td>{r.arm}</td><td className="num mono">{r.attempt}</td><td>{r.error}</td></tr>)}</tbody></table></div></>}
    </section>
    <section className="rs-split" aria-labelledby="rs-h-fp"><h3 id="rs-h-fp">Failed predictions <span className="muted small">· {fp.total} total{fp.total > 50 ? ', first 50 shown (all in the downloads)' : ''}</span></h3>
      {fp.rows.length === 0 ? <p className="small muted">None.</p> : <div className="rs-tablewrap"><table className="rs-table" data-testid="failed-predictions"><thead><tr><th scope="col">Split</th><th scope="col" className="num">Seed</th><th scope="col">Arm</th><th scope="col" className="num">Tick</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Detail</th></tr></thead>
        <tbody>{fp.rows.slice(0, 50).map((r, i) => <tr key={i}><td>{r.split}</td><td className="num mono">{r.seed}</td><td>{r.arm}</td><td className="num mono">{r.tick}</td><td>{r.action}</td><td className="mono">{r.target}</td><td>{r.detail}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="rs-split" aria-labelledby="rs-h-def"><h3 id="rs-h-def">Score definition <span className="muted small mono">· {def.version}</span></h3>
      <div className="rs-tablewrap"><table className="rs-table" data-testid="score-definition"><thead><tr><th scope="col">Term</th><th scope="col" className="num">Weight</th><th scope="col">Definition</th><th scope="col">N/A when</th></tr></thead>
        <tbody>{def.weights.map((w) => <tr key={w.id}><th scope="row">{w.label}</th><td className="num mono">{w.weight}</td><td>{w.definition}</td><td>{w.na}</td></tr>)}</tbody></table></div>
      <p className="small muted">{def.renormalization} {def.censoring}</p>
    </section>
    <p className="small muted">{report.disclaimer}</p>
  </div>;
}
