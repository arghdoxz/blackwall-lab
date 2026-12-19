import { describe, expect, it } from 'vitest';
import { arcLerp, boundsOf, centerOf, cornersOf, coverage, fitDistance, frameBox, poseOf, positionOf } from '../src/cinematic/framing';

const districts = [
  { x: -9, z: -5, width: 12, depth: 8 }, { x: 8, z: -5, width: 12, depth: 8 }, { x: 0, z: 6, width: 14, depth: 9 },
];
const box = boundsOf(districts);
const target = centerOf(box);
const direction = { x: 0.88, y: 0.92, z: 1.24 };

describe('overview framing', () => {
  it('fits all districts and fills most of the viewport at several aspects', () => {
    for (const aspect of [16 / 9, 4 / 3, 1, 0.7]) {
      const framed = frameBox(cornersOf(box), target, direction, 37, aspect);
      const c = coverage(cornersOf(box), framed.target, direction, framed.distance, 37, aspect);
      expect(Math.max(c.width, c.height)).toBeGreaterThan(0.88);
      expect(Math.max(c.width, c.height)).toBeLessThanOrEqual(1.0001);
      expect(Math.max(Math.abs(c.minX), Math.abs(c.maxX), Math.abs(c.minY), Math.abs(c.maxY))).toBeLessThan(1);
    }
  });
  it('needs more distance for a narrower viewport and a larger organization', () => {
    const wide = fitDistance(cornersOf(box), target, direction, 37, 2);
    const narrow = fitDistance(cornersOf(box), target, direction, 37, 0.8);
    expect(narrow).toBeGreaterThan(wide);
    const big = boundsOf(districts.map((d) => ({ ...d, x: d.x * 3, z: d.z * 3 })));
    expect(fitDistance(cornersOf(big), centerOf(big), direction, 37, 1.6)).toBeGreaterThan(wide);
  });
  it('falls back to a default box with no districts', () => {
    expect(boundsOf([])).toMatchObject({ minX: -6, maxX: 6 });
  });
});

describe('spherical arcs', () => {
  it('round-trips a pose and interpolates the short way around', () => {
    const pose = poseOf({ x: 1, y: 2, z: 3 }, { x: 4, y: 8, z: 9 });
    const back = positionOf(pose);
    expect(back.x).toBeCloseTo(4); expect(back.y).toBeCloseTo(8); expect(back.z).toBeCloseTo(9);
    const a = { ...pose, theta: 3 };
    const b = { ...pose, theta: -3 };
    const mid = arcLerp(a, b, 0.5);
    expect(Math.abs(Math.abs(mid.theta) - Math.PI)).toBeLessThan(0.2);
    expect(arcLerp(a, b, 0).theta).toBeCloseTo(3);
    expect(arcLerp({ ...pose, radius: 10 }, { ...pose, radius: 40 }, 0.5).radius).toBeCloseTo(20);
  });
});
