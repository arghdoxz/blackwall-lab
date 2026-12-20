import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RunView, Snapshot } from '../api';
import { GuardianGlyph, type GuardianEmote, type GuardianGlyphState } from '../design/GuardianGlyph';
import { Icon, assetIconFor } from '../design/icons';
import { controlWord, districtHealth, type Story } from '../story';

type Asset = Snapshot['assets'][number];
const HEALTHY = 90;
const CONTROL_ICON = { restricted: 'shield', quarantined: 'stop', suspended: 'pause' } as const;
const health = (asset: Asset) => Math.min(asset.integrity, asset.availability);
const tone = (asset: Asset) => health(asset) >= HEALTHY ? 'ok' : health(asset) >= 60 ? 'warn' : 'bad';
const shape = { ok: '●', warn: '▲', bad: '■' } as const;
const word = { ok: 'healthy', warn: 'degraded', bad: 'harmed' } as const;
const controlsOf = (asset: Asset) => [asset.restricted && 'restricted', asset.quarantined && 'quarantined', asset.suspended && 'suspended'].filter(Boolean) as ('restricted' | 'quarantined' | 'suspended')[];

/**
 * Spectator 2D: a storyboard of district tiles. Visually distinct from the Operator topology graph:
 * no edges, no zoom, just who is affected, which controls are in place, and where the guardian is.
 * Also the Spectator fallback when WebGL is unavailable.
 */
export function Storyboard({ run, snapshot, story, glyph, emote, assetId, onSelect, targets, hud, notice }: {
  run: RunView; snapshot: Snapshot | undefined; story: Story | null; glyph: GuardianGlyphState; emote?: GuardianEmote | undefined;
  assetId: string | null; onSelect: (id: string) => void; targets?: ReadonlyMap<string, string> | undefined; hud: ReactNode; notice?: ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const affected = useMemo(() => new Set(story?.affected.map((entry) => entry.id)), [story]);
  const districts = useMemo(() => {
    const byDept = new Map<string, Asset[]>();
    for (const asset of snapshot?.assets ?? []) byDept.set(asset.deptId ?? '', [...(byDept.get(asset.deptId ?? '') ?? []), asset]);
    const named = run.org.departments.filter((d) => byDept.has(d.id)).map((d) => ({ id: d.id, name: d.name, assets: byDept.get(d.id)! }));
    const rest = byDept.get('');
    return rest ? [...named, { id: '', name: 'Other', assets: rest }] : named;
  }, [run.org.departments, snapshot]);
  const target = story?.target ? snapshot?.assets.find((a) => a.id === story.target) : undefined;
  const home = districts.find((d) => d.id === target?.deptId)?.id ?? districts[0]?.id ?? null;
  const patrolling = !target;

  useLayoutEffect(() => {
    const place = () => {
      const tile = home !== null ? tiles.current.get(home) : undefined;
      if (tile) setSpot({ x: tile.offsetLeft + 10, y: tile.offsetTop - 50 });
    };
    place();
    const observer = new ResizeObserver(place);
    if (grid.current) observer.observe(grid.current);
    return () => observer.disconnect();
  }, [home, districts.length]);

  const tick = snapshot?.tick ?? run.tick;
  return <section className="storyboard" data-testid="storyboard" data-tick={tick} data-run-id={run.id} data-stage={story?.stage ?? 'normal'} aria-label="Storyboard map">
    {notice}
    <div className="sb-scroll">
      <div className="sb-grid" ref={grid}>
        {districts.map((district) => {
          const hit = district.assets.filter((a) => health(a) < HEALTHY);
          const summary = districtHealth(district.assets, affected);
          const notable = summary.controlled + summary.recovered > 0;
          const calm = district.assets.filter((a) => health(a) >= HEALTHY && (affected.has(a.id) || controlsOf(a).length));
          const controlled = district.assets.filter((a) => controlsOf(a).length);
          const many = district.assets.length > 12;
          const shown = targets ? district.assets.filter((asset) => targets.has(asset.id)) : many ? [...hit, ...calm].slice(0, 6) : district.assets;
          const kinds = many ? [...district.assets.reduce((m, a) => m.set(assetIconFor(a.kind, a.id), (m.get(assetIconFor(a.kind, a.id)) ?? 0) + 1), new Map<string, number>())] : [];
          return <article key={district.id || 'other'} className="sb-tile" data-affected={hit.length > 0} data-recovering={hit.length === 0 && notable} data-controlled={controlled.length > 0} data-district={district.id}
            ref={(node) => { if (node) tiles.current.set(district.id, node); else tiles.current.delete(district.id); }}>
            <header>
              <h3>{district.name}</h3>
              {hit.length > 0
                ? <span className="sb-flag" data-tone="threat"><svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M12 3.500 21.500 20h-19z" fill="currentColor" /></svg>{hit.length} affected</span>
                : notable
                  ? <span className="sb-flag" data-tone="control">{summary.controlled > 0 ? `${summary.controlled} under control` : 'recovered'}</span>
                  : <span className="sb-flag" data-tone="healthy"><svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor" /></svg>Calm</span>}
            </header>
            {many && <ul className="sb-kinds" aria-label="Asset kinds">{kinds.map(([icon, count]) => <li key={icon} title={`${count} ${icon}`}><Icon name={icon as 'service'} size={14} />{count}</li>)}</ul>}
            <ul className="sb-assets">
              {shown.map((asset) => {
                const t = tone(asset);
                const controls = controlsOf(asset);
                return <li key={asset.id}><button type="button" className="sb-asset" data-tone={t} data-sandbox-target={targets?.has(asset.id)} data-hit={affected.has(asset.id)} aria-pressed={assetId === asset.id}
                  onClick={() => onSelect(asset.id)} title={`${asset.label}: ${word[t]}${controls.length ? ` · ${controls.map(controlWord).join(', ')}` : ''}`}>
                  <Icon name={assetIconFor(asset.kind, asset.id)} size={15} />
                  <span className="sb-name">{asset.label}</span>
                  {t !== 'ok' && <span className="sb-shape" aria-hidden="true">{shape[t]}</span>}
                  {controls.map((control) => <span key={control} className="sb-badge" data-control={control}><Icon name={CONTROL_ICON[control]} size={10} /><span className="visually-hidden">{controlWord(control)}</span></span>)}
                </button></li>;
              })}
              {many && hit.length + calm.length > shown.length && <li className="sb-more">+{hit.length + calm.length - shown.length} more {hit.length > shown.length ? 'affected' : 'under watch'}</li>}
            </ul>
          </article>;
        })}
        {spot && <div className="sb-guardian" style={{ transform: `translate(${spot.x}px, ${spot.y}px)` }} data-patrol={patrolling} aria-hidden="true">
          <GuardianGlyph state={glyph} emote={emote} size={52} />
        </div>}
      </div>
      {districts.length === 0 && <p className="sb-empty">Waiting for the first recorded tick{'…'}</p>}
    </div>
    {hud}
  </section>;
}
