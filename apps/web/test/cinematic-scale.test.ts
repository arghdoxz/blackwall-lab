import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildHighways } from '../src/cinematic/district';
import { createGuardian, GUARDIAN_HEIGHT } from '../src/cinematic/guardian';
import { createMachine, currentPose } from '../src/cinematic/guardianState';
import { reactionMotion } from '../src/cinematic/reactions';
import type { SceneLayout } from '../src/cinematic/projection';

const layout: SceneLayout = {
  key: 'k', radius: 30,
  districts: [{ id: 'a', label: 'A', x: -8, z: 0, width: 8, depth: 8 }, { id: 'b', label: 'B', x: 8, z: 0, width: 8, depth: 8 }],
  assets: [{ id: 'a1', label: 'a1', kind: 'service', deptId: 'a', x: -8, z: 0 }, { id: 'b1', label: 'b1', kind: 'service', deptId: 'b', x: 8, z: 0 }],
  edges: [{ from: 'a1', to: 'b1' }, { from: 'b1', to: 'a1' }], workBridges: [],
};

function camera(distance: number) {
  const cam = new THREE.PerspectiveCamera(37, 16 / 9, 0.1, 500);
  cam.position.set(0, distance * 0.6, distance * 0.8);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  return cam;
}
const input = (cam: THREE.PerspectiveCamera) => ({ pose: currentPose(createMachine()), motion: reactionMotion('glance', 0), time: 1, dt: 0.016, reduced: true, camera: cam, attend: null, state: 'monitoring' as const, viewportHeight: 800 });

describe('guardian scale', () => {
  it('keeps a constant, modest world scale at every camera distance', () => {
    const scene = new THREE.Scene();
    const guardian = createGuardian(scene, layout, 'balanced');
    const scales = [8, 30, 90, 200].map((distance) => { guardian.update(input(camera(distance))); return guardian.root.scale.x; });
    expect(new Set(scales).size).toBe(1);
    expect(scales[0]).toBeLessThanOrEqual(1.1);
    expect(GUARDIAN_HEIGHT).toBeLessThan(3);
    guardian.dispose();
  });

  it('shows a constant-screen-size beacon only when the body would be small on screen', () => {
    const scene = new THREE.Scene();
    const guardian = createGuardian(scene, layout, 'balanced');
    const beacons = () => { const out: THREE.Object3D[] = []; guardian.root.traverse((o) => { if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && o.geometry instanceof THREE.OctahedronGeometry && o.parent === guardian.root) out.push(o); }); return out; };
    guardian.update(input(camera(10)));
    expect(beacons().some((b) => b.visible)).toBe(false);
    guardian.update(input(camera(120)));
    const far = beacons().find((b) => b.visible);
    expect(far).toBeDefined();
    const screenPixels = (mesh: THREE.Object3D, cam: THREE.PerspectiveCamera) => mesh.scale.x * 2 * 800 / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.position.distanceTo(guardian.root.position));
    const far120 = screenPixels(far!, camera(120));
    const far120Scale = far!.scale.x;
    guardian.update(input(camera(300)));
    const farther = beacons().find((b) => b.visible)!;
    // World size grows with distance so the beacon holds roughly the same on-screen size.
    expect(farther.scale.x).toBeGreaterThan(far120Scale);
    expect(Math.abs(screenPixels(farther, camera(300)) - far120)).toBeLessThan(far120 * 0.2);
    guardian.dispose();
  });
});

describe('bundled highway paths', () => {
  it('maps every crossing edge to the visible bundled ribbon, flagging reverse direction', () => {
    const highways = buildHighways(layout, 'balanced');
    expect(highways.hasAggregate).toBe(true);
    const forward = highways.bundled.get('a1|b1')!;
    const backward = highways.bundled.get('b1|a1')!;
    expect(forward.path).toBe(backward.path);
    expect(forward.reversed).toBe(false);
    expect(backward.reversed).toBe(true);
    // The ribbon runs between the two district centres, i.e. where the aggregate ribbon geometry is drawn.
    const points = forward.path.points;
    expect(points[0]!.x).toBeCloseTo(-8);
    expect(points.at(-1)!.x).toBeCloseTo(8);
  });
});
