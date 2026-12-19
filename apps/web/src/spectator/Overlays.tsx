import type { ReactNode } from 'react';
import { GuardianGlyph, type GuardianEmote, type GuardianGlyphState } from '../design/GuardianGlyph';
import { Icon } from '../design/icons';
import { StageGlyph } from '../design/icons';
import { RIBBON_STAGES, STAGE_LABELS, STAGE_TONE, controlWord, type Story, type StoryStage } from '../story';
import type { Console } from '../useConsole';

export const RIBBON_LABELS: Record<StoryStage, string> = {
  normal: 'Normal', anomaly: 'Something unusual', investigating: 'Investigating', response: 'Response chosen', verifying: 'Checking result',
  failed: 'Didn’t work', adapting: 'Trying another way', recovered: 'Recovered', 'damage-remains': 'Damage remains', complete: 'Run complete',
};

/** Story ribbon: every stage has a shape and a label. Only reached stages are lit; the current one is emphasised. */
export function StoryRibbon({ story, onJump }: { story: Story | null; onJump: (tick: number) => void }) {
  const reached = new Map((story?.reached ?? []).map((entry) => [entry.stage, entry.tick]));
  const stages = RIBBON_STAGES.filter((stage) => stage !== 'damage-remains' || reached.has(stage)).concat(reached.has('complete') ? ['complete'] : []);
  return <ol className="sp-ribbon" aria-label="Incident story" data-stage={story?.stage ?? 'normal'}>
    {stages.map((stage) => {
      const at = reached.get(stage);
      const lit = at !== undefined;
      const current = story?.stage === stage;
      return <li key={stage} data-lit={lit} data-current={current} data-tone={STAGE_TONE[stage]}>
        <button type="button" disabled={!lit} aria-current={current ? 'step' : undefined} onClick={() => lit && onJump(at)}
          title={lit ? `${STAGE_LABELS[stage]} · tick ${at}` : `${STAGE_LABELS[stage]} (not reached yet)`}>
          <StageGlyph stage={STAGE_TONE[stage]} size={13} /><span>{RIBBON_LABELS[stage]}</span>
        </button>
      </li>;
    })}
  </ol>;
}

export function NarrationCard({ story, glyph, emote, tick, replay }: { story: Story | null; glyph: GuardianGlyphState; emote?: GuardianEmote | undefined; tick: number; replay: boolean }) {
  return <aside className="sp-narration" aria-label="What is happening" aria-live="polite" data-stage={story?.stage ?? 'normal'} data-overlay={story?.overlay ?? ''}>
    <GuardianGlyph state={glyph} emote={emote} size={64} />
    <div>
      <p className="sp-narration-head"><StageGlyph stage={STAGE_TONE[story?.stage ?? 'normal']} size={11} />{story ? story.overlay === 'frozen' ? 'Run frozen' : story.overlay === 'unavailable' ? 'Model unavailable' : story.headline : 'Getting ready'}
        <small>{replay ? 'Replay' : 'Live'} · tick {tick}</small></p>
      <p className="sp-narration-text" data-testid="story-narration">{story?.narration ?? 'Preparing the organization…'}</p>
      {story?.observerNote && <p className="sp-observer-note">{'◆'} {story.observerNote}</p>}
    </div>
  </aside>;
}

export function HealthHud({ c, story }: { c: Console; story: Story | null }) {
  const { run, snapshot, scenarioLabel } = c;
  const controls = story?.controls ?? [];
  const districts = story?.affectedDistricts ?? [];
  return <section className="sp-hud-card" aria-label="Organization health">
    {run?.view === 'observer'
      ? <p className="observer-banner" role="note">{'◆'} Observer {'—'} ground truth shown. Scenario: {scenarioLabel}.</p>
      : <p className="sp-scope" title="Only what the defender can observe is shown"><Icon name="shield" size={12} />Defender view</p>}
    <div className="sp-work" aria-label="Work totals">
      <span><small>Completed</small><strong className="ok" data-testid="jobs-completed">{snapshot?.work.completed ?? '—'}</strong></span>
      <span><small>Blocked</small><strong className="warn">{snapshot?.work.blocked ?? '—'}</strong></span>
      <span><small>Dropped</small><strong className="bad">{snapshot?.work.dropped ?? '—'}</strong></span>
    </div>
    <dl className="sp-facts">
      <div><dt>Affected districts</dt><dd>{districts.length ? districts.map((d) => d.name).join(', ') : 'None so far'}</dd></div>
      <div><dt>Controls in place</dt><dd>{controls.length
        ? <span className="sp-chips">{controls.map((ctl) => <span key={`${ctl.id}/${ctl.control}`} className="sp-chip" data-control={ctl.control}><Icon name={ctl.control === 'restricted' ? 'shield' : ctl.control === 'quarantined' ? 'stop' : 'pause'} size={11} />{controlWord(ctl.control)} {'·'} {ctl.label}</span>)}</span>
        : 'None'}</dd></div>
    </dl>
  </section>;
}

export interface HudProps {
  c: Console;
  story: Story | null;
  glyph: GuardianGlyphState;
  emote?: GuardianEmote | undefined;
  camera?: ReactNode;
  pick?: ReactNode;
  presenting: boolean;
  onPresent: () => void;
  drawer: boolean;
  onDrawer: () => void;
}

/** Floating glass overlays over the full-bleed scene. Nothing here changes simulation state. */
export function SpectatorHud({ c, story, glyph, emote, camera, pick, presenting, onPresent, drawer, onDrawer }: HudProps) {
  const replay = c.inspectTick !== null;
  return <div className="sp-hud" data-presenting={presenting} data-testid="spectator-hud">
    <StoryRibbon story={story} onJump={c.scrub} />
    {!presenting && <>
      <div className="sp-tl"><HealthHud c={c} story={story} /></div>
      <div className="sp-tr">
        <div className="sp-row">
          {replay && <button type="button" className="return-live" onClick={() => c.scrub(null)}><Icon name="live" size={14} />Return to live</button>}
          <div role="group" aria-label="Visualization" className="segments">
            <button aria-pressed={c.display === '2d'} onClick={() => c.setDisplay('2d')}>2D map</button>
            <button aria-pressed={c.display === '3d'} onClick={() => c.setDisplay('3d')}>3D terrarium</button>
          </div>
          <button type="button" aria-pressed={drawer} onClick={onDrawer}><Icon name="panelRight" size={14} />Technical details</button>
          <button type="button" onClick={onPresent} title="Presentation mode (F)"><Icon name="simulation" size={14} />Present</button>
        </div>
        {camera && <div className="sp-row">{camera}{pick}</div>}
      </div>
    </>}
    <NarrationCard story={story} glyph={glyph} emote={emote} tick={c.tick} replay={replay} />
    {presenting && <p className="sp-exit-hint">Press Esc or F to leave presentation mode</p>}
  </div>;
}
