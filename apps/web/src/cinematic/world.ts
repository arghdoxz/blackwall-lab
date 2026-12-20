import * as THREE from 'three';
import { Batcher, buildAsset, makeGeometries, type Part, type Shape } from './architecture';
import { buildDistrict, buildHighways, hueFor, pointOn, type HighwayPath } from './district';
import { STATUS, WORLD } from './palette';
import type { Quality, SceneFrame, SceneLayout } from './projection';

interface Handle { mesh: THREE.InstancedMesh; index: number; part: Part }
interface AssetState { shown: boolean; tier: number; dx: number; dy: number; dz: number; roll: number }

const dummy = new THREE.Object3D();
const tint = new THREE.Color();
const target = new THREE.Color();
/** Fraction of the viewport height a district's width covers. Below ENTER the district becomes an impostor block. */
const FAR_ENTER = 0.3;
const FAR_EXIT = 0.37;
/** Summary badges replace detail once a whole district no longer fills most of the view. */
const BADGE_ENTER = 0.95;
const BADGE_EXIT = 1.12;

export function createWorld(scene: THREE.Scene, layout: SceneLayout, quality: Quality, light: boolean) {
  const group = new THREE.Group();
  scene.add(group);
  const resources = new Set<THREE.BufferGeometry | THREE.Material>();
  const minimal = quality === 'minimal';
  const geometries = makeGeometries(quality);
  Object.values(geometries).forEach((geometry) => resources.add(geometry));
  const matte = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.1 });
  const glow = new THREE.MeshBasicMaterial();
  resources.add(matte);
  resources.add(glow);
  const batcher = new Batcher();
  const manyAssets = layout.assets.length > 50;
  const assetIndex = new Map(layout.assets.map((asset, i) => [asset.id, i]));
  const districtIndex = new Map(layout.districts.map((district, i) => [district.id, i]));
  const districtsById = new Map(layout.districts.map((district) => [district.id, district]));
  const membersByDistrict = layout.districts.map((district) => layout.assets.filter((asset) => asset.deptId === district.id));

  layout.districts.forEach((district, i) => buildDistrict(batcher, district, i, membersByDistrict[i]!, quality, light));

  for (const bridge of layout.workBridges) {
    const a = districtsById.get(bridge.from);
    const b = districtsById.get(bridge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    const ux = dx / length;
    const uz = dz / length;
    const margin = (d: typeof a) => Math.min(d.width / 2 / Math.max(1e-6, Math.abs(ux)), d.depth / 2 / Math.max(1e-6, Math.abs(uz)));
    const start = margin(a) - 0.18;
    const end = length - margin(b) + 0.18;
    if (end <= start) continue;
    const x = a.x + ux * (start + end) / 2;
    const z = a.z + uz * (start + end) / 2;
    const angle = Math.atan2(ux, uz);
    batcher.part('round', x, -0.12, z, 0.78, 0.21, end - start, WORLD.slate, false, angle);
    batcher.part('box', x, 0.0, z, 0.5, 0.016, end - start, 0x2b4f5b, false, angle);
    for (const side of [-1, 1]) batcher.part('box', x + uz * side * 0.36, 0.08, z - ux * side * 0.36, 0.05, 0.1, end - start, 0x8fb1a9, false, angle);
    for (let k = 1; k < 4; k++) {
      const t = start + (end - start) * k / 4;
      batcher.part('ball', a.x + ux * t + uz * 0.36, 0.2, a.z + uz * t - ux * 0.36, 0.1, 0.1, 0.1, WORLD.lamp, true);
      batcher.part('ball', a.x + ux * t - uz * 0.36, 0.2, a.z + uz * t + ux * 0.36, 0.1, 0.1, 0.1, WORLD.lamp, true);
    }
  }

  const pickParts: Part[] = [];
  const contacts: { x: number; y: number; z: number; sx: number; sz: number }[] = [];
  const tops: number[] = [];
  const heights: number[] = [];
  for (const [i, asset] of layout.assets.entries()) {
    const hue = hueFor(districtIndex.get(asset.deptId) ?? 0);
    batcher.owner = i;
    const recipe = buildAsset({ b: batcher, x: asset.x, z: asset.z, body: hue.body, trim: hue.trim, quality, id: asset.id }, asset.kind);
    batcher.owner = -1;
    heights.push(recipe.height);
    tops.push(recipe.top);
    if (!minimal) contacts.push({ x: asset.x, y: 0.055, z: asset.z + 0.1, sx: 1.55, sz: 1.5 });
    pickParts.push({ shape: 'box', x: asset.x, y: recipe.height / 2, z: asset.z, sx: 1, sy: recipe.height + 0.25, sz: 0.98, color: 0xffffff, glow: false, angle: 0, flip: false, owner: i });
  }

  // Build instanced meshes and remember which instances belong to which asset.
  const handles: Handle[][] = layout.assets.map(() => []);
  const roundedMeshes: THREE.InstancedMesh[] = [];
  const meshes: THREE.InstancedMesh[] = [];
  const color = new THREE.Color();
  const write = (mesh: THREE.InstancedMesh, index: number, p: Part, dx = 0, dy = 0, dz = 0, scale = 1, roll = 0) => {
    dummy.position.set(p.x + dx, p.y + dy, p.z + dz);
    dummy.scale.set(p.sx * scale, p.sy * scale, p.sz * scale);
    dummy.rotation.set(p.flip ? Math.PI : 0, p.angle, roll);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
  };
  for (const batch of batcher.batches.values()) {
    const mesh = new THREE.InstancedMesh(geometries[batch.shape as Shape], batch.glow ? glow : matte, batch.parts.length);
    for (const [index, p] of batch.parts.entries()) {
      write(mesh, index, p);
      mesh.setColorAt(index, color.setHex(p.color));
      if (p.owner >= 0) handles[p.owner]!.push({ mesh, index, part: p });
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
    meshes.push(mesh);
    if (batch.shape === 'round') roundedMeshes.push(mesh);
  }

  if (contacts.length) {
    const geometry = new THREE.PlaneGeometry().rotateX(-Math.PI / 2);
    const material = new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
      vertexShader: `varying vec2 point;
        void main() {
          point = uv - 0.5;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `varying vec2 point;
        void main() {
          float falloff = 1.0 - smoothstep(0.12, 0.50, length(point));
          gl_FragColor = vec4(0.014, 0.048, 0.067, falloff * 0.5);
        }` });
    resources.add(geometry);
    resources.add(material);
    const mesh = new THREE.InstancedMesh(geometry, material, contacts.length);
    for (const [i, c] of contacts.entries()) {
      dummy.position.set(c.x, c.y, c.z);
      dummy.scale.set(c.sx, 1, c.sz);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    group.add(mesh);
    meshes.push(mesh);
  }

  // Highway ribbons.
  const highways = buildHighways(layout, quality);
  const bedMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  const flowMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  resources.add(bedMaterial);
  resources.add(flowMaterial);
  const ribbonMeshes: THREE.Mesh[] = [];
  for (const set of [highways.local, highways.crossing]) {
    if (!set.list.length) { set.bed.geometry.dispose(); set.flow.geometry.dispose(); continue; }
    resources.add(set.bed.geometry);
    resources.add(set.flow.geometry);
    const bed = new THREE.Mesh(set.bed.geometry, bedMaterial);
    const flow = new THREE.Mesh(set.flow.geometry, flowMaterial);
    bed.frustumCulled = flow.frustumCulled = false;
    group.add(bed, flow);
    if (set === highways.crossing) ribbonMeshes.push(bed, flow);
  }
  let aggregateMesh: THREE.Mesh | null = null;
  if (highways.hasAggregate) {
    resources.add(highways.aggregateGeometry);
    aggregateMesh = new THREE.Mesh(highways.aggregateGeometry, flowMaterial);
    aggregateMesh.visible = false;
    aggregateMesh.frustumCulled = false;
    group.add(aggregateMesh);
  }
  const pathByKey = new Map<string, HighwayPath>(highways.paths.map((path) => [path.key, path]));

  // Hidden pick boxes so narrow details do not frustrate selection.
  const picking = new THREE.InstancedMesh(geometries.box, matte, Math.max(1, pickParts.length));
  for (const [i, p] of pickParts.entries()) write(picking, i, p);
  picking.count = pickParts.length;
  picking.visible = false;
  group.add(picking);

  // Selection ring.
  const ringGeometry = new THREE.RingGeometry(0.62, 0.7, minimal ? 16 : 40).rotateX(-Math.PI / 2);
  const ringMaterial = new THREE.MeshBasicMaterial({ color: 0xf7e6aa, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
  resources.add(ringGeometry);
  resources.add(ringMaterial);
  const selection = new THREE.Mesh(ringGeometry, ringMaterial);
  selection.visible = false;
  selection.position.y = 0.25;
  selection.frustumCulled = false;
  group.add(selection);

  let targetMarkers: THREE.InstancedMesh | undefined;
  function showTargetMarkers() {
    if (!targetMarkers) {
      const geometry = new THREE.RingGeometry(0.73, 0.88, 4).rotateX(-Math.PI / 2);
      resources.add(geometry);
      targetMarkers = new THREE.InstancedMesh(geometry, ringMaterial, Math.max(1, layout.assets.length));
      targetMarkers.frustumCulled = false;
      group.add(targetMarkers);
    }
    targetMarkers.visible = true;
    targetMarkers.count = 0;
    return targetMarkers;
  }

  // Impostor blocks and their district summaries for large organizations at a distance.
  const impostorGeometry = geometries.round;
  const impostors = new THREE.InstancedMesh(impostorGeometry, matte, Math.max(1, layout.districts.length));
  impostors.count = layout.districts.length;
  impostors.visible = manyAssets;
  const districtTall = membersByDistrict.map((members) => Math.max(1.2, ...members.map((m) => heights[assetIndex.get(m.id)!] ?? 1.2)) * 0.8);
  group.add(impostors);
  const far = layout.districts.map(() => false);
  const badge = layout.districts.map(() => false);
  const states: AssetState[] = layout.assets.map(() => ({ shown: true, tier: 0, dx: 0, dy: 0, dz: 0, roll: 0 }));
  const dirty = new Set<THREE.InstancedMesh>();
  const showAll = () => states.map((s) => s.shown);
  void showAll;

  function applyAsset(i: number) {
    const state = states[i]!;
    const k = state.tier / 5;
    for (const { mesh, index, part } of handles[i]!) {
      write(mesh, index, part, state.dx, state.dy, state.dz, state.shown ? 1 : 0, state.roll);
      if (part.glow) tint.setHex(part.color).lerp(target.setHex(STATUS.threat), k * 0.75);
      else tint.setHex(part.color).lerp(target.setHex(WORLD.scorch), k * 0.72);
      mesh.setColorAt(index, tint);
      dirty.add(mesh);
    }
  }
  function flush() {
    for (const mesh of dirty) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    dirty.clear();
  }
  function writeImpostors(frame: SceneFrame | null) {
    layout.districts.forEach((district, i) => {
      const hue = hueFor(i);
      dummy.position.set(district.x, far[i] ? districtTall[i]! / 2 : -2, district.z);
      dummy.scale.set(far[i] ? district.width * 0.82 : 0, districtTall[i]!, far[i] ? district.depth * 0.82 : 0);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      impostors.setMatrixAt(i, dummy.matrix);
      const members = membersByDistrict[i]!;
      const damage = members.reduce((sum, m) => sum + (frame?.stage.damage.get(m.id) ?? 0), 0) / Math.max(1, members.length);
      impostors.setColorAt(i, tint.setHex(hue.body).lerp(target.setHex(STATUS.threat), Math.min(0.6, damage * 2.4)));
    });
    impostors.instanceMatrix.needsUpdate = true;
    if (impostors.instanceColor) impostors.instanceColor.needsUpdate = true;
  }
  writeImpostors(null);

  let frame: SceneFrame | null = null;
  let cueKey = '';
  const timers = new Map<number, { kind: 'shake' | 'cheer'; start: number | null }>();
  let affected = new Set<number>();
  let selectedIndex = -1;
  let aggregateOn = false;
  let overviewAggregate = false;
  let farAggregate = false;
  function syncAggregate() {
    const on = overviewAggregate || farAggregate;
    if (on === aggregateOn || !aggregateMesh) return;
    aggregateOn = on;
    aggregateMesh.visible = on;
    for (const mesh of ribbonMeshes) mesh.visible = !on;
  }
  let distant = false;

  function updateVisibility(force = false) {
    for (let i = 0; i < states.length; i++) {
      const district = districtIndex.get(layout.assets[i]!.deptId) ?? 0;
      const shown = !(far[district] ?? false) || affected.has(i) || i === selectedIndex;
      if (states[i]!.shown !== shown || force) {
        states[i]!.shown = shown;
        applyAsset(i);
      }
    }
    flush();
  }

  return {
    paths: pathByKey,
    pathList: highways.paths,
    pointOn,
    heights, tops,
    anchor(id: string, out = new THREE.Vector3(), lift = 0) {
      const i = assetIndex.get(id);
      const asset = i === undefined ? undefined : layout.assets[i];
      return asset ? out.set(asset.x, (tops[i!] ?? 1) + lift, asset.z) : null;
    },
    districtFar: far,
    districtBadge: badge,
    bundledPaths: highways.bundled,
    get bundled() { return aggregateOn; },
    detail(distance: number) {
      // Dense organizations read as one bundled ribbon per district pair until the camera comes in close.
      const bundled = layout.assets.length > 80 && distance > 10.5;
      if (bundled !== overviewAggregate) { overviewAggregate = bundled; syncAggregate(); }
      const simplify = minimal || (layout.assets.length > 45 && distance > (quality === 'cinematic' ? 45 : 27));
      if (simplify === distant) return;
      distant = simplify;
      for (const mesh of roundedMeshes) mesh.geometry = simplify ? geometries.box : geometries.round;
    },
    /** Frame-driven state. Visual only: it reads the scoped projection and never writes back. */
    update(next: SceneFrame) {
      frame = next;
      selectedIndex = next.selected ? assetIndex.get(next.selected) ?? -1 : -1;
      selection.visible = selectedIndex >= 0;
      if (selectedIndex >= 0) {
        const asset = layout.assets[selectedIndex]!;
        selection.position.set(asset.x, 0.26, asset.z);
      }
      highways.update(next.edges);
      affected = new Set<number>();
      const targets = next.targets?.size ? next.targets : undefined;
      const markers = targets ? showTargetMarkers() : undefined;
      if (!markers && targetMarkers) targetMarkers.visible = false;
      for (const [i, asset] of layout.assets.entries()) {
        const damage = next.stage.damage.get(asset.id) ?? 0;
        const current = next.assets.get(asset.id);
        const controlled = current && (current.restricted || current.quarantined || current.suspended);
        const eligible = targets?.has(asset.id) ?? false;
        if (damage > 0 || controlled || eligible) affected.add(i);
        if (eligible && markers) {
          dummy.position.set(asset.x, 0.28, asset.z);
          dummy.scale.setScalar(1);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          markers.setMatrixAt(markers.count++, dummy.matrix);
        }
        const tier = Math.min(5, Math.round(damage * 5));
        if (tier !== states[i]!.tier) { states[i]!.tier = tier; applyAsset(i); }
      }
      const key = `${next.tick}:${next.stage.hitTargets.join(',')}:${next.stage.restoredTargets.join(',')}`;
      if (key !== cueKey) {
        cueKey = key;
        for (const id of next.stage.hitTargets) { const i = assetIndex.get(id); if (i !== undefined) timers.set(i, { kind: 'shake', start: null }); }
        for (const id of next.stage.restoredTargets) { const i = assetIndex.get(id); if (i !== undefined) timers.set(i, { kind: 'cheer', start: null }); }
      }
      if (markers) markers.instanceMatrix.needsUpdate = true;
      updateVisibility();
      writeImpostors(next);
    },
    /** Per-frame visual animation and distance LOD. `reduced` suppresses movement entirely. */
    tick(time: number, camera: THREE.PerspectiveCamera, _viewportHeight: number, reduced: boolean) {
      selection.scale.setScalar(1 + (reduced ? 0 : Math.sin(time * 3) * 0.05));
      for (const [i, timer] of timers) {
        const state = states[i]!;
        if (reduced) { timers.delete(i); Object.assign(state, { dx: 0, dy: 0, dz: 0, roll: 0 }); applyAsset(i); continue; }
        timer.start ??= time;
        const age = time - timer.start;
        const length = timer.kind === 'shake' ? 0.7 : 1.1;
        if (age > length) { timers.delete(i); Object.assign(state, { dx: 0, dy: 0, dz: 0, roll: 0 }); }
        else if (timer.kind === 'shake') {
          const decay = 1 - age / length;
          Object.assign(state, { dx: Math.sin(age * 52) * 0.05 * decay, dz: Math.cos(age * 47) * 0.04 * decay, dy: 0, roll: Math.sin(age * 38) * 0.03 * decay });
        } else {
          Object.assign(state, { dx: 0, dz: 0, roll: 0, dy: Math.abs(Math.sin(age / length * Math.PI * 2)) * 0.14 * (1 - age / length) });
        }
        applyAsset(i);
      }
      if (manyAssets) {
        const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        let changed = false;
        let farCount = 0;
        for (const [i, district] of layout.districts.entries()) {
          const distance = Math.max(1, camera.position.distanceTo(dummy.position.set(district.x, 0, district.z)));
          const cover = district.width / (2 * tan * distance);
          const next = far[i] ? cover < FAR_EXIT : cover < FAR_ENTER;
          if (next !== far[i]) { far[i] = next; changed = true; }
          if (next) farCount++;
          badge[i] = badge[i] ? cover < BADGE_EXIT : cover < BADGE_ENTER;
        }
        farAggregate = farCount * 2 >= layout.districts.length && farCount > 0;
        syncAggregate();
        if (changed) { updateVisibility(); writeImpostors(frame); }
      }
      flush();
    },
    pick(ray: THREE.Raycaster): string | null {
      const hit = ray.intersectObject(picking, false)[0];
      return hit?.instanceId === undefined ? null : layout.assets[hit.instanceId]?.id ?? null;
    },
    dispose() {
      group.removeFromParent();
      group.traverse((object) => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
      for (const resource of resources) resource.dispose();
    },
  };
}
