import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MOODS, STATUS, WORLD, type MoodName } from './palette';
import type { Quality, SceneFrame, SceneLayout } from './projection';
import { domeFragment, domeVertex } from './shaders/dome';

const DEFENSE = new THREE.Color(STATUS.defense);
const THREAT = new THREE.Color(STATUS.threat);
const ADAPT = new THREE.Color(STATUS.adapt);
const HEALTHY = new THREE.Color(STATUS.healthy);
const ICE = new THREE.Color(WORLD.frost);

/** Global mood from the scoped storytelling phase. Presentation only. */
export function moodFor(frame: SceneFrame): MoodName {
  switch (frame.stage.phase) {
    case 'incident': case 'response': case 'failed': case 'adaptation': return 'alert';
    case 'recovery': return 'recovery';
    default: return frame.signals.complete && frame.stage.damage.size === 0 && frame.signals.live ? 'recovery' : 'calm';
  }
}

const hash = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/** Dome, local controls and stage visuals. Everything is driven by snapshot booleans, scoped events and projection cues. */
export function createEffects(scene: THREE.Scene, layout: SceneLayout, quality: Quality, light: boolean, anchor: (id: string, out: THREE.Vector3, lift?: number) => THREE.Vector3 | null) {
  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  const group = new THREE.Group();
  scene.add(group);
  const resources: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(item: T) => { resources.push(item); return item; };
  const assets = new Map(layout.assets.map((asset) => [asset.id, asset]));
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const point = new THREE.Vector3();
  const second = new THREE.Vector3();

  // Decorative dome and ground perimeter ring.
  const radius = layout.radius * 1.0;
  const domeUniforms = { uTime: { value: 0 }, uRadius: { value: radius }, uOpacity: { value: light ? 0.5 : 1 }, uColor: { value: new THREE.Color(light ? 0x3b96b0 : 0x78b6ee) }, uMood: { value: new THREE.Color(STATUS.healthy) } };
  const ringGeometry = own(new THREE.RingGeometry(radius * 0.985, radius, minimal ? 48 : 128).rotateX(-Math.PI / 2));
  const ringMaterial = own(new THREE.MeshBasicMaterial({ color: light ? 0x3685a5 : 0x69bbec, transparent: true, opacity: light ? 0.22 : 0.26, depthWrite: false, side: THREE.DoubleSide }));
  const perimeter = new THREE.Mesh(ringGeometry, ringMaterial);
  perimeter.position.y = -0.15;
  perimeter.frustumCulled = false;
  group.add(perimeter);
  if (!minimal) {
    const geometry = own(new THREE.SphereGeometry(radius, 56, 24, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.44, 1));
    const material = own(new THREE.ShaderMaterial({ uniforms: domeUniforms, vertexShader: domeVertex, fragmentShader: domeFragment, transparent: true, depthWrite: false, side: THREE.FrontSide }));
    const dome = new THREE.Mesh(geometry, material);
    dome.position.y = -0.15;
    dome.frustumCulled = false;
    group.add(dome);
  }

  // Local control shapes. Each reads one snapshot boolean and has a distinct silhouette.
  const fenceParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    fenceParts.push(new THREE.BoxGeometry(0.06, 0.62, 0.06).translate(Math.cos(a) * 0.74, 0.31, Math.sin(a) * 0.74));
  }
  fenceParts.push(new THREE.TorusGeometry(0.74, 0.022, 4, 36).rotateX(Math.PI / 2).translate(0, 0.52, 0), new THREE.TorusGeometry(0.74, 0.022, 4, 36).rotateX(Math.PI / 2).translate(0, 0.2, 0));
  const fenceGeometry = own(mergeGeometries(fenceParts)!);
  fenceParts.forEach((part) => part.dispose());
  const bubbleGeometry = own(mergeGeometries([new THREE.CylinderGeometry(0.82, 0.82, 0.9, 6, 1, true).translate(0, 0.45, 0), new THREE.ConeGeometry(0.82, 0.55, 6, 1, true).translate(0, 1.17, 0)])!);
  const crystalParts: THREE.BufferGeometry[] = [];
  for (const [x, z, h, tilt] of [[0, 0, 1.5, 0], [0.4, 0.15, 1.0, 0.25], [-0.38, 0.2, 1.15, -0.3], [0.12, -0.42, 0.9, 0.18], [-0.2, -0.36, 0.75, -0.2]] as const) {
    crystalParts.push(new THREE.ConeGeometry(0.2, h, 5).rotateZ(tilt).translate(x, h / 2, z));
  }
  const crystalGeometry = own(mergeGeometries(crystalParts)!);
  crystalParts.forEach((part) => part.dispose());
  const limit = Math.max(1, layout.assets.length);
  const pool = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    group.add(mesh);
    return mesh;
  };
  const controlMaterial = (opacity: number, wireframe = false) => own(new THREE.MeshBasicMaterial({ transparent: true, opacity, depthWrite: false, wireframe, side: THREE.DoubleSide }));
  const fences = pool(fenceGeometry, controlMaterial(0.85), limit);
  const bubbles = pool(bubbleGeometry, controlMaterial(0.13), limit);
  const bubbleEdges = pool(bubbleGeometry, controlMaterial(0.55, true), limit);
  const crystals = pool(crystalGeometry, controlMaterial(0.55), limit);
  const pauseGeometry = own(new THREE.BoxGeometry(0.1, 0.34, 0.06));
  const pauseGlyphs = pool(pauseGeometry, own(new THREE.MeshBasicMaterial({ color: ICE })), limit * 2);
  const born = new Map<string, number>();

  // Stage visuals.
  const voxelLimit = minimal ? 40 : cinematic ? 260 : 120;
  const voxels = pool(own(new THREE.BoxGeometry(0.12, 0.12, 0.12)), own(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.88 })), voxelLimit);
  const scorch = pool(own(new THREE.BoxGeometry(1, 0.02, 1)), own(new THREE.MeshBasicMaterial({ color: WORLD.scorch })), limit * 3);
  const pulse = new THREE.Mesh(own(new THREE.RingGeometry(0.9, 1, 48).rotateX(-Math.PI / 2)), own(new THREE.MeshBasicMaterial({ color: DEFENSE, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide })));
  pulse.visible = false;
  group.add(pulse);
  const crossGeometry = own(mergeGeometries([new THREE.BoxGeometry(0.62, 0.09, 0.09).rotateZ(Math.PI / 4), new THREE.BoxGeometry(0.62, 0.09, 0.09).rotateZ(-Math.PI / 4)])!);
  // Light shafts keep an affected asset findable from the overview. Colour is the story stage: threat, adapt, healthy (restoring), defense (pending).
  const pillarGeometry = own(new THREE.CylinderGeometry(0.075, 0.12, 1, 8, 1, true).translate(0, 0.5, 0));
  const pillars = pool(pillarGeometry, own(new THREE.MeshBasicMaterial({ transparent: true, opacity: light ? 0.55 : minimal ? 0.42 : 0.34, depthWrite: false, blending: light ? THREE.NormalBlending : THREE.AdditiveBlending, side: THREE.DoubleSide })), limit + 8);
  const markers = pool(crossGeometry, own(new THREE.MeshBasicMaterial({ color: THREAT, transparent: true, opacity: 0.9 })), limit);
  const cage = new THREE.Mesh(own(new THREE.OctahedronGeometry(0.95, 0)), own(new THREE.MeshBasicMaterial({ color: ADAPT, wireframe: true, transparent: true, opacity: 0.85 })));
  cage.visible = false;
  group.add(cage);
  const linkGeometry = own(new THREE.BufferGeometry());
  const linkSamples = 28;
  linkGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(linkSamples * 3), 3));
  const linkMaterial = own(new THREE.LineDashedMaterial({ color: ADAPT, dashSize: 0.28, gapSize: 0.16, transparent: true, opacity: 0.95 }));
  const link = new THREE.Line(linkGeometry, linkMaterial);
  link.visible = false;
  link.frustumCulled = false;
  group.add(link);
  const sweeps = pool(own(new THREE.RingGeometry(0.92, 1, 48).rotateX(-Math.PI / 2)), own(new THREE.MeshBasicMaterial({ color: HEALTHY, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide })), 6);
  const sweepStarts: { id: string; start: number | null }[] = [];

  let frame: SceneFrame | null = null;
  let cueKey = '';
  const markFor = (mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, scale: number, ry = 0, sy = scale) => {
    dummy.position.set(x, y, z);
    dummy.scale.set(scale, sy, scale);
    dummy.rotation.set(0, ry, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  };

  function dirty(...meshes: THREE.InstancedMesh[]) {
    for (const mesh of meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.visible = mesh.count > 0;
    }
  }

  return {
    update(next: SceneFrame) {
      frame = next;
      const key = `${next.tick}:${next.stage.restoredTargets.join(',')}`;
      if (key !== cueKey) {
        cueKey = key;
        sweepStarts.length = 0;
        for (const id of next.stage.restoredTargets.slice(0, 6)) sweepStarts.push({ id, start: null });
      }
      domeUniforms.uMood.value.setHex(MOODS[moodFor(next)].tint);
    },
    /** Per-frame animation. `reduced` shows static final shapes and skips every moving element. */
    tick(time: number, reduced: boolean, distance = 24) {
      if (!frame) return;
      // Overview-scale boost: effect footprints grow with camera distance so they stay readable. Presentation only.
      const k = THREE.MathUtils.clamp(distance / 24, 1, 2.4);
      let npl = 0;
      const pillar = (x: number, z: number, tint: THREE.Color, height: number, width = 1) => {
        if (npl >= limit + 8) return;
        dummy.position.set(x, 0.1, z);
        dummy.scale.set(width * k, height, width * k);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        pillars.setMatrixAt(npl, dummy.matrix);
        pillars.setColorAt(npl++, tint);
      };
      domeUniforms.uTime.value = reduced ? 0 : time;
      const t = reduced ? 0 : time;
      let nf = 0, nb = 0, nc = 0, np = 0, nv = 0, ns = 0, nm = 0;
      const failed = new Set(frame.stage.failedTargets);
      for (const asset of layout.assets) {
        const state = frame.assets.get(asset.id);
        if (!state) continue;
        const flags = [state.restricted, state.quarantined, state.suspended];
        const any = flags.some(Boolean);
        if (any) { if (!born.has(asset.id)) born.set(asset.id, time); } else born.delete(asset.id);
        const grow = reduced ? 1 : Math.min(1, (time - (born.get(asset.id) ?? time)) / 0.8);
        const eased = 1 - Math.pow(1 - grow, 3);
        // A failed response keeps its field but it flickers and cracks.
        const flicker = failed.has(asset.id) && !reduced ? 0.78 + hash(Math.floor(time * 11) + nf) * 0.3 : 1;
        const scale = Math.max(0.001, eased * flicker) * Math.min(k, 1.7);
        const tintColor = failed.has(asset.id) ? THREAT : DEFENSE;
        if (state.restricted) { markFor(fences, nf, asset.x, 0.1, asset.z, scale, t * 0.2); fences.setColorAt(nf++, tintColor); }
        if (state.quarantined) {
          markFor(bubbles, nb, asset.x, 0.08, asset.z, scale * 1.02, t * 0.15); bubbles.setColorAt(nb, tintColor);
          markFor(bubbleEdges, nb, asset.x, 0.08, asset.z, scale * 1.02, t * 0.15); bubbleEdges.setColorAt(nb++, tintColor);
        }
        if (state.suspended) {
          markFor(crystals, nc, asset.x, 0.1, asset.z, scale); crystals.setColorAt(nc++, ICE);
          for (const side of [-1, 1]) markFor(pauseGlyphs, np++, asset.x + side * 0.15 * k, 2.1 + (reduced ? 0 : Math.sin(t * 2) * 0.06), asset.z, scale);
        }
        const damage = frame.stage.damage.get(asset.id) ?? 0;
        if (damage > 0) {
          // Residual damage stays as darkened plates until the snapshot recovers.
          for (let p = 0; p < 3 && ns < limit * 3; p++) {
            dummy.position.set(asset.x + (p - 1) * 0.28, 0.235 + p * 0.004, asset.z + 0.28 - p * 0.28);
            dummy.scale.set(0.3 + damage * 0.5, 1, 0.34 + damage * 0.3);
            dummy.rotation.set(0, p * 0.7, 0);
            dummy.updateMatrix();
            scorch.setMatrixAt(ns++, dummy.matrix);
          }
          // Glitch voxels exist only while the snapshot reports damage on this asset.
          const count = Math.min(voxelLimit - nv, Math.max(minimal ? 3 : 5, Math.ceil(damage * (minimal ? 3 : 7))));
          pillar(asset.x, asset.z, THREAT, 3.4 + Math.min(1.6, damage * 6), failed.has(asset.id) ? 1.6 : 1);
          const top = anchor(asset.id, point, -0.4);
          for (let v = 0; v < count && top; v++) {
            const seed = asset.x * 7.3 + asset.z * 3.1 + v * 1.7;
            const phase = t * (0.8 + hash(seed) * 1.4) + hash(seed + 5) * 6.28;
            const jitter = reduced ? 0 : (hash(Math.floor(time * 7) + seed) > 0.82 ? 0.18 : 0);
            dummy.position.set(top.x + Math.cos(phase) * (0.45 + hash(seed + 2) * 0.4) + jitter, 0.5 + hash(seed + 9) * 1.1 + Math.abs(Math.sin(phase * 1.3)) * 0.2, top.z + Math.sin(phase) * (0.45 + hash(seed + 3) * 0.4));
            dummy.scale.setScalar((0.5 + hash(seed + 11) * 0.9) * Math.min(k, 2.2));
            dummy.rotation.set(phase, phase * 0.7, 0);
            dummy.updateMatrix();
            voxels.setMatrixAt(nv, dummy.matrix);
            voxels.setColorAt(nv++, color.setHex(hash(seed + 13) > 0.7 ? 0xffffff : STATUS.threat));
          }
        }
      }
      fences.count = nf; bubbles.count = nb; bubbleEdges.count = nb; crystals.count = nc; pauseGlyphs.count = np; scorch.count = ns; voxels.count = nv;
      for (const id of failed) {
        const a = assets.get(id);
        if (!a || nm >= limit) continue;
        anchor(id, point, 0.45);
        markFor(markers, nm++, a.x, point.y + (reduced ? 0 : Math.sin(t * 3) * 0.05) + (k - 1) * 0.5, a.z, Math.min(k, 2));
      }
      markers.count = nm;
      dirty(fences, bubbles, bubbleEdges, crystals, pauseGlyphs, scorch, voxels, markers);

      const pending = frame.stage.pendingTarget ? assets.get(frame.stage.pendingTarget) : undefined;
      pulse.visible = Boolean(pending);
      if (pending) {
        const cycle = reduced ? 0.5 : (time * 0.8) % 1;
        pulse.position.set(pending.x, 0.26, pending.z);
        pulse.scale.setScalar((0.8 + cycle * 1.3) * Math.min(k, 1.9));
        pillar(pending.x, pending.z, DEFENSE, 2.6, 0.8);
        (pulse.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - cycle * 0.85);
      }

      const adapted = frame.stage.adaptedTarget ? assets.get(frame.stage.adaptedTarget) : undefined;
      cage.visible = Boolean(adapted);
      link.visible = false;
      if (adapted) {
        anchor(adapted.id, point, -0.7);
        cage.position.set(adapted.x, 0.95, adapted.z);
        cage.rotation.y = t * 0.7;
        cage.scale.setScalar(Math.min(k, 1.8));
        pillar(adapted.x, adapted.z, ADAPT, 4.4, 1.2);
        const origin = frame.stage.adaptedFrom ? assets.get(frame.stage.adaptedFrom) : undefined;
        if (origin) {
          anchor(origin.id, second, 0.45);
          const mid = new THREE.Vector3((second.x + adapted.x) / 2, Math.max(second.y, 1.7) + 1.4, (second.z + adapted.z) / 2);
          const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(second.x, second.y, second.z), mid, new THREE.Vector3(adapted.x, 1.6, adapted.z));
          const position = linkGeometry.getAttribute('position') as THREE.BufferAttribute;
          curve.getPoints(linkSamples - 1).forEach((p, i) => position.setXYZ(i, p.x, p.y, p.z));
          position.needsUpdate = true;
          link.computeLineDistances();
          link.visible = true;
          linkMaterial.dashSize = 0.28;
        }
      }

      let nSweep = 0;
      for (const sweep of sweepStarts) {
        const a = assets.get(sweep.id);
        if (!a) continue;
        sweep.start ??= time;
        const age = reduced ? 1.2 : time - sweep.start;
        if (age > 2.4) continue;
        const reach = (1 + age * 2.6) * Math.min(k, 1.6);
        pillar(a.x, a.z, HEALTHY, 4.2 * (1 - age / 2.4), 1.1);
        dummy.position.set(a.x, 0.3, a.z);
        dummy.scale.setScalar(reach);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        sweeps.setMatrixAt(nSweep++, dummy.matrix);
      }
      sweeps.count = nSweep;
      pillars.count = npl;
      dirty(sweeps, pillars);
    },
    get needsAnimation() {
      return Boolean(frame) && (frame!.stage.damage.size > 0 || frame!.stage.pendingTarget !== null || frame!.stage.adaptedTarget !== null || sweepStarts.length > 0 || born.size > 0);
    },
    dispose() {
      group.traverse((object) => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
      for (const resource of resources) resource.dispose();
      group.removeFromParent();
    },
  };
}
