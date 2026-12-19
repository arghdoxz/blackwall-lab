import { useMemo } from 'react';
import type { RunView, Snapshot, TimelineEvent } from '../api';
import { GuardianGlyph, GUARDIAN_LABELS, type GuardianGlyphState } from '../design/GuardianGlyph';
import { StageGlyph } from '../design/icons';
import type { StageName } from '../design/palette';
import { eventAsset } from '../EvidencePanels';
import { makeLayout, projectScene } from '../cinematic/projection';
import { PROVENANCE, eventProvenance, runProvenance } from './provenance';

const STATES = new Set<string>(Object.keys(GUARDIAN_LABELS));

/** Guardian state from the shared scoped projection; the shell adds frozen/complete, which only it can know. */
export function useGuardianState(run: RunView, snapshot: Snapshot | undefined, before: Snapshot | undefined, live: boolean): { state: GuardianGlyphState; target: string | null; label: string } {
  return useMemo(() => {
    if (run.status === 'stopped' && live) return { state: 'frozen' as const, target: null, label: GUARDIAN_LABELS.frozen };
    if (!snapshot) return { state: 'monitoring' as const, target: null, label: GUARDIAN_LABELS.monitoring };
    try {
      const layout = makeLayout(run, snapshot);
      const frame = projectScene({ run, snapshot, before, layout, selected: null, event: null, live });
      const raw = frame.guardian.state as string;
      if (run.status === 'complete' && live && raw === 'monitoring') return { state: 'complete' as const, target: null, label: GUARDIAN_LABELS.complete };
      return { state: (STATES.has(raw) ? raw : 'monitoring') as GuardianGlyphState, target: frame.guardian.target, label: frame.guardian.label };
    } catch {
      return { state: 'monitoring' as const, target: null, label: GUARDIAN_LABELS.monitoring };
    }
  }, [run, snapshot, before, live]);
}

interface Step { key: string; stage: StageName; step: string; text: string; result?: { word: string; tone: 'ok' | 'bad' | 'warn' | 'dim' }; event: TimelineEvent; tick: number }

/** Observation -> action -> policy -> verification -> adaptation, from recorded events. Observable summaries only. */
function streamFor(run: RunView, upTo: number, label: (id: string | null) => string): Step[] {
  const failed = new Set<string>();
  const steps: Step[] = [];
  for (const e of run.events) {
    if (e.tick > upTo) break;
    const d = e.data as Record<string, any>;
    const decision = d.decision as { action?: string; targetId?: string; verifyByTick?: number } | undefined;
    const target = label(eventAsset(e));
    switch (e.type) {
      case 'evidence': steps.push({ key: `${e.seq}`, stage: 'investigate', step: 'Observation', text: `${String(d.kind ?? 'signal').replace(/_/g, ' ')} · ${target}`, event: e, tick: e.tick }); break;
      case 'decision_accepted': {
        const adapts = decision?.targetId && [...failed].some((f) => f.startsWith(`${decision.targetId}|`) && f !== `${decision.targetId}|${decision.action}`);
        const open = decision?.verifyByTick !== undefined && decision.verifyByTick >= upTo;
        steps.push({ key: `${e.seq}`, stage: adapts ? 'adapt' : 'defense', step: adapts ? 'Adaptation' : 'Action', text: `${decision?.action ?? 'action'} · ${target}`, result: { word: 'policy accepted', tone: 'ok' }, event: e, tick: e.tick });
        if (open && decision?.action !== 'wait' && decision?.action !== 'inspect') steps.push({ key: `${e.seq}-v`, stage: 'investigate', step: 'Verification', text: `checking by tick ${decision.verifyByTick}`, result: { word: 'pending', tone: 'warn' }, event: e, tick: e.tick });
        break;
      }
      case 'decision_rejected': steps.push({ key: `${e.seq}`, stage: 'threat', step: 'Policy', text: String(d.reason ?? 'decision not permitted').slice(0, 80), result: { word: 'rejected', tone: 'bad' }, event: e, tick: e.tick }); break;
      case 'missed_decision': steps.push({ key: `${e.seq}`, stage: 'threat', step: 'No decision', text: String(d.code ?? 'missed').replace(/_/g, ' '), result: { word: 'missed', tone: 'warn' }, event: e, tick: e.tick }); break;
      case 'verification_passed': steps.push({ key: `${e.seq}`, stage: 'healthy', step: 'Verification', text: `${d.action ?? 'effect'} · ${label(typeof d.targetId === 'string' ? d.targetId : null)}`, result: { word: 'verified', tone: 'ok' }, event: e, tick: e.tick }); break;
      case 'verification_failed':
        failed.add(`${d.targetId}|${d.action}`);
        steps.push({ key: `${e.seq}`, stage: 'threat', step: 'Verification', text: `${d.action ?? 'effect'} · ${label(typeof d.targetId === 'string' ? d.targetId : null)}`, result: { word: 'failed', tone: 'bad' }, event: e, tick: e.tick }); break;
      case 'restore_completed': steps.push({ key: `${e.seq}`, stage: 'healthy', step: 'Recovery', text: target, result: { word: 'restored', tone: 'ok' }, event: e, tick: e.tick }); break;
      case 'restore_failed': steps.push({ key: `${e.seq}`, stage: 'threat', step: 'Recovery', text: target, result: { word: 'failed', tone: 'bad' }, event: e, tick: e.tick }); break;
      default:
    }
  }
  return steps;
}

export function Intelligence({ run, snapshot, before, tick, live, onInspect }: {
  run: RunView; snapshot: Snapshot | undefined; before: Snapshot | undefined; tick: number; live: boolean; onInspect: (event: TimelineEvent) => void;
}) {
  const guardian = useGuardianState(run, snapshot, before, live);
  const labels = useMemo(() => new Map(snapshot?.assets.map((a) => [a.id, a.label])), [snapshot]);
  const stream = useMemo(() => streamFor(run, tick, (id) => (id ? labels.get(id) ?? id : 'system')).slice(-40).toReversed(), [run, tick, labels]);
  const run_ = runProvenance(run);
  const usage = new Map(run.decisions.map((d) => [d.tick, d]));
  return <section className="intel" aria-label="Guardian intelligence">
    <div className="intel-head">
      <GuardianGlyph state={guardian.state} size={52} />
      <div className="intel-state">
        <strong>{GUARDIAN_LABELS[guardian.state]}</strong>
        <span className="muted">{guardian.target ? `${labels.get(guardian.target) ?? guardian.target} · ` : ''}{guardian.label}</span>
        <span className={`prov prov-${run_.kind}`} title={run_.hint}>{run_.label}</span>
        {run.decisionInFlight && <span className="intel-wait" role="note">waiting for model {Math.floor(run.decisionElapsedMs / 1000)}s</span>}
      </div>
    </div>
    <h3 className="intel-title">Decision stream <span className="muted">· observable summaries only</span></h3>
    <ol className="stream" aria-label="Decision stream">
      {stream.length === 0 && <li className="muted stream-empty">Nothing observed yet. Step or play the simulation.</li>}
      {stream.map((s) => {
        const p = eventProvenance(s.event, run);
        const rec = usage.get(s.tick);
        const latency = s.event.latencyMs;
        const tokens = rec?.usage && (s.step === 'Action' || s.step === 'Adaptation') ? `${rec.usage.promptTokens ?? '?'}/${rec.usage.completionTokens ?? '?'} tok` : null;
        return <li key={s.key} className={`stream-item stage-${s.stage}`}>
          <button className="stream-btn" onClick={() => onInspect(s.event)} title={`Tick ${s.tick} · ${p.hint}`}>
            <span className={`stream-glyph tone-${s.stage}`}><StageGlyph stage={s.stage} size={11} /></span>
            <span className="stream-body">
              <span className="stream-line"><b>{s.step}</b>{s.result && <em className={`tone-${s.result.tone}`}>{s.result.word}</em>}<span className="muted stream-tick">t{s.tick}</span></span>
              <span className="stream-text">{s.text}</span>
              {(s.step !== 'Observation') && <span className="stream-meta">
                {s.step !== 'Verification' && s.step !== 'Recovery' && <span className={`prov prov-${p.kind}`}>{p.label}</span>}
                {latency !== undefined && <span className="mono muted">{latency} ms</span>}
                {tokens && <span className="mono muted">{tokens}</span>}
              </span>}
            </span>
          </button>
        </li>;
      })}
    </ol>
    <p className="small muted intel-note" title={`${PROVENANCE.live.label} appears only for a real model route; rules and mock output are labelled as such.`}>Badges show the true decision source.</p>
  </section>;
}
