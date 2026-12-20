// Pure statistics for the research bench: summaries, seeded bootstrap CI, paired differences. Deterministic.

export interface Summary { n: number; mean: number; sd: number | null; median: number; min: number; max: number; q1: number; q3: number }

export const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;

export function mean(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Sample standard deviation (n - 1); null below two values. */
export function sd(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

/** Linear-interpolated quantile (R type 7) of an ascending-sorted array. */
export function quantileSorted(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}
export function quantile(xs: readonly number[], q: number): number {
  return quantileSorted([...xs].sort((a, b) => a - b), q);
}
export const median = (xs: readonly number[]): number => quantile(xs, 0.5);
export const min = (xs: readonly number[]): number => Math.min(...xs);
export const max = (xs: readonly number[]): number => Math.max(...xs);

export function summarize(xs: readonly number[]): Summary | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const d = sd(xs);
  return {
    n: xs.length, mean: round4(mean(xs)), sd: d === null ? null : round4(d), median: round4(quantileSorted(s, 0.5)), min: round4(s[0]!), max: round4(s[s.length - 1]!),
    q1: round4(quantileSorted(s, 0.25)), q3: round4(quantileSorted(s, 0.75)),
  };
}

/** FNV-1a 32-bit hash of a string (seed material for the bootstrap). */
export function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** mulberry32: small deterministic PRNG returning [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const BOOTSTRAP_RESAMPLES = 10_000;

/** Percentile bootstrap 95% CI of the mean. Null below two values. Same inputs and seed text always give the same interval. */
export function bootstrapMeanCi(xs: readonly number[], seedText: string, resamples = BOOTSTRAP_RESAMPLES): [number, number] | null {
  const n = xs.length;
  if (n < 2) return null;
  const rnd = mulberry32(hashSeed(seedText));
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += xs[Math.floor(rnd() * n)]!;
    means[b] = s / n;
  }
  means.sort();
  return [round4(means[Math.floor(0.025 * resamples)]!), round4(means[Math.ceil(0.975 * resamples) - 1]!)];
}

export const TIE_EPSILON = 0.05;

export interface PairedStats {
  n: number;
  seeds: number[];
  diffs: number[];
  mean: number | null;
  ci: [number, number] | null;
  wins: number;
  ties: number;
  losses: number;
}

/** Per-seed differences arm - reference over the seeds both have. Tie when |diff| < 0.05. */
export function pairedDifferences(arm: ReadonlyMap<number, number>, ref: ReadonlyMap<number, number>, seedText: string): PairedStats {
  const seeds = [...arm.keys()].filter((s) => ref.has(s)).sort((a, b) => a - b);
  const diffs = seeds.map((s) => round4(arm.get(s)! - ref.get(s)!));
  let wins = 0, ties = 0, losses = 0;
  for (const d of diffs) { if (Math.abs(d) < TIE_EPSILON) ties++; else if (d > 0) wins++; else losses++; }
  return { n: seeds.length, seeds, diffs, mean: diffs.length ? round4(mean(diffs)) : null, ci: bootstrapMeanCi(diffs, seedText), wins, ties, losses };
}
