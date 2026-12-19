import * as THREE from 'three';
import type { Quality, SceneFrame, SceneLayout } from './projection';

const ivory = 0xffeee0;
const dark = 0x122038;

const guardianPalettes: Record<SceneFrame['guardian']['state'], { color: number; eyeWidth: number; eyeHeight: number; spread: number; tilt: number }> = {
  monitoring: { color: 0x72dcc4, eyeWidth: 1, eyeHeight: 1, spread: 0, tilt: 0 },
  investigating: { color: 0xf1c675, eyeWidth: 1.1, eyeHeight: 0.75, spread: 0.22, tilt: 0.14 },
  waiting: { color: 0x98b6ff, eyeWidth: 0.95, eyeHeight: 0.48, spread: -0.13, tilt: -0.09 },
  evaluating: { color: 0xe8bdff, eyeWidth: 1.05, eyeHeight: 0.7, spread: 0.12, tilt: 0.11 },
  acting: { color: 0x6ba8ff, eyeWidth: 0.92, eyeHeight: 0.7, spread: 0.33, tilt: 0.2 },
  verifying: { color: 0xaad9ff, eyeWidth: 1.14, eyeHeight: 0.8, spread: 0.16, tilt: 0.06 },
  unsuccessful: { color: 0xf06a85, eyeWidth: 0.94, eyeHeight: 0.52, spread: -0.28, tilt: -0.2 },
  adaptation: { color: 0xb29af2, eyeWidth: 1.2, eyeHeight: 0.96, spread: 0.36, tilt: 0.16 },
  recovery: { color: 0x87f2b8, eyeWidth: 0.95, eyeHeight: 1.13, spread: 0.24, tilt: 0.04 },
  unavailable: { color: 0xa7b3c1, eyeWidth: 1.13, eyeHeight: 0.19, spread: -0.39, tilt: -0.13 },
};

function buildGuardian(parent: THREE.Group) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  parent.add(root);

  const shell = new THREE.MeshStandardMaterial({ color: ivory, roughness: 0.36, metalness: 0.22 });
  const plated = new THREE.MeshStandardMaterial({ color: 0x566785, roughness: 0.48, metalness: 0.28 });
  const visor = new THREE.MeshStandardMaterial({ color: dark, roughness: 0.26, metalness: 0.38 });
  const lamp = new THREE.MeshBasicMaterial({ color: 0x72dcc4 });
  const glass = new THREE.MeshBasicMaterial({ color: 0x72dcc4, transparent: true, opacity: 0.35, depthWrite: false });
  const sphere = new THREE.SphereGeometry(1, 24, 16);
  const facet = new THREE.OctahedronGeometry(1);
  const halo = new THREE.TorusGeometry(1, 0.026, 8, 56);
  function piece(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number, host = body) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    host.add(mesh);
    return mesh;
  }

  piece(sphere, shell, 0, 0.02, -0.05, 0.84, 0.7, 0.65);
  piece(sphere, plated, 0, -0.25, -0.05, 0.65, 0.48, 0.54);
  piece(sphere, visor, 0, 0.07, 0.43, 0.65, 0.4, 0.26);
  piece(sphere, shell, 0, -0.39, 0.34, 0.24, 0.27, 0.21);
  piece(sphere, visor, 0, -0.39, 0.5, 0.16, 0.16, 0.08);
  const core = piece(facet, lamp, 0, -0.39, 0.58, 0.085, 0.11, 0.075);
  const eyes = [-1, 1].map((side) => piece(sphere, lamp, side * 0.235, 0.11, 0.67, 0.1, 0.14, 0.026));
  const fins = [-1, 1].map((side) => {
    const fin = new THREE.Group();
    fin.position.set(side * 0.79, 0.12, -0.08);
    body.add(fin);
    piece(sphere, shell, side * 0.11, 0.18, 0, 0.165, 0.36, 0.115, fin);
    piece(sphere, glass, side * 0.18, 0.38, -0.025, 0.105, 0.28, 0.085, fin);
    return fin;
  });
  const fragments = Array.from({ length: 3 }, () => piece(facet, lamp, 0, 0, 0, 0.053, 0.085, 0.053, root));
  const hoverRing = piece(halo, glass, 0, -0.82, 0, 0.59, 0.59, 0.59, root);
  hoverRing.rotation.x = Math.PI / 2;

  return { root, body, lamp, glass, eyes, fins, fragments, core, hoverRing };
}

const effects = {
  uncertainty: { color: 0xf1c675, shape: 'ring' },
  integrity: { color: 0xf06a85, shape: 'shards' },
  availability: { color: 0xc673ae, shape: 'shell' },
  session: { color: 0xec8bac, shape: 'orbit' },
  transfer: { color: 0xffa170, shape: 'trail' },
  benign: { color: 0xffdc92, shape: 'ring' },
} as const;

export function createActors(scene: THREE.Scene, layout: SceneLayout, quality: Quality) {
  const group = new THREE.Group();
  scene.add(group);
  const familiar = buildGuardian(group);
  familiar.root.scale.setScalar(1.45);
  const assets = new Map(layout.assets.map((asset) => [asset.id, asset]));
  const districts = new Map(layout.districts.map((district) => [district.id, district]));
  const home = layout.districts.toSorted((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z)[0];
  const origin = new THREE.Vector3(home?.x ?? 0, 4.3, (home?.z ?? 0) + (home?.depth ?? 0) * 0.34);
  familiar.root.position.copy(origin);

  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  const staffLimit = minimal ? 24 : cinematic ? 88 : 48;
  const trafficLimit = minimal ? 32 : cinematic ? 192 : 100;
  const threatLimit = minimal ? 22 : cinematic ? 72 : 44;
  function pool(geometry: THREE.BufferGeometry, material: THREE.Material, limit: number) {
    const mesh = new THREE.InstancedMesh(geometry, material, limit);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  }
  const pedestrians = pool(new THREE.CapsuleGeometry(0.19, 0.23, 4, 8), new THREE.MeshStandardMaterial({ roughness: 0.56 }), staffLimit);
  const faces = pool(new THREE.SphereGeometry(0.145, 8, 6), new THREE.MeshStandardMaterial({ color: 0xffe7cb, roughness: 0.62 }), staffLimit);
  const packets = pool(new THREE.OctahedronGeometry(0.15), new THREE.MeshBasicMaterial({ color: 0x91f3d1 }), trafficLimit);
  const threats = pool(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial(), threatLimit);
  const rings = pool(new THREE.TorusGeometry(1, 0.045, 5, 24), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.72, depthWrite: false }), threatLimit);
  const signal = new THREE.Mesh(
    new THREE.TorusGeometry(1, 0.026, 6, 42),
    new THREE.MeshBasicMaterial({ color: 0x6ba8ff, transparent: true, opacity: 0.72, depthWrite: false }),
  );
  signal.rotation.x = -Math.PI / 2;
  signal.visible = false;
  group.add(signal);

  const transform = new THREE.Object3D();
  const color = new THREE.Color();
  const threatBodyColor = new THREE.Color(0x421e47);
  const goal = new THREE.Vector3();
  const activePaths = layout.edges.flatMap(({ from, to }, index) => {
    const a = assets.get(from);
    const b = assets.get(to);
    return a && b ? [{ key: `${from}|${to}`, a, b, phase: index * 0.618 }] : [];
  });
  const staffPalette = [0x61c3ae, 0x9d9be1, 0xdf9b75, 0x70a6db, 0xb6cc78];
  let initialized = false;
  let lastFrame: SceneFrame | undefined;
  let paths: typeof activePaths = [];

  function instance(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, angle = 0, horizontal = false) {
    transform.position.set(x, y, z);
    transform.scale.set(sx, sy, sz);
    transform.rotation.set(horizontal ? -Math.PI / 2 : 0, angle, angle * 0.24);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
  }

  function update(frame: SceneFrame, time: number, dt: number, reducedMotion: boolean) {
    if (frame !== lastFrame) {
      paths = activePaths.filter(({ key }) => frame.edges.get(key) === 'active').slice(0, trafficLimit);
      lastFrame = frame;
    }
    const t = reducedMotion ? 0 : time;
    const blend = reducedMotion || !initialized ? 1 : 1 - Math.exp(-4.2 * dt);
    initialized = true;
    const state = frame.guardian.state;
    const pose = guardianPalettes[state];
    const target = frame.guardian.target ? assets.get(frame.guardian.target) : undefined;
    goal.copy(origin);
    if (target) goal.set(target.x + 0.9, 3.85, target.z + 2.0);
    goal.y += Math.sin(t * 2.3) * 0.19;
    familiar.root.position.lerp(goal, blend);
    familiar.body.rotation.x = Math.sin(t * 1.7) * 0.08 + pose.tilt;
    familiar.body.rotation.y = (target ? -0.21 : 0.27) + Math.sin(t * 1.1) * 0.1;
    familiar.lamp.color.setHex(pose.color);
    familiar.glass.color.setHex(pose.color);
    familiar.core.rotation.y = t * 1.35;
    const blink = t > 0 && t % 4.8 > 4.63 ? 0.18 : 1;
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      familiar.eyes[i]!.scale.set(0.1 * pose.eyeWidth, 0.14 * pose.eyeHeight * blink, 0.026);
      familiar.eyes[i]!.rotation.z = side * -pose.tilt;
      familiar.fins[i]!.rotation.z = side * (-0.35 - pose.spread + Math.sin(t * 2.2 + i) * 0.08);
    }
    familiar.fragments.forEach((mesh, i) => {
      const phase = t * (state === 'waiting' ? 1.3 : 0.58) + i * (Math.PI * 2 / 3);
      mesh.position.set(Math.cos(phase) * 1.04, -0.15 + Math.sin(phase * 2) * 0.13, Math.sin(phase) * 0.62);
      mesh.rotation.set(phase, phase * 0.65, 0);
    });
    familiar.hoverRing.material.opacity = minimal ? 0.21 : 0.33;
    signal.visible = Boolean(target && ['investigating', 'acting', 'verifying', 'adaptation', 'recovery'].includes(state));
    if (signal.visible && target) {
      signal.position.set(target.x, 0.11, target.z);
      signal.scale.setScalar(1.65 + Math.sin(t * 2.8) * 0.24);
      signal.material.color.setHex(pose.color);
    }

    let staffCount = 0;
    for (const member of frame.staff) {
      if (staffCount >= staffLimit) break;
      const district = districts.get(member.deptId);
      if (!district) continue;
      const stop = member.target ? assets.get(member.target) : undefined;
      let ordinal = 0;
      for (const letter of member.id) ordinal = (ordinal * 31 + letter.charCodeAt(0)) % 1021;
      const phase = ordinal * 2.399;
      const progress = stop ? (1 - Math.cos(t * 0.9 + phase)) * 0.5 : 0;
      const startX = district.x + Math.cos(phase) * district.width * 0.28;
      const startZ = district.z + Math.sin(phase) * district.depth * 0.3;
      let x = THREE.MathUtils.lerp(startX, (stop?.x ?? startX) + 0.6, progress);
      let z = THREE.MathUtils.lerp(startZ, (stop?.z ?? startZ) + 1.1, progress);
      const destination = stop && stop.deptId !== member.deptId ? districts.get(stop.deptId) : undefined;
      if (destination && stop) {
        // The middle leg follows the same centerline as the district's work bridge.
        const leg = progress * 3;
        if (leg < 1) {
          x = THREE.MathUtils.lerp(startX, district.x, leg);
          z = THREE.MathUtils.lerp(startZ, district.z, leg);
        } else if (leg < 2) {
          x = THREE.MathUtils.lerp(district.x, destination.x, leg - 1);
          z = THREE.MathUtils.lerp(district.z, destination.z, leg - 1);
        } else {
          x = THREE.MathUtils.lerp(destination.x, stop.x + 0.6, leg - 2);
          z = THREE.MathUtils.lerp(destination.z, stop.z + 1.1, leg - 2);
        }
      }
      const stride = stop ? Math.abs(Math.sin(t * 7 + phase)) * 0.13 : 0;
      instance(pedestrians, staffCount, x, 0.31 + stride, z, 1, 1, 1);
      instance(faces, staffCount, x, 0.67 + stride, z, 1, 1, 1);
      pedestrians.setColorAt(staffCount, color.setHex(staffPalette[ordinal % staffPalette.length]!));
      staffCount++;
    }
    pedestrians.count = faces.count = staffCount;

    for (const [i, { a, b, phase }] of paths.entries()) {
      const u = (phase + t * 0.43) % 1;
      instance(packets, i, THREE.MathUtils.lerp(a.x, b.x, u), 0.25, THREE.MathUtils.lerp(a.z, b.z, u), 1, 0.8, 1, u * 4);
    }
    packets.count = paths.length;

    let shards = 0;
    let circles = 0;
    for (const incident of frame.incidents) {
      const asset = assets.get(incident.target);
      if (!asset) continue;
      const effect = effects[incident.kind];
      color.setHex(effect.color);
      if (effect.shape !== 'shards' && circles < threatLimit) {
        const radius = effect.shape === 'shell' ? 1.5 : 1.25;
        instance(rings, circles, asset.x, effect.shape === 'shell' ? 0.78 : 0.2, asset.z, radius, radius, radius, 0, true);
        rings.setColorAt(circles++, color);
      }
      // The creature silhouette identifies privileged opposition. Ambient symptoms
      // keep their abstract markers in both views.
      if (incident.privileged && incident.kind !== 'benign' && shards + 3 <= threatLimit) {
        const x = asset.x + 0.75;
        const y = 1.75 + Math.sin(t * 2 + x) * 0.16;
        const z = asset.z + 0.38;
        instance(threats, shards, x, y, z, 0.5, 0.43, 0.35, Math.sin(t * 1.7) * 0.4);
        threats.setColorAt(shards++, threatBodyColor);
        for (const side of [-1, 1]) {
          instance(threats, shards, x + side * 0.16, y + 0.045, z + 0.26, 0.062, 0.065, 0.07);
          threats.setColorAt(shards++, color);
        }
      }
      const amount = effect.shape === 'ring' ? 0 : minimal ? 2 : 4;
      for (let i = 0; i < amount && shards < threatLimit; i++) {
        const phase = i * 1.61 + t * 1.4;
        const radius = effect.shape === 'orbit' ? 0.95 : 0.65 + i * 0.15;
        const height = effect.shape === 'shell' ? 0.58 : 1.18 + Math.sin(phase * 1.7) * 0.3;
        instance(threats, shards, asset.x + Math.cos(phase) * radius, height, asset.z + Math.sin(phase) * radius, 0.2, effect.shape === 'shards' ? 0.52 : 0.18, 0.2, phase);
        threats.setColorAt(shards++, color);
      }
    }
    threats.count = shards;
    rings.count = circles;
    for (const mesh of [pedestrians, faces, packets, threats, rings]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  function dispose() {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object instanceof THREE.InstancedMesh) object.dispose();
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    group.removeFromParent();
  }

  return { guardian: familiar.root, update, dispose };
}
