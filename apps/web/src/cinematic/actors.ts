import * as THREE from 'three';
import { STATUS } from './palette';
import type { Quality, SceneFrame, SceneLayout } from './projection';
import type { HighwayPath } from './district';
import { pointOn } from './district';

type Pool = THREE.InstancedMesh;
const SKIN = 0xf2d3b5;

const threatKinds = {
  uncertainty: STATUS.investigate, integrity: STATUS.threat, availability: 0xc673ae, session: 0xec8bac, transfer: 0xffa170, benign: 0xffdc92,
} as const;

/**
 * Population: inhabitants tied to real staff and job state, packets only on edges whose projected state is 'active',
 * ambient motes (monochrome, tiny, non-directional) and, in the observer view only, privileged creature silhouettes.
 */
export function createActors(scene: THREE.Scene, layout: SceneLayout, quality: Quality, paths: ReadonlyMap<string, HighwayPath>, bundledPaths: ReadonlyMap<string, { path: HighwayPath; reversed: boolean }> = new Map()) {
  const group = new THREE.Group();
  scene.add(group);
  const assets = new Map(layout.assets.map((asset) => [asset.id, asset]));
  const districts = new Map(layout.districts.map((district) => [district.id, district]));
  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  const staffLimit = minimal ? 24 : cinematic ? 88 : 52;
  const trafficLimit = minimal ? 32 : cinematic ? 192 : 110;
  const threatLimit = minimal ? 12 : cinematic ? 40 : 24;
  const moteLimit = minimal ? 0 : cinematic ? 150 : 70;
  const queuedLimit = minimal ? 12 : 36;

  function pool(geometry: THREE.BufferGeometry, material: THREE.Material, limit: number): Pool {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, limit));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  }
  const bodies = pool(new THREE.CapsuleGeometry(0.17, 0.22, 3, 8), new THREE.MeshStandardMaterial({ roughness: 0.6 }), staffLimit);
  const heads = pool(new THREE.SphereGeometry(0.14, 8, 6), new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.62 }), staffLimit);
  const packets = pool(new THREE.OctahedronGeometry(0.13), new THREE.MeshBasicMaterial({ color: 0xb9ffe9 }), trafficLimit);
  const queued = pool(new THREE.BoxGeometry(0.17, 0.17, 0.17), new THREE.MeshBasicMaterial({ color: 0x8a5a68 }), queuedLimit);
  const creatures = pool(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial(), threatLimit * 4);
  let motes: THREE.Points | null = null;
  const motePositions = new Float32Array(moteLimit * 3);
  if (moteLimit) {
    const geometry = new THREE.BufferGeometry();
    const span = layout.radius * 1.5;
    for (let i = 0; i < moteLimit; i++) {
      const a = i * 2.399963;
      const r = Math.sqrt((i + 0.5) / moteLimit) * span;
      motePositions.set([Math.cos(a) * r, 0.6 + ((i * 0.618) % 1) * 3.4, Math.sin(a) * r * 0.8], i * 3);
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(motePositions.slice(), 3));
    motes = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xcfe0e8, size: 0.045, transparent: true, opacity: 0.38, depthWrite: false, sizeAttenuation: true }));
    motes.frustumCulled = false;
    group.add(motes);
  }

  const transform = new THREE.Object3D();
  const color = new THREE.Color();
  const palette = [0x61c3ae, 0x9d9be1, 0xdf9b75, 0x70a6db, 0xb6cc78];
  const creatureBody = new THREE.Color(0x321a3c);
  let lastFrame: SceneFrame | undefined;
  let flowing: { path: HighwayPath; phase: number }[] = [];
  let stalled: { path: HighwayPath; slot: number }[] = [];
  let affected = new Set<string>();
  const cheering = new Map<string, number>();
  let cheerKey = '';
  const point = new THREE.Vector3();

  function put(mesh: Pool, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0, rz = 0) {
    transform.position.set(x, y, z);
    transform.scale.set(sx, sy, sz);
    transform.rotation.set(0, ry, rz);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
  }

  /** `bundled` is true while the world draws one ribbon per district pair; packets then ride that visible ribbon. */
  function update(frame: SceneFrame, time: number, reduced: boolean, bundled = false) {
    const t = reduced ? 0 : time;
    if (frame !== lastFrame) {
      const active = layout.edges.flatMap(({ from, to }, index) => frame.edges.get(`${from}|${to}`) === 'active' && paths.get(`${from}|${to}`)
        ? [{ path: paths.get(`${from}|${to}`)!, phase: index * 0.618 }] : []);
      flowing = active.slice(0, trafficLimit);
      stalled = layout.edges.flatMap(({ from, to }) => frame.edges.get(`${from}|${to}`) === 'interrupted' && paths.get(`${from}|${to}`)
        ? [0, 1, 2].map((slot) => ({ path: paths.get(`${from}|${to}`)!, slot })) : []).slice(0, queuedLimit);
      affected = new Set(Array.from(frame.stage.damage.keys()));
      for (const [id, asset] of frame.assets) if (asset.restricted || asset.quarantined || asset.suspended) affected.add(id);
      const key = `${frame.tick}:${frame.stage.restoredTargets.join(',')}`;
      if (key !== cheerKey) {
        cheerKey = key;
        for (const id of frame.stage.restoredTargets) cheering.set(assets.get(id)?.deptId ?? '', time);
      }
      lastFrame = frame;
    }

    let n = 0;
    for (const member of frame.staff) {
      if (n >= staffLimit) break;
      const district = districts.get(member.deptId);
      if (!district) continue;
      const stop = member.target ? assets.get(member.target) : undefined;
      let ordinal = 0;
      for (const letter of member.id) ordinal = (ordinal * 31 + letter.charCodeAt(0)) % 1021;
      const phase = ordinal * 2.399;
      const blocked = Boolean(member.target && affected.has(member.target));
      const progress = stop ? (blocked ? 0.28 : (1 - Math.cos(t * 0.9 + phase)) * 0.5) : 0;
      const startX = district.x + Math.cos(phase) * district.width * 0.3;
      const startZ = district.z + Math.sin(phase) * district.depth * 0.3 + district.depth * 0.18;
      let x = THREE.MathUtils.lerp(startX, (stop?.x ?? startX) + 0.6, progress);
      let z = THREE.MathUtils.lerp(startZ, (stop?.z ?? startZ) + 1.05, progress);
      const destination = stop && stop.deptId !== member.deptId ? districts.get(stop.deptId) : undefined;
      if (destination && stop) {
        const leg = progress * 3;
        if (leg < 1) { x = THREE.MathUtils.lerp(startX, district.x, leg); z = THREE.MathUtils.lerp(startZ, district.z, leg); }
        else if (leg < 2) { x = THREE.MathUtils.lerp(district.x, destination.x, leg - 1); z = THREE.MathUtils.lerp(district.z, destination.z, leg - 1); }
        else { x = THREE.MathUtils.lerp(destination.x, stop.x + 0.6, leg - 2); z = THREE.MathUtils.lerp(destination.z, stop.z + 1.05, leg - 2); }
      }
      // Inhabitants scatter away from facilities that the snapshot reports as corrupted, restricted or isolated.
      let panic = 0;
      for (const id of affected) {
        const facility = assets.get(id);
        if (!facility || facility.deptId !== member.deptId) continue;
        const dx = x - facility.x;
        const dz = z - facility.z;
        const distance = Math.hypot(dx, dz) || 0.01;
        if (distance < 2.5) { x = facility.x + dx / distance * 2.5; z = facility.z + dz / distance * 2.5; panic = 1; }
      }
      const cheer = cheering.get(member.deptId);
      let hop = 0;
      if (cheer !== undefined && !reduced) {
        const age = time - cheer;
        if (age > 1.4) cheering.delete(member.deptId);
        else hop = Math.abs(Math.sin(age * 9 + ordinal)) * 0.16 * (1 - age / 1.4);
      }
      const stride = stop && !blocked ? Math.abs(Math.sin(t * 7 + phase)) * 0.12 : 0;
      const shiver = panic && !reduced ? Math.sin(time * 30 + ordinal) * 0.025 : 0;
      put(bodies, n, x + shiver, 0.3 + stride + hop, z, 1, 1, 1);
      put(heads, n, x + shiver, 0.66 + stride + hop, z, 1, 1, 1);
      bodies.setColorAt(n, color.setHex(palette[ordinal % palette.length]!));
      n++;
    }
    bodies.count = heads.count = n;

    for (const [i, { path, phase }] of flowing.entries()) {
      let u = (phase + t * 0.38) % 1;
      const ribbon = bundled && path.crossing ? bundledPaths.get(path.key) : undefined;
      if (ribbon) { if (ribbon.reversed) u = 1 - u; pointOn(ribbon.path, u, point); } else pointOn(path, u, point);
      put(packets, i, point.x, point.y + 0.14, point.z, 1, 0.8, 1, u * 5);
    }
    packets.count = flowing.length;
    for (const [i, { path, slot }] of stalled.entries()) {
      // Work that cannot cross an interrupted highway queues up at its start.
      const ribbon = bundled && path.crossing ? bundledPaths.get(path.key) : undefined;
      if (ribbon) pointOn(ribbon.path, ribbon.reversed ? 0.9 - slot * 0.05 : 0.1 + slot * 0.05, point); else pointOn(path, 0.1 + slot * 0.05, point);
      put(queued, i, point.x + (slot - 1) * 0.04, point.y + 0.12 + slot * 0.16, point.z, 1, 1, 1, slot * 0.7 + 0.2);
    }
    queued.count = stalled.length;

    let c = 0;
    for (const incident of frame.incidents) {
      if (!incident.privileged || incident.kind === 'benign' || c + 4 > threatLimit * 4) continue;
      const asset = assets.get(incident.target);
      if (!asset) continue;
      color.setHex(threatKinds[incident.kind]);
      const x = asset.x + 0.78;
      const y = 1.85 + Math.sin(t * 2 + x) * 0.16;
      const z = asset.z + 0.34;
      put(creatures, c, x, y, z, 0.38, 0.32, 0.3, Math.sin(t * 1.7) * 0.4);
      creatures.setColorAt(c++, creatureBody);
      for (const side of [-1, 1]) {
        put(creatures, c, x + side * 0.15, y + 0.05, z + 0.22, 0.07, 0.07, 0.07);
        creatures.setColorAt(c++, color);
      }
      for (const side of [-1, 1]) {
        put(creatures, c, x + side * 0.26, y + 0.28, z, 0.07, 0.22, 0.07, 0, side * 0.5);
        creatures.setColorAt(c++, creatureBody);
      }
    }
    creatures.count = c;
    for (const mesh of [bodies, heads, packets, queued, creatures]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    if (motes) {
      const position = motes.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < moteLimit; i++) {
        const drift = reduced ? 0 : (time * 0.06 + i * 0.37) % 4;
        position.setXYZ(i, motePositions[i * 3]! + Math.sin(time * 0.3 + i) * 0.12 * (reduced ? 0 : 1), 0.5 + (motePositions[i * 3 + 1]! - 0.5 + drift) % 3.8, motePositions[i * 3 + 2]! + Math.cos(time * 0.27 + i * 1.3) * 0.12 * (reduced ? 0 : 1));
      }
      position.needsUpdate = true;
    }
  }

  function dispose() {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Points)) return;
      if (object instanceof THREE.InstancedMesh) object.dispose();
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    group.removeFromParent();
  }

  return { update, dispose };
}
