// Offline SVG charts for the research bench. Pure string builders (no DOM), safe in Node and in the browser.
// Colours come from CSS custom properties (--bw-*) with dark-theme fallbacks. Identity is never colour alone: every arm also
// has a marker shape and a text label. Output is deterministic (fixed number formatting). Fictional numerical game only.

export type MarkerShape = 'circle' | 'square' | 'diamond' | 'triangle' | 'triangle-down' | 'plus' | 'cross';
export interface ArmStyle { color: string; shape: MarkerShape }

const ARM_STYLES: Record<string, ArmStyle> = {
  none: { color: 'var(--bw-muted, #A3B8CA)', shape: 'square' },
  playbook: { color: 'var(--bw-defense, #6BA8FF)', shape: 'diamond' },
  adaptive: { color: 'var(--bw-healthy, #72DCC4)', shape: 'circle' },
  'diag-shutdown': { color: 'var(--bw-threat, #F06A85)', shape: 'triangle' },
  baseline: { color: 'var(--bw-investigate, #F1C675)', shape: 'triangle-down' },
  model: { color: 'var(--bw-adapt, #B29AF2)', shape: 'plus' },
  specialists: { color: 'var(--bw-defense, #6BA8FF)', shape: 'cross' },
  hybrid: { color: 'var(--bw-healthy, #72DCC4)', shape: 'plus' },
};
const FALLBACK_STYLE: ArmStyle = { color: 'var(--bw-muted, #A3B8CA)', shape: 'circle' };
/** Fixed style per arm id (colour follows the entity, never its rank). */
export const armStyle = (arm: string): ArmStyle => ARM_STYLES[arm] ?? FALLBACK_STYLE;

const TEXT = 'var(--bw-text, #E7EEF5)';
const TEXT2 = 'var(--bw-text2, #A3B8CA)';
const LINE = 'var(--bw-line, #324963)';
const SOFT = 'var(--bw-line-soft, #223149)';
const FONT = 'var(--bw-font, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif)';
const MONO = 'var(--bw-mono, "Cascadia Mono", Consolas, ui-monospace, monospace)';

const num = (n: number): string => {
  const r = Math.round(n * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
};
const signed = (n: number, digits = 1): string => (n > 0 ? '+' : '') + n.toFixed(digits).replace(/^-0\.0+$/, '0.0');
export const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const e = escapeXml;
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function quantileSorted(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function marker(shape: MarkerShape, cx: number, cy: number, r: number, color: string, opacity = 1): string {
  const f = `fill="${color}" fill-opacity="${num(opacity)}" stroke="var(--bw-surface, #142033)" stroke-width="1"`;
  switch (shape) {
    case 'square': return `<rect x="${num(cx - r)}" y="${num(cy - r)}" width="${num(2 * r)}" height="${num(2 * r)}" ${f}/>`;
    case 'diamond': return `<path d="M${num(cx)} ${num(cy - r * 1.25)}L${num(cx + r * 1.25)} ${num(cy)}L${num(cx)} ${num(cy + r * 1.25)}L${num(cx - r * 1.25)} ${num(cy)}Z" ${f}/>`;
    case 'triangle': return `<path d="M${num(cx)} ${num(cy - r * 1.2)}L${num(cx + r * 1.15)} ${num(cy + r)}L${num(cx - r * 1.15)} ${num(cy + r)}Z" ${f}/>`;
    case 'triangle-down': return `<path d="M${num(cx - r * 1.15)} ${num(cy - r)}L${num(cx + r * 1.15)} ${num(cy - r)}L${num(cx)} ${num(cy + r * 1.2)}Z" ${f}/>`;
    case 'plus': return `<path d="M${num(cx - r * 1.3)} ${num(cy)}H${num(cx + r * 1.3)}M${num(cx)} ${num(cy - r * 1.3)}V${num(cy + r * 1.3)}" stroke="${color}" stroke-opacity="${num(opacity)}" stroke-width="2.4" fill="none"/>`;
    case 'cross': return `<path d="M${num(cx - r)} ${num(cy - r)}L${num(cx + r)} ${num(cy + r)}M${num(cx + r)} ${num(cy - r)}L${num(cx - r)} ${num(cy + r)}" stroke="${color}" stroke-opacity="${num(opacity)}" stroke-width="2.4" fill="none"/>`;
    default: return `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" ${f}/>`;
  }
}

function open(id: string, w: number, h: number, title: string, desc: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${e(id)}-t ${e(id)}-d" style="width:100%;height:auto;max-width:${w}px" font-family='${FONT}' font-size="11">`
    + `<title id="${e(id)}-t">${e(title)}</title><desc id="${e(id)}-d">${e(desc)}</desc>`;
}

function legend(items: { arm: string; label: string }[], x: number, y: number): string {
  let out = '';
  let cx = x;
  for (const it of items) {
    const st = armStyle(it.arm);
    out += marker(st.shape, cx + 5, y, 4.5, st.color) + `<text x="${num(cx + 15)}" y="${num(y + 4)}" fill="${TEXT}" font-size="11">${e(it.label)}</text>`;
    cx += 26 + it.label.length * 6.4;
  }
  return out;
}

function noData(id: string, title: string, message: string): string {
  return `${open(id, 640, 80, title, message)}<text x="12" y="44" fill="${TEXT2}" font-size="12">${e(message)}</text></svg>`;
}

export interface ScoreStripArm { arm: string; label: string; scores: { seed: number; score: number }[] }
export interface ChartOptions { id?: string; title?: string; desc?: string; width?: number }

/** (a) One row per arm: a dot per seed (0-100 axis), median line and an IQR box. */
export function scoreStripChart(arms: ScoreStripArm[], opts: ChartOptions = {}): string {
  const id = opts.id ?? 'bw-strip';
  const title = opts.title ?? 'Score per arm';
  const ranked = arms.filter((a) => a.scores.length > 0);
  if (!ranked.length) return noData(id, title, 'No valid scores to chart.');
  const W = opts.width ?? 720, left = 190, right = 28, top = 40, rowH = 38, bottom = 34;
  const H = top + ranked.length * rowH + bottom;
  const px = (v: number) => left + (Math.max(0, Math.min(100, v)) / 100) * (W - left - right);
  const desc = opts.desc ?? `Score 0 to 100 for each seed, one row per arm. ${ranked.map((a) => { const s = a.scores.map((x) => x.score).sort((p, q) => p - q); return `${a.label}: n ${s.length}, median ${num(quantileSorted(s, 0.5))}`; }).join('; ')}.`;
  let out = open(id, W, H, title, desc);
  out += legend(ranked.map((a) => ({ arm: a.arm, label: a.label })), left, 16);
  for (const t of [0, 25, 50, 75, 100]) {
    out += `<line x1="${num(px(t))}" x2="${num(px(t))}" y1="${top - 6}" y2="${H - bottom + 2}" stroke="${t === 0 ? LINE : SOFT}" stroke-width="1"${t === 0 ? '' : ' stroke-dasharray="3 3"'}/>`
      + `<text x="${num(px(t))}" y="${H - 14}" fill="${TEXT2}" font-size="10" text-anchor="middle" font-family='${MONO}'>${t}</text>`;
  }
  out += `<text x="${num((left + W - right) / 2)}" y="${H - 2}" fill="${TEXT2}" font-size="10" text-anchor="middle">score (0-100, higher is better)</text>`;
  ranked.forEach((a, row) => {
    const cy = top + row * rowH + rowH / 2;
    const st = armStyle(a.arm);
    const sorted = a.scores.map((x) => x.score).sort((p, q) => p - q);
    const q1 = quantileSorted(sorted, 0.25), q3 = quantileSorted(sorted, 0.75), med = quantileSorted(sorted, 0.5);
    out += `<text x="${left - 10}" y="${num(cy - 2)}" fill="${TEXT}" font-size="12" text-anchor="end">${e(clip(a.label, 24))}</text>`
      + `<text x="${left - 10}" y="${num(cy + 11)}" fill="${TEXT2}" font-size="10" text-anchor="end" font-family='${MONO}'>n=${sorted.length} med ${num(med)}</text>`;
    out += `<rect x="${num(px(q1))}" y="${num(cy - 11)}" width="${num(Math.max(1, px(q3) - px(q1)))}" height="22" rx="3" fill="${st.color}" fill-opacity="0.16" stroke="${st.color}" stroke-width="1"/>`
      + `<line x1="${num(px(med))}" x2="${num(px(med))}" y1="${num(cy - 14)}" y2="${num(cy + 14)}" stroke="${TEXT}" stroke-width="2"/>`;
    const bySeed = [...a.scores].sort((p, q) => p.seed - q.seed);
    bySeed.forEach((s, i) => { out += marker(st.shape, px(s.score), cy + ((i % 3) - 1) * 5, 3.4, st.color, 0.9); });
  });
  return `${out}</svg>`;
}

export interface PairedDiffArm {
  arm: string; label: string;
  seeds: number[]; diffs: number[];
  mean: number | null; ci: [number, number] | null;
  wins: number; ties: number; losses: number;
}

/** (b) One panel per arm: bars of (arm - reference) per seed around 0, the bootstrap CI band and the mean line. Shared y scale. */
export function pairedDiffChart(input: { reference: string; referenceLabel?: string; arms: PairedDiffArm[] }, opts: ChartOptions = {}): string {
  const id = opts.id ?? 'bw-paired';
  const refLabel = input.referenceLabel ?? input.reference;
  const title = opts.title ?? `Paired score difference vs ${refLabel}`;
  const arms = input.arms.filter((a) => a.diffs.length > 0);
  if (!arms.length) return noData(id, title, 'No comparable paired seeds to chart.');
  const W = opts.width ?? 720, left = 64, right = 20, top = 50, panelH = 112, gap = 34;
  const H = top + arms.length * (panelH + gap);
  let D = 5;
  for (const a of arms) for (const v of [...a.diffs, ...(a.ci ?? [])]) D = Math.max(D, Math.abs(v));
  D = Math.ceil(D / 5) * 5;
  const py = (v: number, y0: number) => y0 + panelH / 2 - (Math.max(-D, Math.min(D, v)) / D) * (panelH / 2);
  const desc = opts.desc ?? `Per-seed score difference of each arm minus ${refLabel}, bars around zero with the 95 percent bootstrap interval of the mean. ${arms.map((a) => `${a.label}: mean ${a.mean === null ? 'n/a' : signed(a.mean)}, ${a.wins} wins ${a.ties} ties ${a.losses} losses over ${a.diffs.length} seeds`).join('; ')}.`;
  let out = open(id, W, H, title, desc);
  out += `<text x="${left}" y="16" fill="${TEXT2}" font-size="11">Bars: score difference per seed (above 0 = better than ${e(refLabel)}). Band: 95% CI of the mean. Line: mean.</text>`;
  arms.forEach((a, k) => {
    const y0 = top + k * (panelH + gap);
    const st = armStyle(a.arm);
    const plotW = W - left - right;
    const slot = plotW / a.diffs.length;
    const bw = Math.max(2, Math.min(18, slot - 2));
    const zero = py(0, y0);
    out += `<text x="${left}" y="${num(y0 - 8)}" fill="${TEXT}" font-size="12">${e(`${a.label} minus ${refLabel}`)}</text>`;
    out += `<text x="${W - right}" y="${num(y0 - 8)}" fill="${TEXT2}" font-size="10.5" text-anchor="end" font-family='${MONO}'>n=${a.diffs.length}  mean ${a.mean === null ? 'n/a' : signed(a.mean)}${a.ci ? ` [${signed(a.ci[0])}, ${signed(a.ci[1])}]` : ''}  W/T/L ${a.wins}/${a.ties}/${a.losses}</text>`;
    out += marker(st.shape, left - 48, y0 - 12, 4.5, st.color);
    for (const t of [-D, 0, D]) {
      out += `<line x1="${left}" x2="${W - right}" y1="${num(py(t, y0))}" y2="${num(py(t, y0))}" stroke="${t === 0 ? LINE : SOFT}" stroke-width="${t === 0 ? 1.5 : 1}"${t === 0 ? '' : ' stroke-dasharray="3 3"'}/>`
        + `<text x="${left - 6}" y="${num(py(t, y0) + 3)}" fill="${TEXT2}" font-size="10" text-anchor="end" font-family='${MONO}'>${t > 0 ? '+' : ''}${t}</text>`;
    }
    if (a.ci) {
      out += `<rect x="${left}" y="${num(py(a.ci[1], y0))}" width="${num(plotW)}" height="${num(Math.max(1, py(a.ci[0], y0) - py(a.ci[1], y0)))}" fill="${st.color}" fill-opacity="0.16"/>`;
    }
    a.diffs.forEach((d, i) => {
      const x = left + i * slot + (slot - bw) / 2;
      const y = py(d, y0);
      out += `<rect x="${num(x)}" y="${num(Math.min(y, zero))}" width="${num(bw)}" height="${num(Math.max(1, Math.abs(zero - y)))}" rx="1.5" fill="${st.color}" fill-opacity="${d < 0 ? 0.55 : 0.95}"${d < 0 ? ` stroke="${st.color}" stroke-width="1"` : ''}/>`;
    });
    if (a.mean !== null) out += `<line x1="${left}" x2="${W - right}" y1="${num(py(a.mean, y0))}" y2="${num(py(a.mean, y0))}" stroke="${TEXT}" stroke-width="1.6" stroke-dasharray="6 3"/>`;
    const first = a.seeds[0], last = a.seeds[a.seeds.length - 1];
    out += `<text x="${left}" y="${num(y0 + panelH + 13)}" fill="${TEXT2}" font-size="10" font-family='${MONO}'>seed ${first}</text>`
      + `<text x="${W - right}" y="${num(y0 + panelH + 13)}" fill="${TEXT2}" font-size="10" text-anchor="end" font-family='${MONO}'>seed ${last}</text>`;
  });
  return `${out}</svg>`;
}

export interface HistoryPoint { n: number; mean: number; lo: number | null; hi: number | null }
export interface HistoryArm { arm: string; label: string; points: (HistoryPoint | null)[] }

/** (c) Mean +/- 95% CI per arm across experiments (x = experiment order, oldest first). */
export function historyChart(input: { experiments: { id: string; label: string }[]; arms: HistoryArm[] }, opts: ChartOptions = {}): string {
  const id = opts.id ?? 'bw-history';
  const title = opts.title ?? 'Score history across experiments';
  const arms = input.arms.filter((a) => a.points.some((p) => p !== null));
  if (!input.experiments.length || !arms.length) return noData(id, title, 'No completed experiments with this preset to chart yet.');
  const k = input.experiments.length;
  const W = opts.width ?? 720, left = 48, right = 110, top = 44, H = 300, bottom = 52;
  const plotW = W - left - right, plotH = H - top - bottom;
  const px = (i: number) => left + (k === 1 ? plotW / 2 : (i / (k - 1)) * plotW);
  const py = (v: number) => top + plotH - (Math.max(0, Math.min(100, v)) / 100) * plotH;
  const desc = opts.desc ?? `Mean score with 95 percent interval per arm across ${k} experiment${k === 1 ? '' : 's'}. ${arms.map((a) => { const last = [...a.points].reverse().find((p) => p); return `${a.label}: latest mean ${last ? num(last.mean) : 'n/a'}`; }).join('; ')}.`;
  let out = open(id, W, H, title, desc);
  out += legend(arms.map((a) => ({ arm: a.arm, label: a.label })), left, 16);
  for (const t of [0, 25, 50, 75, 100]) {
    out += `<line x1="${left}" x2="${W - right}" y1="${num(py(t))}" y2="${num(py(t))}" stroke="${t === 0 ? LINE : SOFT}" stroke-width="1"${t === 0 ? '' : ' stroke-dasharray="3 3"'}/>`
      + `<text x="${left - 6}" y="${num(py(t) + 3)}" fill="${TEXT2}" font-size="10" text-anchor="end" font-family='${MONO}'>${t}</text>`;
  }
  const stepLabel = Math.max(1, Math.ceil(k / 12));
  input.experiments.forEach((ex, i) => {
    if (i % stepLabel === 0 || i === k - 1) out += `<text x="${num(px(i))}" y="${H - bottom + 16}" fill="${TEXT2}" font-size="10" text-anchor="middle" font-family='${MONO}'>${e(clip(ex.label, 12))}</text>`;
  });
  out += `<text x="${num(left + plotW / 2)}" y="${H - 6}" fill="${TEXT2}" font-size="10" text-anchor="middle">experiment (oldest to newest)</text>`;
  arms.forEach((a, ai) => {
    const st = armStyle(a.arm);
    const dx = (ai - (arms.length - 1) / 2) * 5;
    const pts = a.points.map((p, i) => (p ? { p, x: px(i) + dx } : null));
    const path = pts.filter((p): p is { p: HistoryPoint; x: number } => p !== null).map((p, j) => `${j === 0 ? 'M' : 'L'}${num(p.x)} ${num(py(p.p.mean))}`).join('');
    if (path.includes('L')) out += `<path d="${path}" fill="none" stroke="${st.color}" stroke-width="2" stroke-linejoin="round"/>`;
    for (const q of pts) {
      if (!q) continue;
      if (q.p.lo !== null && q.p.hi !== null) {
        out += `<path d="M${num(q.x)} ${num(py(q.p.lo))}V${num(py(q.p.hi))}M${num(q.x - 3)} ${num(py(q.p.lo))}H${num(q.x + 3)}M${num(q.x - 3)} ${num(py(q.p.hi))}H${num(q.x + 3)}" stroke="${st.color}" stroke-width="1.5" fill="none"/>`;
      }
      out += marker(st.shape, q.x, py(q.p.mean), 4, st.color);
    }
    const lastIdx = a.points.reduce((acc, p, i) => (p ? i : acc), -1);
    const lp = lastIdx >= 0 ? a.points[lastIdx]! : null;
    if (lp) out += `<text x="${num(px(lastIdx) + dx + 8)}" y="${num(py(lp.mean) + 3)}" fill="${TEXT}" font-size="10" font-family='${MONO}'>${e(clip(a.label, 10))} n=${lp.n}</text>`;
  });
  return `${out}</svg>`;
}
