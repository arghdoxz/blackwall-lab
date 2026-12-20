import { useState } from 'react';
import type { RunView, Snapshot, TimelineEvent } from './api';

type Props = { run: RunView; snapshot: Snapshot | undefined; assetId: string | null; onEvent: (event: TimelineEvent) => void };
type Topic = 'change' | 'jobs' | 'decision' | 'verification';
const QUESTIONS: Record<Topic, string> = {
  change: 'What changed this tick?', jobs: 'Which jobs hit blockers?', decision: 'What was the latest decision?', verification: 'Was the effect verified?',
};

export function eventAsset(event: TimelineEvent) {
  const decision = event.data.decision as { targetId?: unknown } | undefined;
  const target = decision?.targetId ?? event.data.assetId ?? event.data.targetId ?? (event.type === 'job_blocked' && Array.isArray(event.data.deps) ? event.data.deps[0] : null);
  return typeof target === 'string' ? target : null;
}

function describe(event: TimelineEvent, run: RunView): string {
  const data = event.data;
  const decision = data.decision as { action?: string; explanation?: string } | undefined;
  const job = run.org.jobs.find(({ id }) => id === data.jobId)?.name;
  return [event.type.replaceAll('_', ' '), job ?? eventAsset(event), decision?.action, decision?.explanation,
    data.kind, data.reason, data.message, data.detail].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}

function relatesToAsset(event: TimelineEvent, assetId: string | null, run: RunView) {
  if (!assetId || eventAsset(event) === assetId) return true;
  const job = run.org.jobs.find(({ id }) => id === event.data.jobId);
  return job?.deps.includes(assetId) ?? false;
}

function topicFor(question: string): Topic | undefined {
  const input = question.toLowerCase();
  if (/verif|confirm|effect|recover/.test(input)) return 'verification';
  if (/job|block|work/.test(input)) return 'jobs';
  if (/decision|choice|choose|chose|why/.test(input)) return 'decision';
  if (/tick|change|what happened|timeline/.test(input)) return 'change';
  return undefined;
}

export function EvidenceChat({ run, snapshot, assetId, onEvent }: Props) {
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState<{ question: string; context: string; message: string; events: TimelineEvent[] }[]>([]);
  function ask(text: string) {
    if (!snapshot) return;
    const topic = topicFor(text);
    const events = run.events.filter((event) => {
      if (event.tick > snapshot.tick || !relatesToAsset(event, assetId, run)) return false;
      if (topic === 'change') return event.tick === snapshot.tick && event.type !== 'tick';
      if (topic === 'jobs') return event.type === 'job_blocked' || event.type === 'job_dropped';
      if (topic === 'decision') return ['decision_accepted', 'decision_rejected', 'missed_decision', 'decision_cancelled'].includes(event.type);
      if (topic === 'verification') return event.type.startsWith('verification_');
      return false;
    }).slice(topic === 'decision' ? -1 : -4).reverse();
    const context = `Tick ${snapshot.tick} · ${run.view} view${assetId ? ` · ${snapshot.assets.find(({ id }) => id === assetId)?.label ?? assetId}` : ''}`;
    const message = !topic ? 'Ask about changes, blocked jobs, a decision, or verification.' : events.length ? '' : 'No matching evidence is visible at this tick.';
    setAnswers((history) => [...history.slice(-9), { question: text, context, message, events }]);
    setQuestion('');
  }

  return <section className="evidence-chat"><h2>Evidence chat</h2><p className="small muted">Answers use recorded evidence through the selected tick.</p>
    <div className="evidence-prompts">{Object.values(QUESTIONS).map((text) => <button key={text} disabled={!snapshot} onClick={() => ask(text)}>{text}</button>)}</div>
    <form onSubmit={(event) => { event.preventDefault(); if (question.trim()) ask(question.trim()); }}>
      <input value={question} maxLength={160} onChange={(event) => setQuestion(event.target.value)} aria-label="Ask about evidence" placeholder="Ask about this tick" />
      <button disabled={!snapshot || !question.trim()}>Ask</button>
    </form>
    <div className="evidence-answers" aria-live="polite">{answers.toReversed().map((answer, index) => <article key={`${answers.length - index}/${answer.question}`}>
      <strong>{answer.question}</strong><p className="small muted">{answer.context}</p>{answer.message && <p>{answer.message}</p>}
      {answer.events.map((event) => <button className="link" key={event.seq} onClick={() => onEvent(event)}>Tick {event.tick} · {describe(event, run)}</button>)}
    </article>)}</div>
  </section>;
}

export function AfterAction({ run, onEvent }: Props) {
  if (run.status !== 'complete' && run.status !== 'stopped') return null;
  const { jobs, verification } = run.metrics;
  const decisions = run.decisions;
  const model = run.source !== 'rules';
  const resolved = decisions.filter((decision) => decision.status === 'accepted' || decision.status === 'rejected');
  const latencies = decisions.map((decision) => decision.latencyMs).filter((latency) => latency > 0).sort((a, b) => a - b);
  const total = decisions.flatMap((decision) => decision.usage?.totalTokens !== undefined ? [decision.usage.totalTokens] :
    decision.usage?.promptTokens !== undefined && decision.usage.completionTokens !== undefined ? [decision.usage.promptTokens + decision.usage.completionTokens] : []);
  const percentile = (p: number) => latencies.length ? `${latencies[Math.ceil(latencies.length * p) - 1]} ms` : 'Unavailable';
  const types = ['decision_accepted', 'missed_decision', 'verification_failed', 'verification_passed', 'restore_completed', 'restore_failed', 'operator_hint'];
  const linked = [...new Map(types.flatMap((type) => {
    const matching = run.events.filter((event) => event.type === type);
    return [matching[0], matching.at(-1)].filter((event): event is TimelineEvent => !!event).map((event) => [event.seq, event] as const);
  })).values()].sort((a, b) => a.seq - b.seq);
  return <section className="panel wide after-action"><h2>After-action report</h2>
    {run.sandbox && <p className="tag obs">{run.view === 'observer' ? 'Sandbox run: player-controlled opposition' : 'Sandbox run'}</p>}
    <p className="muted">{run.status === 'stopped' ? 'Frozen' : 'Completed'} at tick {run.tick} · {run.originLabel}{!run.sandbox && run.assisted && ' · Assisted'}</p>
    <dl className="asset-readings">
      <dt>Business outcome</dt><dd>{jobs.completed} completed / {jobs.scheduled} scheduled · {jobs.dropped} dropped · {jobs.blocked} blocked at least once</dd>
      <dt>Verification</dt><dd>{verification.passed} passed · {verification.failed} failed · {verification.unverified} pending</dd>
      <dt>Decision coverage</dt><dd>{decisions.length ? `${resolved.length}/${decisions.length} returned a decision` : 'No decisions recorded'}</dd>
      {model && <><dt>Recorded decision latency p50 / p95</dt><dd>{percentile(.5)} / {percentile(.95)}</dd>
        <dt>Reported tokens</dt><dd>{total.length ? `${total.reduce((sum, value) => sum + value, 0)} across ${total.length} recorded decisions` : 'Unavailable'}</dd></>}
    </dl>
    <h3>Decisions and outcomes</h3>
    {linked.length ? <ol className="report-events">{linked.map((event) => <li key={event.seq}><button className="link" onClick={() => onEvent(event)}>Tick {event.tick} · {describe(event, run)}</button></li>)}</ol> : <p className="muted">No matching events in this view.</p>}
  </section>;
}
