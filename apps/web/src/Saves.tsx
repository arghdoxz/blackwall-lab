import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type DefenderKind, type FixtureReport, type FixtureStatus, type RunView, type SaveSummary } from './api';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const DEFENDER_OPTS: { value: DefenderKind; label: string }[] = [
  { value: 'none', label: 'None (no defender)' },
  { value: 'playbook', label: 'Playbook (fixed rules)' },
  { value: 'adaptive', label: 'Adaptive rules' },
  { value: 'model', label: 'Model (local provider)' },
  { value: 'specialists', label: 'Sequential specialists' },
  { value: 'multi-provider', label: 'Multi-provider specialists' },
  { value: 'hybrid', label: 'Hybrid rules and model' },
];

export function SavesPanel({ run, runId, busy, selectedTick, useMock, onSwitch }: {
  run: RunView | null; runId: string | null; busy: boolean; selectedTick: number | null; useMock: boolean; onSwitch: (id: string, sandbox?: true) => void;
}) {
  const [saves, setSaves] = useState<SaveSummary[]>([]);
  const [label, setLabel] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [branchDef, setBranchDef] = useState<DefenderKind | ''>('');
  const [tickText, setTickText] = useState('');
  const [working, setWorking] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(() => { api.saves().then((r) => setSaves(r.saves)).catch((e) => setNote({ ok: false, text: `Could not list saves: ${msg(e)}` })); }, []);
  useEffect(() => { reload(); }, [reload]);
  // Follow the timeline selection when the user picks an event.
  useEffect(() => { setTickText(selectedTick === null ? '' : String(selectedTick)); }, [selectedTick, runId]);

  const guard = async (fn: () => Promise<void>) => {
    setWorking(true);
    try { await fn(); } catch (e) { setNote({ ok: false, text: msg(e) }); }
    setWorking(false);
  };
  const doSave = () => guard(async () => {
    const r = await api.save(runId!, label.trim() || undefined);
    setNote({ ok: true, text: `Saved as ${r.id}${label.trim() ? ` ("${label.trim()}")` : ''}.` }); setLabel(''); reload();
  });
  const doLoad = (id: string) => guard(async () => {
    const r = await api.load(id);
    setNote({ ok: true, text: `Loaded save ${id} as run ${r.id}.` }); onSwitch(r.id, r.sandbox);
  });
  const branchTick = tickText.trim() === '' ? run?.tick ?? 0 : Number(tickText);
  const tickOk = Number.isInteger(branchTick) && branchTick >= 0 && !!run && branchTick <= run.tick;
  const doBranch = () => guard(async () => {
    if (!tickOk) throw new Error(`Branch tick must be a whole number from 0 to ${run?.tick ?? 0}.`);
    const r = await api.branch(runId!, branchTick, branchDef || run?.defenderKind || 'playbook', run?.source === 'mock' || useMock);
    setNote({ ok: true, text: `Branched run ${r.id} from ${r.parentId} at tick ${branchTick}.` }); onSwitch(r.id, r.sandbox);
  });
  const doExport = () => guard(async () => {
    const blob = await api.exportBlob(runId!);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `blackwall-run-${runId}.json`; a.click();
    URL.revokeObjectURL(url);
    setNote({ ok: true, text: 'Export downloaded.' });
  });
  const doImport = (file: File | undefined) => guard(async () => {
    if (!file) return;
    let rec: unknown;
    try { rec = JSON.parse(await file.text()); } catch { throw new Error(`${file.name} is not valid JSON.`); }
    const r = await api.importRecord(rec);
    setNote({ ok: true, text: `Imported as save ${r.id} (tick ${r.tick}, ${r.status}). Load it from the list below.` }); reload();
    if (fileRef.current) fileRef.current.value = '';
  });
  const disabledRun = !runId || busy || working;

  return (
    <section aria-labelledby="h-saves" id="run-files" className="panel wide console-detail">
      <h2 id="h-saves">Saves, branches and export</h2>
      {run && (run.parentId || run.loadedFrom || run.lineage) && (
        <p className="lineage" role="status">
          {run.parentId && <>↳ Branched from run <code>{run.parentId}</code>{typeof run.lineage?.branchTick === 'number' ? <> at tick {run.lineage.branchTick}</> : null}. </>}
          {run.loadedFrom && <>Loaded from save <code>{run.loadedFrom}</code>. </>}
          {!run.parentId && run.lineage && typeof run.lineage.branchTick === 'number' && <>Lineage: forked at tick {run.lineage.branchTick}. </>}
        </p>
      )}
      <div className="cols">
        <div>
          <h3>This run</h3>
          <label className="inline">Save label (optional) <input maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <div className="row">
            <button type="button" onClick={() => void doSave()} disabled={disabledRun}>Save run</button>
            <button type="button" onClick={() => void doExport()} disabled={disabledRun}>Export run (download)</button>
          </div>
          <h3>Branch</h3>
          <p className="small muted">Fork this run at an earlier tick with a different defender. Select a timeline event or type a tick (0–{run?.tick ?? 0}).</p>
          <div className="row">
            <label className="inline">At tick <input inputMode="numeric" className="narrow" value={tickText} placeholder={String(run?.tick ?? 0)} onChange={(e) => setTickText(e.target.value)} aria-invalid={!tickOk} /></label>
            <label className="inline">Defender
              <select value={branchDef} onChange={(e) => setBranchDef(e.target.value as DefenderKind | '')}>
                <option value="">Reuse current defender</option>
                {DEFENDER_OPTS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => void doBranch()} disabled={disabledRun || !tickOk}>Branch from tick {tickOk ? branchTick : '?'}</button>
          </div>
          {!tickOk && run && <p className="bad small" role="alert">■ Branch tick must be a whole number from 0 to {run.tick}.</p>}
          <h3>Import</h3>
          <label className="inline">Run record file (.json) <input ref={fileRef} type="file" accept="application/json,.json" onChange={(e) => void doImport(e.target.files?.[0])} disabled={working} /></label>
        </div>
        <div>
          <h3>Saved runs ({saves.length}) <button type="button" className="link" onClick={reload}>refresh</button></h3>
          <div className="scroll" tabIndex={0} aria-label="Saved runs">
            <table>
              <thead><tr><th>Save</th><th>Label</th><th>Defender</th><th>Tick</th><th></th></tr></thead>
              <tbody>
                {saves.length === 0 && <tr><td colSpan={5} className="muted">No saves yet.</td></tr>}
                {saves.map((s) => (
                  <tr key={s.id}>
                    <td><code>{s.id}</code></td><td>{s.label ?? '—'}</td>
                    <td>{s.defender ?? '—'} {s.source === 'mock' && <span className="tag mock">MOCK</span>}{s.provenance === 'imported' && <span className="tag mock">imported (unverified telemetry)</span>}</td>
                    <td>{s.tick ?? '—'}</td>
                    <td><button type="button" onClick={() => void doLoad(s.id)} disabled={busy || working} aria-label={`Load save ${s.id}`}>Load</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {note && <p role={note.ok ? 'status' : 'alert'} className={note.ok ? 'ok' : 'bad'}>{note.ok ? '●' : '■'} {note.text}</p>}
    </section>
  );
}

export function FixturePanel() {
  const [st, setSt] = useState<FixtureStatus | null>(null);
  const [report, setReport] = useState<FixtureReport | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const reload = useCallback(() => { api.fixtureStatus().then(setSt).catch((e) => setErr(msg(e))); }, []);
  useEffect(() => { reload(); }, [reload]);

  const run = async () => {
    setRunning(true); setErr(null); setBlocked(null); setReport(null);
    try { setReport(await api.fixtureRun()); }
    catch (e) {
      const m = msg(e);
      if (m.startsWith('isolation_unavailable')) setBlocked(m.replace(/^isolation_unavailable:\s*/, '')); else setErr(m);
    }
    setRunning(false); reload();
  };
  const word = (s: string) => (s === 'passed' ? { sym: '●', cls: 'ok' } : s === 'blocked' ? { sym: '▲', cls: 'warn' } : { sym: '■', cls: 'bad' });
  const last = st?.last;

  return (
    <section aria-labelledby="h-fix" className="panel">
      <h2 id="h-fix">Isolation fixture</h2>
      <p className="small muted">Checks that the sandboxed fixture process is denied network, file and child-process access. Nothing real is touched.</p>
      <p>
        {st === null ? <span className="muted">Checking…</span> : st.supported
          ? <span className="tag live">● SUPPORTED</span> : <span className="tag mock">▲ NOT SUPPORTED</span>}
        {st && !st.supported && st.reason && <span className="muted small"> {st.reason}</span>}
      </p>
      {last && <p className={word(last.status).cls}>{word(last.status).sym} Last result: {last.status} ({last.durationMs} ms, Node {last.nodeVersion}){last.reason ? ` — ${last.reason}` : ''}</p>}
      <button type="button" onClick={() => void run()} disabled={running}>{running ? 'Running validation…' : 'Run validation'}</button>
      {blocked && <p className="warn" role="alert">▲ Blocked: {blocked}</p>}
      {err && <p className="bad" role="alert">■ {err}</p>}
      {report && (
        <div aria-live="polite">
          <p className={word(report.status).cls}>{word(report.status).sym} {report.status}{report.reason ? ` — ${report.reason}` : ''} · {report.probe.filter((p) => p.denied).length}/{report.probe.length} probe checks denied · {report.routines.filter((r) => r.ok).length}/{report.routines.length} routines ok</p>
          <ul className="plain small">
            {report.probe.map((p) => <li key={p.name} className={p.denied ? 'ok' : 'bad'}>{p.denied ? '● denied' : '■ NOT denied'}: {p.name} <span className="muted">{p.detail}</span></li>)}
            {report.routines.map((r) => <li key={r.name} className={r.ok ? 'ok' : 'bad'}>{r.ok ? '● ok' : '■ failed'}: {r.name} <span className="muted">{r.detail}</span></li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
