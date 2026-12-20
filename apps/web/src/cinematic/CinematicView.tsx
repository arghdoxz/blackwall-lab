import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RunView, Snapshot, TimelineEvent } from '../api';
import type { GuardianEmote, GuardianGlyphState } from '../design/GuardianGlyph';
import { beatsForTick } from './director';
import { deriveGuardianState } from './guardianState';
import { makeLayout, projectScene, type Quality, type SceneLayout } from './projection';
import { reactionsForTick } from './reactions';
import { createStage, QUALITY_FPS, type DirectorView, type ReactionView } from './stage';
import './cinematic.css';

interface Props {
  run: RunView;
  snapshot: Snapshot | undefined;
  before: Snapshot | undefined;
  selected: string | null;
  event: TimelineEvent | null;
  live: boolean;
  animate: boolean;
  theme: 'system' | 'dark' | 'light';
  onSelect: (id: string) => void;
  targets?: ReadonlyMap<string, string> | undefined;
  fallback: ReactNode;
  /** Director starts on when no preference is stored (spectator view). */
  directorDefault?: boolean;
  /** Let the stage fill the available height instead of the fixed clamp. */
  fill?: boolean;
  /** Spectator layout: no toolbar or footer rows; camera controls and story overlays float over the stage. */
  spectator?: boolean;
  renderOverlay?: (context: SpectatorContext) => ReactNode;
}

/** What the spectator overlay needs from the 3D view: the guardian pose, its emote, and the camera controls to place. */
export interface SpectatorContext {
  glyph: GuardianGlyphState;
  emote: GuardianEmote | undefined;
  camera: ReactNode;
  pick: ReactNode;
}

const presets: Quality[] = ['minimal', 'balanced', 'cinematic'];
const rateLimits = [15, 30, 45, 60];
type Stage = ReturnType<typeof createStage>;
type SceneLayoutAsset = SceneLayout['assets'][number];

export default function CinematicView(props: Props) {
  const { run, snapshot, before, selected, event, live, animate, theme, onSelect, targets, fallback, directorDefault = false, fill = false, spectator = false, renderOverlay } = props;
  const [quality, setQuality] = useState<Quality>(() => {
    const saved = localStorage.getItem('blackwall-graphics');
    return presets.find(item => item === saved) ?? 'balanced';
  });
  const [fps, setFps] = useState(() => {
    const saved = Number(localStorage.getItem('blackwall-fps'));
    return rateLimits.includes(saved) ? saved : 60;
  });
  const [motion, setMotion] = useState(() => localStorage.getItem('blackwall-motion') ?? 'system');
  const [autoCamera, setAutoCamera] = useState(() => localStorage.getItem('blackwall-event-framing') === 'true');
  const [systemReduced, setSystemReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [systemLight, setSystemLight] = useState(() => !matchMedia('(prefers-color-scheme: dark)').matches);
  const [director, setDirector] = useState(() => {
    const saved = localStorage.getItem('blackwall-director');
    return saved === null ? directorDefault : saved === 'true';
  });
  const [directorView, setDirectorView] = useState<DirectorView>({ enabled: director, manual: false, shot: null });
  const [reaction, setReaction] = useState<ReactionView | null>(null);
  const emote = useRef<HTMLSpanElement>(null);
  const [reactionLog, setReactionLog] = useState('');
  const lastTick = useRef<{ run: string; tick: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ReturnType<Stage['metrics']> | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tag = useRef<HTMLElement>(null);
  const stage = useRef<Stage>(null);
  const select = useRef(onSelect);
  const followingRef = useRef(following);
  const directorRef = useRef(director);
  directorRef.current = director;
  const layoutInput = snapshot ?? run.snapshots.at(-1);
  const frameInput = useRef(layoutInput);
  select.current = onSelect;
  followingRef.current = following;
  frameInput.current = layoutInput;

  // The visible inventory may change with the view or a historical projection.
  // Traffic, health and playback updates do not rebuild geometry or move the camera.
  const topology = layoutInput?.assets.map(asset => asset.id).join('/');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => frameInput.current ? makeLayout(run, frameInput.current) : null, [run.id, run.view, run.org.orgHash, topology]);
  const fastRun = run.activity === 'run';
  const frame = useMemo(() => layout && snapshot && !fastRun ? projectScene({ run, snapshot, before, layout, selected, event, live, targets }) : null,
    [run, snapshot, before, layout, selected, event, live, fastRun, targets]);
  const light = theme === 'light' || (theme === 'system' && systemLight);
  const reduced = motion === 'reduce' || (motion === 'system' && systemReduced);

  useEffect(() => {
    const color = matchMedia('(prefers-color-scheme: dark)');
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const changeColor = () => setSystemLight(!color.matches);
    const changeMotion = () => setSystemReduced(preference.matches);
    color.addEventListener('change', changeColor);
    preference.addEventListener('change', changeMotion);
    return () => {
      color.removeEventListener('change', changeColor);
      preference.removeEventListener('change', changeMotion);
    };
  }, []);

  useEffect(() => {
    const node = canvas.current;
    if (!node || !layout || failure) return;
    try {
      const view = createStage({
        canvas: node, layout, quality, light, directorEnabled: directorRef.current,
        onSelect: id => select.current(id),
        onHover: setHover,
        onManualCamera: () => setFollowing(false),
        onLost: () => setFailure('The browser lost its 3D graphics context.'),
        onReaction: setReaction,
        onDirector: setDirectorView,
      });
      stage.current = view;
      return () => {
        stage.current = null;
        view.dispose();
      };
    } catch {
      setFailure('WebGL 2 graphics are unavailable in this browser session.');
    }
  }, [layout, quality, light, failure]);

  // Spectator overlays hide part of the canvas: tell the camera which area is free so the org is centred and fills it.
  useEffect(() => {
    const node = canvas.current;
    const host = node?.parentElement;
    if (!node || !host || !spectator) { if (node) delete node.dataset.insets; stage.current?.setInsets({ top: 0, right: 0, bottom: 0, left: 0 }); return; }
    const measure = () => {
      const area = host.getBoundingClientRect();
      const rect = (selector: string) => host.querySelector(selector)?.getBoundingClientRect();
      const ribbon = rect('.sp-ribbon'), tl = rect('.sp-tl'), tr = rect('.sp-tr'), narration = rect('.sp-narration');
      const top = Math.max(ribbon ? ribbon.bottom - area.top : 0, tr ? tr.bottom - area.top : 0);
      const left = tl ? Math.max(0, tl.right - area.left) : 0;
      // The narration card only covers the lower-left corner, which a diamond-shaped layout leaves empty; reserve half its height.
      const bottom = narration ? Math.max(0, area.bottom - narration.top) * 0.5 : 0;
      const next = { top: top ? top + 8 : 0, left: left ? left + 8 : 0, right: 8, bottom };
      node.dataset.insets = JSON.stringify(next);
      stage.current?.setInsets(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    host.querySelectorAll('.sp-ribbon, .sp-tl, .sp-tr, .sp-narration').forEach(el => observer.observe(el));
    // Overlays appear and disappear (presentation mode, replay chips): re-measure on structural changes.
    let queued = 0;
    const mutations = new MutationObserver(() => { cancelAnimationFrame(queued); queued = requestAnimationFrame(measure); });
    mutations.observe(host, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(queued); observer.disconnect(); mutations.disconnect(); };
  }, [spectator, layout, quality, light, failure]);

  useEffect(() => {
    stage.current?.update(frame, { fps: Math.min(fps, QUALITY_FPS[quality]), reduced, animate, suspended: fastRun || !frame });
  }, [frame, failure, fps, quality, light, reduced, animate, fastRun]);

  useEffect(() => {
    stage.current?.follow(following);
  }, [following, layout, quality, light, failure]);

  useEffect(() => {
    if (autoCamera && !followingRef.current && frame?.focusEvent !== null && frame?.focusTarget) stage.current?.focus(frame.focusTarget);
  }, [autoCamera, frame?.focusEvent, frame?.focusTarget]);

  // Reactions and shots come only from the defender-visible event delta of the tick that just became current.
  const currentTick = snapshot?.tick;
  useEffect(() => {
    if (!frame || !snapshot || currentTick === undefined) return;
    const previous = lastTick.current;
    lastTick.current = { run: run.id, tick: currentTick };
    if (!previous || previous.run !== run.id || previous.tick === currentTick) return;
    const lite = new Map(snapshot.assets.map(asset => [asset.id, { id: asset.id, label: asset.label, integrity: asset.integrity, availability: asset.availability }]));
    const prior = before?.tick === currentTick - 1 ? new Map(before.assets.map(asset => [asset.id, { id: asset.id, label: asset.label, integrity: asset.integrity, availability: asset.availability }])) : undefined;
    const adaptationNow = Boolean(snapshot.adaptationVerified && before?.tick === currentTick - 1 && before.adaptationVerified === false);
    const reactions = reactionsForTick({ tick: currentTick, events: run.events, assets: lite, before: prior, workDropped: snapshot.work.dropped, beforeWorkDropped: before?.work.dropped });
    setReactionLog(`t${currentTick}:${reactions.map(r => r.kind).join(',')}`);
    const beats = beatsForTick(run.events, currentTick, id => lite.has(id), { now: adaptationNow, targetId: frame.stage.adaptedTarget });
    stage.current?.react(reactions, beats);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTick, run.id]);

  useEffect(() => {
    stage.current?.setDirector(director);
  }, [director, layout, quality, light, failure]);

  useEffect(() => {
    stage.current?.emote(reaction?.emote ? emote.current : null);
  }, [reaction?.emote, layout, quality, light, failure]);

  const labelAsset = selected ?? hover;
  useEffect(() => {
    stage.current?.label(labelAsset, tag.current);
  }, [labelAsset, layout, quality, light, failure]);

  // Keyboard: O = Overview, G = Follow guardian (same behaviour as the buttons). Only on the visible Simulation route.
  const keyRef = useRef({ spectator, director, following });
  keyRef.current = { spectator, director, following };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if (key !== 'o' && key !== 'g') return;
      const el = e.target as HTMLElement | null;
      if (el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable)) return;
      if (!document.querySelector('.sim[data-active="true"]') || !stage.current) return;
      const k = keyRef.current;
      if (key === 'o') { setFollowing(false); stage.current.overview(); return; }
      const next = !k.following;
      if (k.spectator && next && k.director) { setDirector(false); setTimeout(() => setFollowing(true), 0); return; }
      setFollowing(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (failure) return <div className="cinematic-fallback">
    <div className="panel cinematic-notice" role="status"><span>{failure} The network map is active.</span>
      <button onClick={() => setFailure(null)}>Retry 3D</button>
    </div>
    {fallback}
  </div>;
  if (!layout) return <section className="panel cinematic-loading" aria-live="polite">Loading the selected snapshot…</section>;

  const name = labelAsset ? frame?.assets.get(labelAsset)?.label : null;
  const optionsByDistrict = new Map<string, SceneLayoutAsset[]>();
  for (const asset of layout.assets) {
    const options = optionsByDistrict.get(asset.deptId) ?? [];
    options.push(asset);
    optionsByDistrict.set(asset.deptId, options);
  }
  const focus = () => {
    if (!selected) return;
    setFollowing(false);
    if (spectator && director) { setDirector(false); setTimeout(() => stage.current?.focus(selected), 0); return; }
    stage.current?.focus(selected);
  };
  const reset = () => {
    setFollowing(false);
    stage.current?.overview();
  };
  const settings = <details className="cinematic-settings">
    <summary>Graphics</summary>
    <div className="cinematic-settings-body">
      <label>Quality<select value={quality} onChange={change => {
        const value = change.target.value as Quality;
        setQuality(value);
        setMetrics(null);
        localStorage.setItem('blackwall-graphics', value);
      }}>{presets.map(value => <option value={value} key={value}>{value[0]!.toUpperCase() + value.slice(1)}</option>)}</select></label>
      <label>Frame cap<select value={fps} onChange={change => {
        const value = Number(change.target.value);
        setFps(value);
        localStorage.setItem('blackwall-fps', String(value));
      }}>{rateLimits.map(value => <option value={value} key={value}>{value} FPS</option>)}</select></label>
      <label>Motion<select value={motion} onChange={change => {
        setMotion(change.target.value);
        localStorage.setItem('blackwall-motion', change.target.value);
      }}><option value="system">System</option><option value="reduce">Reduced</option><option value="full">Full</option></select></label>
      {!spectator && <label><input type="checkbox" checked={director} onChange={change => {
        setDirector(change.target.checked);
        localStorage.setItem('blackwall-director', String(change.target.checked));
      }} /> Camera director</label>}
      <label><input type="checkbox" checked={autoCamera} onChange={change => {
        setAutoCamera(change.target.checked);
        localStorage.setItem('blackwall-event-framing', String(change.target.checked));
      }} /> Event framing</label>
      <button onClick={() => setMetrics(stage.current?.metrics() ?? null)}>Read render metrics</button>
      {metrics && <output className="cinematic-metrics" data-metrics={JSON.stringify(metrics)}>
        {metrics.samples} samples · p95 frame {metrics.intervalMs.p95?.toFixed(1) ?? '—'} ms · {metrics.calls} draw calls
      </output>}
    </div>
  </details>;
  const cameraButtons = <>
    <button type="button" onClick={reset}>Overview</button>
    <button type="button" onClick={focus} disabled={!selected}>Focus asset</button>
    <button type="button" onClick={() => { const next = !following; if (spectator && next && director) { setDirector(false); setTimeout(() => setFollowing(true), 0); return; } setFollowing(next); }} aria-pressed={following}>Follow guardian</button>
    {spectator && <button type="button" aria-pressed={director} title="Let the camera follow the story" onClick={() => {
      const next = !director;
      setDirector(next);
      localStorage.setItem('blackwall-director', String(next));
    }}>Director</button>}
    {director && directorView.manual && <button type="button" className="cinematic-resume" onClick={() => { setFollowing(false); stage.current?.resumeDirector(); }}>Resume director</button>}
    {settings}
  </>;
  const pickAsset = (className?: string) => <select className={className} aria-label="Select 3D asset" value={targets ? '' : selected ?? ''} onChange={change => {
    if (change.target.value) onSelect(change.target.value);
    else if (selected) onSelect(selected);
  }}><option value="">{targets ? 'Choose an eligible target' : spectator ? 'Pick an asset' : 'Choose an asset'}</option>
    {layout.districts.map(district => <optgroup key={district.id} label={district.label}>
      {optionsByDistrict.get(district.id)?.filter(asset => !targets || targets.has(asset.id)).map(asset => <option key={asset.id} value={asset.id}>{asset.label}</option>)}
    </optgroup>)}
  </select>;
  const rawGuardian = frame ? deriveGuardianState({ state: frame.guardian.state, cause: frame.guardian.cause, frozen: frame.signals.frozen,
    complete: frame.signals.complete, pendingVerification: frame.signals.pendingVerification }) : 'monitoring';
  const glyph: GuardianGlyphState = rawGuardian === 'observing' ? 'investigating' : rawGuardian === 'awaitingVerification' ? 'verifying' : rawGuardian;
  const emoteGlyph = reaction?.emote ? reaction.emote as GuardianEmote : undefined;
  return <section className={`cinematic panel${fill || spectator ? ' fill' : ''}${spectator ? ' spectator-stage' : ''}`} data-testid="cinematic-view" data-tick={snapshot?.tick}
    data-guardian={frame?.guardian.state} data-reaction={reaction?.kind ?? ''} data-reaction-log={reactionLog} data-emote={reaction?.emote ?? ''} data-director={directorView.enabled ? (directorView.manual ? 'manual' : directorView.shot ?? 'overview') : 'off'} data-asset={selected ?? ''} data-reduced={reduced} data-quality={quality}
    data-opposition={frame?.incidents.filter(item => item.privileged).length} data-suspended={fastRun} aria-label="3D terrarium">
    {!spectator && <div className="cinematic-toolbar">
      <div className="cinematic-name"><h2>Terrarium</h2><small>{layout.districts.length} districts · {layout.assets.length} assets</small></div>
      <div className="cinematic-buttons" aria-label="Camera controls">{cameraButtons}</div>
    </div>}
    <div className={`cinematic-stage ${light ? 'sunlit' : 'night'}`}>
      <canvas ref={canvas} style={{ visibility: frame ? 'visible' : 'hidden' }} aria-label="Orbit the organization. Drag to orbit, scroll to zoom, arrow keys to pan."
        tabIndex={0} data-testid="terrarium-canvas" />
      {!spectator && <span className="cinematic-scope">{run.view === 'observer' ? 'Observer · ground truth' : 'Defender · observed state'}</span>}
      <div hidden={!frame} aria-hidden="true">{layout.districts.map((district, index) =>
        <span key={district.id} className="cinematic-district" data-district-label={index}>{district.label}</span>)}</div>
      {reaction?.emote && <span ref={emote} className="cinematic-emote" data-kind={reaction.kind} aria-hidden="true">{reaction.emote}</span>}
      {name && <span ref={tag} className="cinematic-tag">{name}</span>}
      {fastRun && <p className="cinematic-sleep">3D suspended during run to end</p>}
      {!spectator && <div className="cinematic-caption">
        <strong data-state={frame?.guardian.state}>{frame?.guardian.label ?? (fastRun ? 'Running experiment' : 'Loading the selected snapshot…')}</strong>
        {frame && frame.caption !== frame.guardian.label && <p>{frame.caption}</p>}
      </div>}
      {spectator && renderOverlay?.({ glyph, emote: emoteGlyph, camera: <div className="sp-camera" role="group" aria-label="Camera controls">{cameraButtons}</div>, pick: pickAsset('sp-pick') })}
    </div>
    {!spectator && <div className="cinematic-footer">
      <label>Inspect asset {pickAsset()}</label>
      <small>Dome is decorative · Local markers show simulated controls</small>
    </div>}
  </section>;
}
