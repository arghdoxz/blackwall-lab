// Seeded, serialisable RNG streams (sfc32 seeded via splitmix32). Pure: no Math.random / Date.
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function splitmix32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad) >>> 0;
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97) >>> 0;
    return (t ^ (t >>> 15)) >>> 0;
  };
}

export interface RngStreamInfo {
  name: string;
  seed: number;
}

export class Rng {
  readonly info: RngStreamInfo;
  private s: [number, number, number, number];

  constructor(baseSeed: number, name: string) {
    const seed = fnv1a(`${baseSeed}:${name}`);
    this.info = { name, seed };
    const sm = splitmix32(seed);
    this.s = [sm(), sm(), sm(), sm()];
    for (let i = 0; i < 12; i++) this.nextU32();
  }

  nextU32(): number {
    let [a, b, c, d] = this.s;
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    this.s = [a >>> 0, b >>> 0, c >>> 0, d];
    return t;
  }

  /** Inclusive integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + (this.nextU32() % (hi - lo + 1));
  }

  state(): number[] {
    return [...this.s];
  }
}
