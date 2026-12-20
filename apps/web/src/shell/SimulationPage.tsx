import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { SandboxDeckPanel, useSandboxDeck } from '../SandboxDeck';
import { OperationsMap } from '../OperationsMap';
import { CinematicBoundary } from '../shared';
import { Icon } from '../design/icons';
import type { Console } from '../useConsole';
import { Dock } from './Dock';
import { InspectorColumn } from './Inspector';
import { glyphForStory } from '../story';
import { SpectatorHud } from '../spectator/Overlays';
import { Storyboard } from '../spectator/Storyboard';
import { useStory } from '../spectator/useStory';
import '../spectator/spectator.css';

const CinematicView = lazy(() => import('../cinematic/CinematicView'));
const WIDTH_KEY = 'blackwall-inspector-w';
const OPEN_KEY = 'blackwall-inspector-open';
const MIN_W = 300, MAX_W = 620;
const clampWidth = (w: number) => Math.min(MAX_W, Math.max(MIN_W, w));

export function SimulationPage({ c, active }: { c: Console; active: boolean }) {
  const { run, snapshot, before, layout, display, setDisplay, view, setView, theme, inspectTick, replayPlaying, tick, latestTick, scenarioLabel, sel, visibleAsset, selectAsset } = c;
  const operator = layout === 'operator';
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 360));
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false');
  const [drawer, setDrawer] = useState(false);
  const drag = useRef<{ x: number; w: number } | null>(null);
  useEffect(() => { localStorage.setItem(WIDTH_KEY, String(width)); }, [width]);
  useEffect(() => { localStorage.setItem(OPEN_KEY, String(open)); }, [open]);

  const spectator = !operator;
  const story = useStory(c);
  const storyGlyph = story ? glyphForStory(story) : 'monitoring';
  const [presenting, setPresenting] = useState(false);
  const viewportRef = useRef<HTMLElement>(null);
  const present = useCallback((on: boolean) => {
    setPresenting(on);
    if (on) void viewportRef.current?.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setPresenting(false); };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  useEffect(() => {
    if (!spectator || !active) { if (presenting) present(false); return; }
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable))) return;
      if (e.key === 'f' || e.key === 'F') { e.preventDefault(); present(!presenting); }
      else if (e.key === 'Escape' && presenting) present(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [spectator, active, presenting, present]);

  const hud = (extra: { glyph: typeof storyGlyph; emote?: import('../design/GuardianGlyph').GuardianEmote | undefined; camera?: React.ReactNode; pick?: React.ReactNode }) =>
    <SpectatorHud c={c} story={story} glyph={extra.glyph} emote={extra.emote} camera={extra.camera} pick={extra.pick}
      presenting={presenting} onPresent={() => present(!presenting)} drawer={drawer} onDrawer={() => setDrawer(!drawer)} />;
  const [deckRun, setDeckRun] = useState<string | null>(null);
  const sandbox = run?.sandbox === true && view === 'observer';
  const deckOpen = sandbox && deckRun === run?.id;
  const deck = useSandboxDeck(run, sandbox && active, inspectTick !== null);
  const targets = deckOpen && deck.zones ? deck.targets : undefined;
  const pickAsset = (id: string) => {
    if (targets) {
      const zone = targets.get(id);
      if (zone) deck.queue(zone, id);
      return;
    }
    selectAsset(id);
  };
  const board = run && <Storyboard run={run} snapshot={snapshot} story={story} glyph={storyGlyph} assetId={visibleAsset} onSelect={pickAsset} targets={targets} hud={hud({ glyph: storyGlyph })} />;
  const map = run && <OperationsMap key={run.id} run={run} snapshot={snapshot} before={before} assetId={visibleAsset} theme={theme} onSelect={pickAsset} targets={targets} />;
  const replay = inspectTick !== null;
  const showInspector = operator && open;

  return <div className="sim" data-active={active} data-inspector={showInspector ? 'open' : 'closed'} style={{ '--insp-w': `${width}px` } as React.CSSProperties}>
    <section ref={viewportRef} className="viewport" aria-label="Operations workspace" data-testid="workspace" data-run-id={run?.id} data-mode={replay ? 'replay' : 'live'} data-layout={layout} data-presenting={presenting}>
      {operator && <div className="vp-bar">
        <div role="group" aria-label="Visualization" className="segments">
          <button aria-pressed={display === '2d'} onClick={() => setDisplay('2d')}>2D map</button>
          <button aria-pressed={display === '3d'} onClick={() => setDisplay('3d')}>3D terrarium</button>
        </div>
        {view === 'observer' && <p className="observer-banner" role="note">◆ Observer — ground truth shown.{run && ` Scenario: ${scenarioLabel}.`}</p>}
        <div className="vp-metrics" aria-label="Work totals">
          <span><small>Completed</small><strong className="ok" data-testid="jobs-completed">{snapshot?.work.completed ?? '—'}</strong></span>
          <span><small>Blocked</small><strong className="warn">{snapshot?.work.blocked ?? '—'}</strong></span>
          <span><small>Dropped</small><strong className="bad">{snapshot?.work.dropped ?? '—'}</strong></span>
          <span><small>Actions left</small><strong>{snapshot?.budgetRemaining ?? '—'}</strong></span>
        </div>
        {replay && <button className="return-live" onClick={() => c.scrub(null)}><Icon name="live" size={14} />Return to live</button>}
        {operator
          ? <button className="icon-btn" aria-label={open ? 'Hide inspector' : 'Show inspector'} aria-pressed={open} title="Toggle inspector" onClick={() => setOpen(!open)}><Icon name="panelRight" /></button>
          : null}
      </div>}
      <div className="vp-body">
        {!run ? <p className="muted pad">{c.starting ? 'Preparing First Contact…' : 'Choose a run in Setup.'}</p>
          : display === '2d' ? (spectator ? board : map)
            : <CinematicBoundary key={`${run.id}/${run.view}`} fallback={spectator ? board : map}>
              <Suspense fallback={<section className="panel" aria-live="polite">Loading the 3D terrarium…</section>}>
                <CinematicView run={run} snapshot={snapshot} before={before} selected={visibleAsset} event={sel}
                  live={inspectTick === null} animate={inspectTick === null || replayPlaying} theme={theme} onSelect={pickAsset} targets={targets} fallback={spectator ? board : map}
                  spectator={spectator} directorDefault={spectator}
                  renderOverlay={spectator ? (ctx) => hud({ glyph: ctx.glyph, emote: ctx.emote, camera: ctx.camera, pick: ctx.pick }) : undefined} />
              </Suspense>
            </CinematicBoundary>}
        {sandbox && run && !presenting && (deckOpen
          ? <SandboxDeckPanel deck={deck} run={run} replay={replay} onClose={() => setDeckRun(null)} />
          : <button className="sandbox-launch" type="button" onClick={() => setDeckRun(run.id)}>Deck</button>)}
        {sandbox && !presenting && deck.toast && <div className="sandbox-toast" role="alert">
          {deck.toast} <button type="button" onClick={deck.dismiss}>Dismiss</button>
        </div>}
      </div>
      {replay && !presenting && <div className="replay-edge" aria-hidden="true"><span>REPLAY · tick {tick} of {latestTick}</span></div>}
      {!operator && drawer && <aside className="drawer" aria-label="Technical details">
        <header><h2>Technical details</h2>
          <div role="group" aria-label="Visibility" className="segments">
            <button aria-pressed={view === 'defender'} onClick={() => setView('defender')}>Defender scope</button>
            <button aria-pressed={view === 'observer'} onClick={() => setView('observer')}>Observer scope</button>
          </div>
          <button className="icon-btn" aria-label="Close technical details" onClick={() => setDrawer(false)}><Icon name="cross" /></button></header>
        <InspectorColumn c={c} />
      </aside>}
    </section>
    {showInspector && <aside className="inspector" aria-label="Operator inspector">
      <div className="resizer" role="separator" aria-orientation="vertical" aria-label="Resize inspector" tabIndex={0} aria-valuenow={width} aria-valuemin={MIN_W} aria-valuemax={MAX_W}
        onPointerDown={(e) => { drag.current = { x: e.clientX, w: width }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setWidth(clampWidth(drag.current.w + drag.current.x - e.clientX)); }}
        onPointerUp={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={() => setWidth(360)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') setWidth((w) => clampWidth(w + 24)); if (e.key === 'ArrowRight') setWidth((w) => clampWidth(w - 24)); }} />
      <InspectorColumn c={c} />
    </aside>}
    <Dock c={c} />
  </div>;
}
