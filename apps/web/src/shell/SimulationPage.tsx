import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { OperationsMap } from '../OperationsMap';
import { CinematicBoundary } from '../shared';
import { Icon } from '../design/icons';
import type { Console } from '../useConsole';
import { Dock } from './Dock';
import { InspectorColumn } from './Inspector';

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

  const map = run && <OperationsMap key={run.id} run={run} snapshot={snapshot} before={before} assetId={visibleAsset} theme={theme} onSelect={selectAsset} />;
  const replay = inspectTick !== null;
  const showInspector = operator && open;

  return <div className="sim" data-active={active} data-inspector={showInspector ? 'open' : 'closed'} style={{ '--insp-w': `${width}px` } as React.CSSProperties}>
    <section className="viewport" aria-label="Operations workspace" data-testid="workspace" data-run-id={run?.id} data-mode={replay ? 'replay' : 'live'} data-layout={layout}>
      <div className="vp-bar">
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
          : <button aria-pressed={drawer} onClick={() => setDrawer(!drawer)}><Icon name="panelRight" size={14} />Technical details</button>}
      </div>
      <div className="vp-body">
        {!run ? <p className="muted pad">{c.starting ? 'Preparing First Contact…' : 'Choose a run in Setup.'}</p>
          : display === '2d' ? map
            : <CinematicBoundary key={`${run.id}/${run.view}`} fallback={map}>
              <Suspense fallback={<section className="panel" aria-live="polite">Loading the 3D terrarium…</section>}>
                <CinematicView run={run} snapshot={snapshot} before={before} selected={visibleAsset} event={sel}
                  live={inspectTick === null} animate={inspectTick === null || replayPlaying} theme={theme} onSelect={selectAsset} fallback={map} />
              </Suspense>
            </CinematicBoundary>}
      </div>
      {replay && <div className="replay-edge" aria-hidden="true"><span>REPLAY · tick {tick} of {latestTick}</span></div>}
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
