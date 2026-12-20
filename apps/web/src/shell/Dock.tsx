import { useMemo } from 'react';
import { api, type ClockSettings, type TimelineEvent } from '../api';
import { Icon } from '../design/icons';
import { StageGlyph } from '../design/icons';
import type { StageName } from '../design/palette';
import { SPEEDS } from '../shared';
import type { Console } from '../useConsole';
import { go } from './route';

/** Event kind -> marker. Shape and colour both encode the kind; the label is the tooltip. */
const MARKERS: Record<string, { stage: StageName; label: string }> = {
  incident_begun: { stage: 'threat', label: 'Incident begins' },
  evidence: { stage: 'investigate', label: 'Observation' },
  decision_accepted: { stage: 'defense', label: 'Action' },
  decision_rejected: { stage: 'threat', label: 'Decision rejected' },
  missed_decision: { stage: 'threat', label: 'Missed decision' },
  verification_passed: { stage: 'healthy', label: 'Verified' },
  verification_failed: { stage: 'threat', label: 'Verification failed' },
  restore_completed: { stage: 'healthy', label: 'Restored' },
  restore_failed: { stage: 'threat', label: 'Restore failed' },
  operator_hint: { stage: 'adapt', label: 'Operator hint' },
  run_frozen: { stage: 'threat', label: 'Run frozen' },
};

function Markers({ events, max }: { events: TimelineEvent[]; max: number }) {
  const marks = useMemo(() => {
    const seen = new Set<string>();
    const out: { key: string; tick: number; stage: StageName; label: string }[] = [];
    for (const e of events) {
      const m = MARKERS[e.type];
      if (!m) continue;
      const key = `${e.tick}|${m.stage}|${m.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, tick: e.tick, ...m });
    }
    return out;
  }, [events]);
  return <div className="scrub-markers" aria-hidden="true">
    {marks.map((m) => <span key={m.key} className={`scrub-mark tone-${m.stage}`} style={{ left: `calc(7px + (100% - 14px) * ${max ? m.tick / max : 0})` }} title={`Tick ${m.tick} · ${m.label}`}><StageGlyph stage={m.stage} size={9} /></span>)}
  </div>;
}

export function Dock({ c }: { c: Console }) {
  const { run, runId, inspectTick, tick, latestTick, scrub, act, can, finished, busy, replayPlaying, setReplayPlaying, setInspectTick, layout, starting } = c;
  return <div className="dock">
    <div className="replay-bar" aria-label="Replay controls">
      <button aria-label="Previous recorded tick" disabled={tick <= 0} onClick={() => scrub(tick - 1)}><Icon name="prev" /></button>
      <button aria-label="Next recorded tick" disabled={tick >= latestTick} onClick={() => scrub(tick + 1)}><Icon name="next" /></button>
      <label className="scrub">
        <span className="scrub-label">Review tick</span>
        <span className="scrub-track">
          {run && <Markers events={run.events} max={latestTick} />}
          <input type="range" min={0} max={latestTick} value={tick} onChange={(event) => scrub(Number(event.target.value))} />
          {inspectTick !== null && <span className="scrub-live" style={{ left: `calc(7px + (100% - 14px) * ${latestTick ? 1 : 0})` }} title="Live head" aria-hidden="true" />}
        </span>
        <span className="mono scrub-readout">{tick}/{latestTick}</span>
      </label>
      <button aria-pressed={replayPlaying} disabled={!latestTick} onClick={() => { if (replayPlaying) setReplayPlaying(false); else { setInspectTick(tick >= latestTick ? 0 : tick); setReplayPlaying(true); } }}>
        <Icon name="replay" />{replayPlaying ? 'Pause replay' : 'Play replay'}</button>
      <button disabled={inspectTick === null} onClick={() => scrub(null)}><Icon name="live" />Go to live tick</button>
      <a className="file-link" href="#/saves" onClick={(e) => { e.preventDefault(); go('saves'); }}>Branch / export</a>
    </div>
    <div className="console-controls" role="group" aria-label="Run controls">
      <div className="controls" role="group" aria-label="Playback">
        <button className="primary" onClick={() => void act(() => api.action(runId!, 'begin-incident'))} disabled={!can.begin || inspectTick !== null}>Begin incident</button>
        <button onClick={() => void act(() => api.action(runId!, 'step'))} disabled={!can.step || inspectTick !== null}><Icon name="step" />Step</button>
        {run?.activity === 'play' ? <button onClick={() => void act(() => api.action(runId!, 'pause'))} disabled={run.pausePending}><Icon name="pause" />{run.pausePending ? 'Pausing…' : 'Pause'}</button>
          : <button onClick={() => { scrub(null); void act(() => api.action(runId!, 'play')); }} disabled={!can.runEnd}><Icon name="play" />{run?.tick ? 'Resume' : 'Play'}</button>}
        {run?.clock.mode === 'turn' && <button onClick={() => { scrub(null); void act(() => api.action(runId!, 'run-to-end')); }} disabled={!can.runEnd}><Icon name="runToEnd" />Run to end</button>}
        {run?.canRetry && <button onClick={() => void act(() => api.action(runId!, 'retry'))} disabled={!can.retry || inspectTick !== null}>Retry decision</button>}
        {run && <label className="speed-label">Speed<select value={run.clock.speed} disabled={finished} onChange={(event) => void act(() => api.speed(run.id, Number(event.target.value) as ClockSettings['speed']))}>{SPEEDS.map((speed) => <option key={speed} value={speed}>{speed}×</option>)}</select></label>}
        {run && layout === 'operator' && <label className="check small outage"><input type="checkbox" checked={run.inferenceUnavailable} disabled={busy || finished} onChange={(event) => void act(() => api.outage(run.id, event.target.checked))} /> Simulate inference outage</label>}
      </div>
      <div className="status" aria-live="polite">
        {!run && <span className="muted">{starting ? 'Preparing First Contact…' : 'Choose a run in Setup.'}</span>}
        {run && <>
          <span data-testid="live-tick" data-tick={run.tick} className="mono">Tick {run.tick}/{run.episodeLength}</span>
          <span className="pill" data-testid="run-state" data-activity={run.activity} data-status={run.status}>{run.status === 'complete' ? '■ Complete' : run.status === 'stopped' ? '■ Frozen' : run.pausePending ? '❙❙ Finishing tick' : busy ? '▶ Running' : '❙❙ Paused'}</span>
          <span className={`pill ${run.incidentStarted ? 'wait' : 'normal'}`}>{run.incidentStarted ? '▲ Incident active' : '● Normal operations'}</span>
          <span className="muted">{run.clock.mode === 'turn' ? 'Turn mode' : 'Real time'} · Seed {run.seed}</span>
          {run.sandbox && <span className="tag obs">Sandbox</span>}
          {!run.sandbox && run.assisted && <span className="tag mock">Assisted</span>}
          <span>Origin: <strong>{run.originLabel}</strong> {run.source === 'mock' && <span className="tag mock">MOCK</span>}{run.source === 'live' && <span className="tag live">LIVE</span>}{run.source === 'imported' && <span className="tag mock">imported (unverified telemetry)</span>}</span>
          {run.lastLatencyMs !== null && <span>Last decision: {run.lastLatencyMs} ms</span>}
          {run.decisionInFlight && <span className="pill wait" role="status">⏳ waiting for model… {Math.floor(run.decisionElapsedMs / 1000)}s</span>}
          {run.error && <span className="bad">Run error: {run.error}</span>}
        </>}
      </div>
    </div>
  </div>;
}
