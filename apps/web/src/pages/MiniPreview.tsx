import type { OrgPreview } from '../api';

const KIND_SHAPE: Record<string, string> = { service: 'c', records: 's', backup: 's', workstation: 't', worker: 't', session: 'c', device: 't' };
const PALETTE = ['var(--c-healthy)', 'var(--c-defense)', 'var(--c-investigate)', 'var(--c-adapt)', 'var(--c-threat)'];

/** Schematic preview from the preview counts only: districts as tiles, asset kinds as dots spread evenly. */
export function MiniPreview({ preview }: { preview: OrgPreview }) {
  const kinds = Object.entries(preview.assetsByKind);
  const districts = Math.max(1, Math.min(preview.departments, 8));
  const dots: { kind: string; ci: number }[] = [];
  kinds.forEach(([kind], ci) => { for (let i = 0; i < (preview.assetsByKind[kind] ?? 0); i += 1) dots.push({ kind, ci }); });
  const cols = Math.min(districts, 4);
  const rows = Math.ceil(districts / cols);
  const W = 300, H = rows * 70 + 8, tw = (W - 8 * (cols + 1)) / cols, th = 62;
  const perTile = Math.ceil(dots.length / districts);
  return <figure className="mini-preview">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Schematic of ${preview.departments} districts and ${preview.assets} assets`}>
      {Array.from({ length: districts }, (_, d) => {
        const x = 8 + (d % cols) * (tw + 8), y = 8 + Math.floor(d / cols) * 70;
        const mine = dots.slice(d * perTile, (d + 1) * perTile);
        const shown = mine.slice(0, 60);
        const n = shown.length;
        // Spread the dots over the whole tile: columns chosen from the tile's aspect, spacing stretched to fill it.
        const innerW = tw - 20, innerH = th - 24;
        const cols2 = Math.max(1, Math.min(n, Math.round(Math.sqrt(n * innerW / innerH))));
        const rows2 = Math.max(1, Math.ceil(n / cols2));
        const dx = cols2 > 1 ? innerW / (cols2 - 1) : 0, dy = rows2 > 1 ? innerH / (rows2 - 1) : 0;
        return <g key={d}>
          <rect x={x} y={y} width={tw} height={th} rx="6" className="mp-tile" />
          <text x={x + 7} y={y + 11} className="mp-label">District {d + 1}</text>
          {shown.map((dot, i) => <circle key={i} cx={x + 10 + (cols2 > 1 ? (i % cols2) * dx : innerW / 2)} cy={y + 20 + (rows2 > 1 ? Math.floor(i / cols2) * dy : innerH / 2)} r="2.600" fill={PALETTE[dot.ci % PALETTE.length]!} data-shape={KIND_SHAPE[dot.kind] ?? 'c'} />)}
        </g>;
      })}
    </svg>
    <figcaption className="small muted">
      {kinds.map(([k], ci) => <span key={k} className="mp-key"><i style={{ background: PALETTE[ci % PALETTE.length]! }} />{k}</span>)}
      <span className="mp-note"> Schematic: kinds spread evenly across {preview.departments} districts.</span>
    </figcaption>
  </figure>;
}
