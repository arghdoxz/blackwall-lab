import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { WORLD } from './palette';
import type { Quality } from './projection';

export type Shape = 'box' | 'round' | 'cylinder' | 'hex' | 'ball' | 'dome' | 'cone' | 'ring' | 'crystal' | 'capsule';
export interface Part {
  shape: Shape; x: number; y: number; z: number; sx: number; sy: number; sz: number; color: number;
  glow: boolean; angle: number; flip: boolean; owner: number;
}

/** Collects instanced parts. The owner index ties a part to an asset so LOD, shake and tint can rewrite it later. */
export class Batcher {
  readonly batches = new Map<string, { shape: Shape; glow: boolean; parts: Part[] }>();
  owner = -1;
  part(shape: Shape, x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, glow = false, angle = 0, flip = false) {
    const key = shape + (glow ? '+' : '');
    let batch = this.batches.get(key);
    if (!batch) { batch = { shape, glow, parts: [] }; this.batches.set(key, batch); }
    batch.parts.push({ shape, x, y, z, sx, sy, sz, color, glow, angle, flip, owner: this.owner });
  }
}

export function makeGeometries(quality: Quality): Record<Shape, THREE.BufferGeometry> {
  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  const ring = new THREE.TorusGeometry(0.5, 0.05, 5, minimal ? 12 : 28).rotateX(Math.PI / 2);
  return {
    box: new THREE.BoxGeometry(),
    round: minimal ? new THREE.BoxGeometry() : new RoundedBoxGeometry(1, 1, 1, cinematic ? 3 : 2, 0.14),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, minimal ? 8 : 18),
    hex: new THREE.CylinderGeometry(0.5, 0.5, 1, 6),
    ball: new THREE.SphereGeometry(0.5, minimal ? 8 : 16, minimal ? 6 : 10),
    dome: new THREE.SphereGeometry(0.5, minimal ? 8 : 18, minimal ? 4 : 8, 0, Math.PI * 2, 0, Math.PI / 2),
    cone: new THREE.ConeGeometry(0.5, 1, minimal ? 6 : 14),
    ring,
    crystal: new THREE.IcosahedronGeometry(0.5),
    capsule: new THREE.CapsuleGeometry(0.5, 0.7, minimal ? 2 : 4, minimal ? 6 : 10),
  };
}

export interface Recipe { height: number; /** Top of the tallest visible element for labels and picking. */ top: number }
export interface RecipeContext { b: Batcher; x: number; z: number; body: number; trim: number; quality: Quality; id: string }

const { cream, navy, deep, slate, brass } = WORLD;
const MINT = 0x91ffe1;
const WARM = 0xffd9a0;

function plinth({ b, x, z, body, trim }: RecipeContext, w = 1.04, d = 1.0) {
  b.part('round', x, 0.09, z, w, 0.13, d, navy);
  b.part('round', x, 0.165, z, w - 0.1, 0.09, d - 0.1, body);
  b.part('box', x, 0.215, z + d / 2 - 0.05, w - 0.3, 0.014, 0.025, trim, true);
}

/** Processing facility: stepped rack stack, cooling fins and a roof beacon. */
function service(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 1.14, 0.98);
  b.part('round', x, 0.52, z, 1.04, 0.62, 0.82, cream);
  b.part('round', x, 0.98, z - 0.06, 0.82, 0.32, 0.62, cream);
  b.part('round', x, 1.2, z - 0.08, 0.64, 0.14, 0.5, body);
  b.part('round', x, 0.46, z + 0.425, 0.8, 0.4, 0.04, deep);
  for (let s = -1; s <= 1; s++) b.part('box', x + s * 0.24, 0.5, z + 0.455, 0.15, 0.08, 0.02, MINT, true);
  b.part('box', x, 0.34, z + 0.455, 0.6, 0.03, 0.02, trim, true);
  b.part('box', x, 0.98, z + 0.26, 0.5, 0.1, 0.03, deep);
  b.part('box', x, 0.98, z + 0.28, 0.34, 0.03, 0.02, MINT, true);
  for (let f = 0; f < 4; f++) b.part('box', x + 0.54, 0.4 + f * 0.0, z - 0.3 + f * 0.2, 0.05, 0.5, 0.07, slate);
  for (let f = 0; f < 4; f++) b.part('box', x - 0.54, 0.4, z - 0.3 + f * 0.2, 0.05, 0.5, 0.07, slate);
  b.part('cylinder', x + 0.2, 1.46, z - 0.1, 0.05, 0.4, 0.05, navy);
  b.part('ball', x + 0.2, 1.7, z - 0.1, 0.15, 0.15, 0.15, trim, true);
  return { height: 1.3, top: 1.8 };
}

/** Security checkpoint arch used by the id-* services. */
function checkpoint(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 1.1, 0.9);
  for (const s of [-1, 1]) {
    b.part('round', x + s * 0.4, 0.62, z, 0.22, 0.95, 0.3, cream);
    b.part('round', x + s * 0.4, 0.34, z + 0.17, 0.26, 0.1, 0.1, body);
  }
  b.part('round', x, 1.18, z, 1.06, 0.2, 0.34, cream);
  b.part('round', x, 1.3, z, 0.8, 0.07, 0.26, body);
  b.part('box', x, 0.66, z, 0.58, 0.84, 0.03, trim, true);
  b.part('box', x, 1.08, z + 0.18, 0.5, 0.04, 0.02, MINT, true);
  b.part('ball', x, 1.46, z, 0.14, 0.14, 0.14, trim, true);
  b.part('round', x + 0.62, 0.4, z + 0.28, 0.2, 0.42, 0.2, navy);
  b.part('ball', x + 0.62, 0.66, z + 0.28, 0.1, 0.1, 0.1, trim, true);
  return { height: 1.3, top: 1.6 };
}

/** Hexagonal data vault with band rings and a glowing core window. */
function vault(c: RecipeContext, tall: boolean): Recipe {
  const { b, x, z, trim, body } = c;
  const h = tall ? 1.18 : 0.96;
  plinth(c, 1.0, 1.0);
  b.part('hex', x, 0.22 + h / 2, z, 0.82, h, 0.82, cream, false, Math.PI / 6);
  for (const t of [0.28, 0.62, 0.92]) b.part('hex', x, 0.22 + h * t, z, 0.9, 0.065, 0.9, t === 0.62 ? trim : body, false, Math.PI / 6);
  b.part('box', x, 0.22 + h * 0.45, z + 0.37, 0.34, 0.3, 0.03, deep);
  b.part('box', x, 0.22 + h * 0.45, z + 0.393, 0.24, 0.2, 0.02, tall ? MINT : trim, true);
  b.part('hex', x, 0.22 + h + 0.04, z, 0.7, 0.09, 0.7, body, false, Math.PI / 6);
  b.part('hex', x, 0.22 + h + 0.14, z, 0.34, 0.12, 0.34, trim, true, Math.PI / 6);
  if (tall) b.part('cylinder', x, 0.22 + h + 0.38, z, 0.03, 0.36, 0.03, slate);
  return { height: h + 0.3, top: h + 0.6 };
}

/** Shielded silo with a dome cap. */
function silo(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 1.0, 1.0);
  b.part('cylinder', x, 0.8, z, 0.74, 1.2, 0.74, cream);
  for (const t of [0.38, 0.78, 1.18]) b.part('cylinder', x, t, z, 0.8, 0.07, 0.8, t === 0.78 ? trim : body);
  b.part('dome', x, 1.4, z, 0.8, 0.62, 0.8, body);
  b.part('dome', x, 1.4, z, 0.55, 0.42, 0.55, trim, true);
  b.part('ring', x, 0.2, z, 1.0, 1, 1.0, trim, true);
  for (const s of [-1, 1]) b.part('round', x + s * 0.48, 0.42, z, 0.12, 0.5, 0.26, slate);
  b.part('box', x, 0.58, z + 0.37, 0.18, 0.22, 0.03, MINT, true);
  return { height: 1.6, top: 1.9 };
}

/** Workspace pod: desk, screen and a tiny seated inhabitant. */
function pod(c: RecipeContext, window: boolean): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 1.04, 1.0);
  b.part('round', x, 0.27, z - 0.05, 0.9, 0.12, 0.86, cream);
  b.part('round', x, 0.62, z + 0.18, 0.78, 0.06, 0.4, body);
  b.part('box', x - 0.34, 0.45, z + 0.18, 0.05, 0.3, 0.05, slate);
  b.part('box', x + 0.34, 0.45, z + 0.18, 0.05, 0.3, 0.05, slate);
  b.part('round', x, 0.9, z + 0.2, 0.5, 0.34, 0.05, navy, false, 0);
  b.part('box', x, 0.9, z + 0.23, 0.42, 0.26, 0.02, window ? MINT : trim, true);
  b.part('capsule', x, 0.62, z - 0.2, 0.2, 0.2, 0.2, trim);
  b.part('ball', x, 0.9, z - 0.2, 0.17, 0.17, 0.17, 0xf2d3b5);
  b.part('round', x, 0.52, z - 0.38, 0.34, 0.1, 0.12, deep);
  b.part('cylinder', x - 0.36, 0.76, z - 0.1, 0.03, 0.26, 0.03, slate);
  b.part('ball', x - 0.36, 0.92, z - 0.1, 0.1, 0.1, 0.1, WARM, true);
  return { height: 1.05, top: 1.2 };
}

/** Session: a small capsule inhabitant token with a halo. */
function token(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  b.part('cylinder', x, 0.07, z, 0.7, 0.1, 0.7, navy);
  b.part('cylinder', x, 0.14, z, 0.58, 0.05, 0.58, body);
  b.part('capsule', x, 0.52, z, 0.38, 0.5, 0.34, trim);
  b.part('ball', x, 0.82, z, 0.3, 0.3, 0.3, 0xf2d3b5);
  b.part('box', x, 0.84, z + 0.13, 0.2, 0.05, 0.03, deep);
  b.part('ring', x, 1.08, z, 0.5, 1, 0.5, 0xfff2c7, true);
  return { height: 0.95, top: 1.2 };
}

/** Kiosk: slim body, awning and a lit screen. */
function kiosk(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 0.9, 0.9);
  b.part('round', x, 0.56, z, 0.5, 0.8, 0.42, cream);
  b.part('round', x, 0.7, z + 0.2, 0.4, 0.38, 0.05, navy);
  b.part('box', x, 0.7, z + 0.225, 0.32, 0.3, 0.02, MINT, true);
  b.part('round', x, 1.04, z + 0.04, 0.66, 0.1, 0.6, body);
  b.part('box', x, 0.36, z + 0.215, 0.26, 0.05, 0.02, trim, true);
  b.part('ball', x + 0.26, 1.16, z - 0.14, 0.1, 0.1, 0.1, trim, true);
  return { height: 1.1, top: 1.3 };
}

/** Workshop: hall with a sawtooth roof, conveyor and a gear. */
function workshop(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 1.18, 1.0);
  b.part('round', x - 0.08, 0.5, z - 0.1, 0.9, 0.58, 0.66, cream);
  for (const s of [-0.3, 0.1]) b.part('round', x + s, 0.92, z - 0.1, 0.34, 0.26, 0.64, body);
  b.part('box', x + 0.1, 0.9, z + 0.23, 0.26, 0.14, 0.02, MINT, true);
  b.part('round', x, 0.27, z + 0.4, 1.06, 0.1, 0.26, slate);
  b.part('box', x, 0.33, z + 0.4, 0.96, 0.025, 0.14, trim, true);
  b.part('cylinder', x + 0.4, 0.8, z - 0.34, 0.16, 0.7, 0.16, navy);
  b.part('hex', x - 0.42, 0.9, z + 0.14, 0.34, 0.06, 0.34, trim, false, 0);
  b.part('ring', x - 0.42, 0.94, z + 0.14, 0.34, 1, 0.34, cream);
  b.part('box', x - 0.42, 0.95, z + 0.14, 0.42, 0.04, 0.05, cream);
  b.part('box', x - 0.42, 0.95, z + 0.14, 0.05, 0.04, 0.42, cream);
  return { height: 1.2, top: 1.4 };
}

/** Archive cabinet with drawers. */
function cabinet(c: RecipeContext): Recipe {
  const { b, x, z, trim, body } = c;
  plinth(c, 0.96, 0.9);
  b.part('round', x, 0.68, z, 0.7, 0.96, 0.52, cream);
  for (let d = 0; d < 3; d++) {
    const y = 0.4 + d * 0.3;
    b.part('round', x, y, z + 0.265, 0.6, 0.24, 0.03, body);
    b.part('box', x, y, z + 0.29, 0.22, 0.04, 0.02, d === 1 ? trim : MINT, true);
  }
  b.part('round', x, 1.2, z, 0.76, 0.08, 0.58, trim);
  b.part('box', x + 0.2, 1.3, z - 0.1, 0.12, 0.1, 0.16, brass);
  return { height: 1.25, top: 1.4 };
}

const recipes: Record<string, (c: RecipeContext) => Recipe> = {
  service: service, records: (c) => vault(c, false), dataset: (c) => vault(c, true), backup: silo, workstation: (c) => pod(c, false),
  session: token, device: kiosk, worker: workshop, process: workshop, file: cabinet,
};

/** Adds one asset's parts and returns its extents. Unknown kinds fall back to the service facility. */
export function buildAsset(context: RecipeContext, kind: string): Recipe {
  if (kind === 'service' && context.id.startsWith('id-')) return checkpoint(context);
  return (recipes[kind] ?? service)(context);
}
