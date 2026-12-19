import * as THREE from 'three';
import type { Batcher } from './architecture';
import { DISTRICT_HUES, STATUS, WORLD } from './palette';
import type { Quality, SceneFrame, SceneLayout } from './projection';

type District = SceneLayout['districts'][number];
type LayoutAsset = SceneLayout['assets'][number];
const { cream, navy, deep, slate, brass, leaf, leafLight, trunk, lamp } = WORLD;

export const hueFor = (index: number) => DISTRICT_HUES[index % DISTRICT_HUES.length]!;

/** Layered terrace, plaza, roads, light strips, circuit roots, landmark and neutral decor for one district. */
export function buildDistrict(b: Batcher, district: District, index: number, assets: readonly LayoutAsset[], quality: Quality, light: boolean) {
  const { x, z, width, depth } = district;
  const hue = hueFor(index);
  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  b.owner = -1;
  // Circuit roots hang under the terrace so the district reads as a floating island.
  b.part('round', x, -0.86, z, width * 0.86, 0.6, depth * 0.84, navy);
  if (!minimal) {
    for (const [dx, dz, s] of [[-0.28, -0.22, 1], [0.24, -0.15, 0.82], [0.0, 0.26, 0.92], [-0.12, 0.05, 0.6], [0.34, 0.28, 0.7]] as const) {
      const length = (1.2 + ((index + dx * 7) % 1 + 1) % 1 * 0.5) * s;
      b.part('cone', x + dx * width, -1.16 - length / 2, z + dz * depth, 0.55 * s, length, 0.55 * s, slate, false, 0, true);
      b.part('ball', x + dx * width, -1.18 - length, z + dz * depth, 0.14, 0.14, 0.14, hue.trim, true);
    }
  }
  b.part('round', x, -0.42, z, width * 0.97, 0.48, depth * 0.97, light ? 0x3f6a73 : 0x254b57);
  b.part('round', x, -0.12, z, width, 0.26, depth, hue.body);
  b.part('round', x, 0.015, z, width * 0.95, 0.06, depth * 0.94, light ? 0x4d7f86 : 0x365f66);
  // Edge light strips carry the district hue, never a status colour.
  for (const side of [-1, 1]) {
    b.part('box', x, -0.2, z + side * depth * 0.495, width * 0.9, 0.04, 0.035, hue.trim, true);
    b.part('box', x + side * width * 0.495, -0.2, z, 0.035, 0.04, depth * 0.9, hue.trim, true);
    b.part('box', x, 0.05, z + side * depth * 0.447, width * 0.78, 0.014, 0.025, 0x6eab9c);
    b.part('box', x + side * width * 0.447, 0.05, z, 0.025, 0.014, depth * 0.78, 0x6eab9c);
  }
  for (let i = -3; i <= 3; i++) {
    if (!minimal || i % 2 === 0) for (const side of [-1, 1]) b.part('box', x + i * width / 8.5, -0.5, z + side * depth * 0.5, 0.11, 0.17, 0.2, brass);
  }
  // Roads run along the gaps between plots so pathways read as streets.
  const xs = Array.from(new Set(assets.map((a) => a.x))).sort((p, q) => p - q);
  const zs = Array.from(new Set(assets.map((a) => a.z))).sort((p, q) => p - q);
  const gap = (values: number[]) => values.slice(1).map((value, i) => (value + values[i]!) / 2);
  for (const roadZ of [...gap(zs), z - depth * 0.5 + 0.55, z + depth * 0.5 - 0.5]) {
    b.part('box', x, 0.045, roadZ, width * 0.9, 0.012, 0.5, 0x284a56);
    if (!minimal) b.part('box', x, 0.055, roadZ, width * 0.82, 0.006, 0.025, 0x6e93a0);
  }
  for (const roadX of gap(xs)) {
    b.part('box', roadX, 0.045, z, 0.5, 0.012, depth * 0.9, 0x284a56);
    if (!minimal) b.part('box', roadX, 0.055, z, 0.025, 0.006, depth * 0.82, 0x6e93a0);
  }
  // Plaza and landmark holo-sign on the back edge.
  const plazaZ = z - depth / 2 + 0.55;
  b.part('hex', x, 0.07, plazaZ, 1.5, 0.05, 1.5, 0x8fb4b0, false, Math.PI / 6);
  b.part('hex', x, 0.1, plazaZ, 1.1, 0.03, 1.1, hue.trim, true, Math.PI / 6);
  b.part('cylinder', x, 0.9, plazaZ, 0.05, 1.7, 0.05, slate);
  landmark(b, index % 4, x, plazaZ, hue.sign);
  // Neutral decor: trees, lamps and shrubs. They are never status coloured.
  if (!minimal) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const tx = x + sx * (width / 2 - 0.5);
      const tz = z + sz * (depth / 2 - 0.5);
      if (assets.some((a) => Math.hypot(a.x - tx, a.z - tz) < 0.85)) continue;
      b.part('cylinder', tx, 0.07, tz, 0.5, 0.11, 0.5, 0x23494a);
      b.part('cylinder', tx, 0.3, tz, 0.08, 0.4, 0.08, trunk);
      b.part('crystal', tx, 0.66, tz, 0.62, 0.82, 0.58, sx === sz ? leaf : leafLight);
      if (cinematic) b.part('ball', tx + 0.2, 0.28, tz + 0.2, 0.26, 0.24, 0.26, leafLight);
    }
    for (let i = 0; i < Math.min(4, Math.ceil(width / 4)); i++) {
      const lx = x - width / 2 + 0.45 + i * (width - 0.9) / Math.max(1, Math.min(4, Math.ceil(width / 4)) - 1);
      const lz = z + depth / 2 - 0.3;
      b.part('cylinder', lx, 0.34, lz, 0.035, 0.55, 0.035, slate);
      b.part('ball', lx, 0.66, lz, 0.14, 0.14, 0.14, lamp, true);
    }
  }
}

/** Four distinct holo-sign silhouettes so neighbouring districts are recognisable from a distance. */
function landmark(b: Batcher, style: number, x: number, z: number, color: number) {
  const y = 2.25;
  b.part('ring', x, y, z, 1.1, 1, 1.1, color, true);
  if (style === 0) {
    b.part('crystal', x, y, z, 0.5, 0.78, 0.5, color, true);
    b.part('ring', x, y + 0.02, z, 0.7, 1, 0.7, color, true);
  } else if (style === 1) {
    for (let i = 0; i < 3; i++) b.part('hex', x, y - 0.22 + i * 0.22, z, 0.5 - i * 0.1, 0.1, 0.5 - i * 0.1, color, true, Math.PI / 6);
  } else if (style === 2) {
    b.part('cone', x, y, z, 0.6, 0.8, 0.6, color, true);
    b.part('ball', x, y + 0.5, z, 0.14, 0.14, 0.14, 0xffffff, true);
  } else {
    b.part('box', x, y, z, 0.5, 0.5, 0.05, color, true, Math.PI / 4);
    b.part('box', x, y, z, 0.05, 0.5, 0.5, color, true, Math.PI / 4);
  }
}

export interface HighwayPath {
  key: string;
  from: string;
  to: string;
  crossing: boolean;
  points: THREE.Vector3[];
  length: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Point at fraction u along a polyline. */
export function pointOn(path: HighwayPath, u: number, out = new THREE.Vector3()) {
  const scaled = Math.min(0.9999, Math.max(0, u)) * (path.points.length - 1);
  const i = Math.floor(scaled);
  const a = path.points[i]!;
  const c = path.points[i + 1]!;
  return out.set(lerp(a.x, c.x, scaled - i), lerp(a.y, c.y, scaled - i), lerp(a.z, c.z, scaled - i));
}

const STATE_COLOR: Record<'active' | 'idle' | 'interrupted', number> = { active: STATUS.healthy, idle: 0x2d6a72, interrupted: STATUS.threat };

/** Highways are ribbon meshes: a dark road bed plus a coloured flow strip, with one aggregated ribbon per district pair for far LOD. */
export function buildHighways(layout: SceneLayout, quality: Quality) {
  const assets = new Map(layout.assets.map((asset) => [asset.id, asset]));
  const districts = new Map(layout.districts.map((district) => [district.id, district]));
  const steps = quality === 'minimal' ? 6 : 14;
  const paths: HighwayPath[] = [];
  for (const edge of layout.edges) {
    const a = assets.get(edge.from);
    const c = assets.get(edge.to);
    if (!a || !c) continue;
    const dx = c.x - a.x;
    const dz = c.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) continue;
    const crossing = a.deptId !== c.deptId;
    const lift = crossing ? Math.min(2.4, 0.5 + length * 0.07) : 0;
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      const bow = Math.sin(t * Math.PI);
      return new THREE.Vector3(a.x + dx * t, (crossing ? 0.25 : 0.075) + lift * bow, a.z + dz * t);
    });
    paths.push({ key: `${edge.from}|${edge.to}`, from: edge.from, to: edge.to, crossing, points, length });
  }
  const ribbon = (list: { points: THREE.Vector3[]; width: number }[], lift: number) => {
    const positions: number[] = [];
    const index: number[] = [];
    let base = 0;
    const ranges: [number, number][] = [];
    for (const { points, width } of list) {
      const start = base;
      for (const [i, p] of points.entries()) {
        const next = points[Math.min(points.length - 1, i + 1)]!;
        const prev = points[Math.max(0, i - 1)]!;
        const tx = next.x - prev.x;
        const tz = next.z - prev.z;
        const l = Math.hypot(tx, tz) || 1;
        const nx = -tz / l * width / 2;
        const nz = tx / l * width / 2;
        positions.push(p.x + nx, p.y + lift, p.z + nz, p.x - nx, p.y + lift, p.z - nz);
        if (i < points.length - 1) {
          const v = base + i * 2;
          index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
      }
      base += points.length * 2;
      ranges.push([start, base]);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(positions.length).fill(1), 3));
    geometry.setIndex(index);
    return { geometry, ranges };
  };
  const bedColor = new THREE.Color(navy);
  const colorsOf = (geometry: THREE.BufferGeometry) => geometry.getAttribute('color') as THREE.BufferAttribute;
  const set = (list: HighwayPath[], bedWidth: number, flowWidth: number) => {
    const bed = ribbon(list.map((p) => ({ points: p.points, width: p.crossing ? bedWidth : bedWidth * 0.48 })), -0.012);
    const flow = ribbon(list.map((p) => ({ points: p.points, width: p.crossing ? flowWidth : flowWidth * 0.45 })), 0.028);
    for (let i = 0; i < colorsOf(bed.geometry).count; i++) colorsOf(bed.geometry).setXYZ(i, bedColor.r, bedColor.g, bedColor.b);
    return { list, bed, flow };
  };
  const local = set(paths.filter((p) => !p.crossing), 0.5, 0.2);
  const crossing = set(paths.filter((p) => p.crossing), 0.5, 0.2);
  // Aggregated far-LOD ribbons: one per district pair.
  const pairs = new Map<string, { from: District; to: District; keys: string[] }>();
  for (const path of paths) {
    if (!path.crossing) continue;
    const a = districts.get(assets.get(path.from)!.deptId)!;
    const c = districts.get(assets.get(path.to)!.deptId)!;
    const [from, to] = a.id < c.id ? [a, c] : [c, a];
    const key = `${from.id}|${to.id}`;
    const pair = pairs.get(key) ?? { from, to, keys: [] };
    pair.keys.push(path.key);
    pairs.set(key, pair);
  }
  const pairList = Array.from(pairs.values());
  const pairPaths = pairList.map(({ from, to, keys }) => {
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps;
      return new THREE.Vector3(lerp(from.x, to.x, t), 0.3 + Math.sin(t * Math.PI) * 1.2, lerp(from.z, to.z, t));
    });
    return { keys, from, path: { key: `${from.id}|${to.id}`, from: from.id, to: to.id, crossing: true, points, length: Math.hypot(to.x - from.x, to.z - from.z) } satisfies HighwayPath };
  });
  const aggregate = ribbon(pairPaths.map(({ path }) => ({ points: path.points, width: 0.9 })), 0.02);
  // Edge key -> the visible bundled ribbon it travels on, and whether the edge runs against the ribbon direction.
  const bundled = new Map<string, { path: HighwayPath; reversed: boolean }>();
  for (const { keys, from, path } of pairPaths) {
    for (const key of keys) {
      const edge = paths.find((candidate) => candidate.key === key);
      const start = edge ? districts.get(assets.get(edge.from)!.deptId) : undefined;
      bundled.set(key, { path, reversed: start ? start.id !== from.id : false });
    }
  }
  const mixed = new THREE.Color();
  return {
    paths,
    local, crossing,
    aggregateGeometry: aggregate.geometry,
    bundled,
    hasAggregate: pairList.length > 0,
    /** Recolour ribbons from the scoped edge states. Only 'active' edges carry packets. */
    update(edges: SceneFrame['edges']) {
      for (const { list, flow } of [local, crossing]) {
        const flowColors = colorsOf(flow.geometry);
        for (const [i, path] of list.entries()) {
          mixed.setHex(STATE_COLOR[edges.get(path.key) ?? 'idle']);
          const [s, e] = flow.ranges[i]!;
          for (let v = s; v < e; v++) flowColors.setXYZ(v, mixed.r, mixed.g, mixed.b);
        }
        flowColors.needsUpdate = true;
      }
      const aggColors = colorsOf(aggregate.geometry);
      for (const [i, pair] of pairList.entries()) {
        const states = pair.keys.map((key) => edges.get(key) ?? 'idle');
        mixed.setHex(STATE_COLOR[states.includes('interrupted') ? 'interrupted' : states.includes('active') ? 'active' : 'idle']);
        const [s, e] = aggregate.ranges[i]!;
        for (let v = s; v < e; v++) aggColors.setXYZ(v, mixed.r, mixed.g, mixed.b);
      }
      aggColors.needsUpdate = true;
    },
  };
}

