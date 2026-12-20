import './pages.css';
import './research.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { OrgPanel, ActivityFeed } from '../Org';
import { OppositionPanel } from '../Opposition';
import { AfterAction, eventAsset } from '../EvidencePanels';
import { AssetList } from '../shared';
import { GuardianGlyph } from '../design/GuardianGlyph';
import { StageGlyph } from '../design/icons';
import { glyphForStory, STAGE_TONE } from '../story';
import { RIBBON_LABELS } from '../spectator/Overlays';
import { useStory } from '../spectator/useStory';
import { eventProvenance } from '../shell/provenance';
import { go } from '../shell/route';
import { benchApi, type RunView, type ScoreView, type TimelineEvent } from '../api';
import { msg } from '../shared';
import type { Console } from '../useConsole';

const OUTCOME_TYPES = new Set(['decision_accepted', 'decision_rejected', 'missed_decision', 'verification_passed', 'verification_failed', 'restore_completed', 'restore_failed']);
const PLAIN: Record<string, string> = {
  decision_accepted: 'Response applied', decision_rejected: 'Response rejected', missed_decision: 'No decision made',
  verification_passed: 'Check passed', verification_failed: 'Check failed', restore_completed: 'Restore completed', restore_failed: 'Restore failed',
};
const GOOD = new Set(['verification_passed', 'restore_completed', 'decision_accepted']);

interface Row { event: TimelineEvent; adaptation: boolean; label: string; target: string | null; action: string | undefined }

function outcomeRows(run: RunView): Row[] {
  let failedBefore = false;
  const rows: Row[] = [];
  for (const event of run.events) {
    if (!OUTCOME_TYPES.has(event.type)) continue;
    const decision = event.data.decision as { action?: string } | undefined;
    const raw = eventAsset(event);
    const target = raw && raw !== 'none' ? raw : null;
    rows.push({ event, adaptation: event.type === 'decision_accepted' && failedBefore && decision?.action !== 'wait' && decision?.action !== 'inspect', label: PLAIN[event.type] ?? event.type, target, action: decision?.action });
    if (event.type === 'verification_failed' || event.type === 'restore_failed') failedBefore = true;
    else if (event.type === 'verification_passed' || event.type === 'restore_completed') failedBefore = false;
  }
  return rows;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="res-sec"><h2 id={id}>{title}</h2>{children}</section>;
}

const TERM_LABEL: Record<string, string> = { jobs: 'Jobs completed', harm: 'Harm avoided', protected: 'Assets protected', recovery: 'Recovery', adaptation: 'Adaptation' };

/** Score card (score/1). Scoring labels stay outside the defender projection, so it is fetched and shown in the observer view only. */
function ScoreCard({ run, view }: { run: RunView; view: 'defender' | 'observer' }) {
  const [score, setScore] = useState<ScoreView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const complete = run.status === 'complete';
  useEffect(() => {
    setScore(null); setError(null);
    if (view !== 'observer' || !complete) return;
    let live = true;
    benchApi.score(run.id).then((s) => { if (live) setScore(s); }, (e: unknown) => { if (live) setError(msg(e)); });
    return () => { live = false; };
  }, [run.id, view, complete]);
  if (!complete) return <p className="muted small">The score is available once the run is complete.</p>;
  if (view !== 'observer') return <p className="muted small" data-testid="score-hidden">The score uses scoring labels that are outside the defender's information. Switch to Observer view (top bar) to see it.</p>;
  if (error) return <p role="alert" className="bad small">■ {error}</p>;
  if (!score) return <p className="muted small" role="status">Scoring…</p>;
  const pct = (n: number | null) => (n === null ? 'N/A' : n.toFixed(3));
  return <div className="score-card" data-testid="score-card">
    <div className="score-total"><strong data-testid="score-total">{score.score === null ? 'N/A' : score.score.toFixed(1)}</strong><span className="muted">/ 100 · {score.version} · <span className="tag obs">OBSERVER</span></span></div>
    <div className="rs-tablewrap"><table className="rs-table"><thead><tr><th scope="col">Term</th><th scope="col" className="num">Value</th><th scope="col" className="num">Weight</th><th scope="col" className="num">Effective</th><th scope="col">Note</th></tr></thead>
      <tbody>{score.terms.map((t) => <tr key={t.id}><th scope="row">{TERM_LABEL[t.id] ?? t.id}</th><td className="num mono">{t.applicable ? pct(t.value) : 'N/A'}</td><td className="num mono">{t.weight}</td><td className="num mono">{t.applicable ? t.effectiveWeight.toFixed(1) : 'N/A'}</td><td>{t.note}</td></tr>)}</tbody></table></div>
    <p className="small">Raw harm <b className="mono">{score.raw.harm.toFixed(1)}</b> vs baseline (no defender) <b className="mono">{score.raw.baselineHarm.toFixed(1)}</b> · failed predictions <b className="mono">{score.failedPredictions.length}</b>{score.censoredFailures > 0 ? ` · ${score.censoredFailures} censored failure(s)` : ''}</p>
    <p className="small muted">Fictional numerical simulation. Scores are not a real-world security guarantee.</p>
  </div>;
}

export function ResultsPage({ c }: { c: Console }) {
  const { run, snapshot, before, view, compare, inspectTick, visibleAsset, inspect, orgExpanded, setOrgExpanded } = c;
  const story = useStory(c);
  const rows = useMemo(() => (run ? outcomeRows(run) : []), [run]);
  if (!run) return <div className="page-scroll"><div className="page"><header className="page-head"><h1>Results</h1></header><p className="muted">No run yet. Start one in Setup.</p></div></div>;
  const label = (id: string | null) => (id ? snapshot?.assets.find((a) => a.id === id)?.label ?? id : null);
  const jump = (tick: number) => { c.scrub(tick); go('sim'); };
  const finished = run.status === 'complete' || run.status === 'stopped';
  return <div className="page-scroll"><div className="page wide-page results-page">
    <header className="page-head"><h1>Results</h1><p className="muted">{run.org.name} · seed {run.seed} · {run.originLabel}</p></header>
    {run.sandbox && <p className="tag obs">{view === 'observer' ? 'Sandbox run: player-controlled opposition' : 'Sandbox run'}</p>}
    <section className="res-hero" aria-label="Outcome" data-stage={story?.stage ?? 'normal'}>
      <GuardianGlyph state={story ? glyphForStory(story) : 'monitoring'} size={96} />
      <div>
        <p className="res-kicker">{finished ? (run.status === 'stopped' ? 'Run frozen' : 'Run complete') : 'Run in progress'} · tick {run.tick}/{run.episodeLength}</p>
        <p className="res-headline">{story?.headline ?? 'No story yet'}</p>
        <p className="muted">{story?.narration}</p>
        <div className="totals">
          <span><small>Completed</small><strong className="ok">{run.metrics.jobs.completed}</strong></span>
          <span><small>Blocked</small><strong className="warn">{run.metrics.jobs.blocked}</strong></span>
          <span><small>Dropped</small><strong className="bad">{run.metrics.jobs.dropped}</strong></span>
          <span><small>Pending</small><strong>{run.metrics.jobs.pending}</strong></span>
        </div>
      </div>
    </section>
    <Section id="h-score" title="Score"><ScoreCard run={run} view={view} /></Section>
    <Section id="h-story" title="Incident story">
      {story && story.reached.length > 0
        ? <ol className="res-strip">{story.reached.map(({ stage, tick }) => <li key={stage}><button type="button" onClick={() => jump(tick)} title={`Open tick ${tick} in the simulation`}>
          <StageGlyph stage={STAGE_TONE[stage]} size={14} /><span>{RIBBON_LABELS[stage]}</span><small>tick {tick}</small></button></li>)}</ol>
        : <p className="muted">No incident stages reached yet.</p>}
    </Section>
    <Section id="h-decisions" title="Decisions and outcomes">
      {rows.length === 0 ? <p className="muted">No decisions or checks recorded in this view.</p> : <ol className="res-decisions">
        {rows.map(({ event, adaptation, label: text, target, action }) => {
          const prov = eventProvenance(event, run);
          const good = GOOD.has(event.type);
          return <li key={event.seq} data-good={good}>
            <button type="button" className="link" onClick={() => { inspect(event); go('sim'); }}>
              <span className="res-tick">tick {event.tick}</span>
              <span className="res-what"><StageGlyph stage={good ? 'healthy' : event.type === 'decision_rejected' || event.type === 'missed_decision' ? 'investigate' : 'threat'} size={12} />{action === 'wait' ? 'Kept watching' : `${text}${action ? ` · ${action}` : ''}`}{target ? ` · ${label(target)}` : ''}</span>
            </button>
            {adaptation && <span className="tag adapt" title="Chosen after an earlier attempt did not work">Adaptation</span>}
            <span className={`tag prov-${prov.kind}`} title={prov.hint}>{prov.label}</span>
          </li>;
        })}
      </ol>}
    </Section>
    <Section id="h-disruption" title="Disruption and recovery">
      <p className="small muted">Decisions: {run.metrics.decisions.accepted} accepted · {run.metrics.decisions.rejected} rejected · {run.metrics.decisions.missed} missed · {run.metrics.decisions.cancelled} cancelled. Verification: {run.metrics.verification.passed} passed / {run.metrics.verification.failed} failed.</p>
      {story?.residual && story.residual.count > 0 && <p className="warn small">Damage remaining at this tick: {story.residual.summary}</p>}
      <AfterAction run={run} snapshot={snapshot} assetId={visibleAsset} onEvent={(e) => { inspect(e); go('sim'); }} />
    </Section>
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
    {!run.sandbox && <Section id="h-cmp" title="Compare — latest completed run per defender">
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
    </Section>}
  </div></div>;
}
