import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Quality, SceneFrame, SceneLayout } from './projection';

type Part = { x: number; y: number; z: number; sx: number; sy: number; sz: number; color: number; angle?: number };
type Shape = 'box' | 'round' | 'cylinder' | 'ball' | 'crystal';
const DISTRICT_COLORS = [0x228889, 0x5e639d, 0x306b9b, 0x866950, 0x526f91];
const CREAM = 0xe2e5dc;
const MINT = 0x91ffe1;
const NAVY = 0x193442;

export function createWorld(scene: THREE.Scene, layout: SceneLayout, quality: Quality, light: boolean) {
  const group = new THREE.Group();
  scene.add(group);
  const resources = new Set<THREE.BufferGeometry | THREE.Material>();
  const minimal = quality === 'minimal';
  const cinematic = quality === 'cinematic';
  const geometries: Record<Shape, THREE.BufferGeometry> = {
    box: new THREE.BoxGeometry(),
    round: minimal ? new THREE.BoxGeometry() : new RoundedBoxGeometry(1, 1, 1, cinematic ? 2 : 1, 0.13),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, minimal ? 8 : 16),
    ball: new THREE.SphereGeometry(0.5, minimal ? 6 : 12, minimal ? 5 : 8),
    crystal: new THREE.IcosahedronGeometry(0.5),
  };
  Object.values(geometries).forEach((geometry) => resources.add(geometry));
  const matte = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.12 });
  const glow = new THREE.MeshBasicMaterial();
  resources.add(matte);
  resources.add(glow);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const batches = new Map<string, { shape: Shape; glow: boolean; parts: Part[] }>();
  const part = (shape: Shape, x: number, y: number, z: number, sx: number, sy: number, sz: number, shade: number, luminous = false, angle = 0) => {
    const key = shape + luminous;
    const batch = batches.get(key) ?? { shape, glow: luminous, parts: [] };
    batch.parts.push({ x, y, z, sx, sy, sz, color: shade, angle });
    batches.set(key, batch);
  };
  const install = (geometry: THREE.BufferGeometry, material: THREE.Material, parts: Part[]) => {
    const mesh = new THREE.InstancedMesh(geometry, material, parts.length);
    for (const [index, p] of parts.entries()) {
      dummy.position.set(p.x, p.y, p.z);
      dummy.scale.set(p.sx, p.sy, p.sz);
      dummy.rotation.set(0, p.angle ?? 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
      mesh.setColorAt(index, color.setHex(p.color));
    }
    group.add(mesh);
    return mesh;
  };
  const districtColors = new Map<string, number>();
  const contacts: Part[] = [];
  for (const [index, district] of layout.districts.entries()) {
    const { x, z, width, depth } = district;
    const shade = DISTRICT_COLORS[index % DISTRICT_COLORS.length]!;
    districtColors.set(district.id, shade);
    part('round', x, -0.83, z, width * 0.89, 0.72, depth * 0.87, NAVY);
    part('round', x, -0.41, z, width * 0.98, 0.48, depth * 0.98, light ? 0x587c82 : 0x254b57);
    part('round', x, -0.11, z, width, 0.24, depth, shade);
    part('round', x, 0.01, z, width * 0.94, 0.055, depth * 0.93, light ? 0x739593 : 0x355e64);
    for (const side of [-1, 1]) {
      part('box', x, -0.29, z + side * depth * 0.488, width * 0.85, 0.025, 0.03, shade, true);
      part('box', x + side * width * 0.488, -0.29, z, 0.03, 0.025, depth * 0.85, shade, true);
      part('box', x, 0.044, z + side * depth * 0.445, width * 0.77, 0.014, 0.027, 0x74ad9e);
      part('box', x + side * width * 0.445, 0.044, z, 0.027, 0.014, depth * 0.77, 0x74ad9e);
      for (let i = -2; i <= 2; i++) {
        const pinX = x + i * width / 7;
        part('box', pinX, -0.54, z + side * depth * 0.49, 0.12, 0.15, 0.22, 0xc6a873);
        if (!minimal) part('round', pinX, 0.05, z + side * depth * 0.4, 0.095, 0.022, 0.14, 0x8dd7b8);
      }
      if (!minimal) {
        for (const corner of [-1, 1]) {
          const treeX = x + corner * width * 0.42;
          const treeZ = z + side * depth * 0.41;
          part('cylinder', treeX, 0.07, treeZ, 0.55, 0.13, 0.55, 0x274b4c);
          part('cylinder', treeX, 0.26, treeZ, 0.085, 0.37, 0.085, 0xc7a37d);
          part('crystal', treeX, 0.57, treeZ, 0.58, 0.79, 0.53, side === corner ? 0x70c5a0 : 0x4e9f91);
          if (cinematic) part('ball', treeX + 0.19, 0.24, treeZ + 0.20, 0.29, 0.27, 0.28, 0x82cbb4);
        }
      }
    }
  }

  const assetsById = new Map(layout.assets.map((asset) => [asset.id, asset]));
  const districtsById = new Map(layout.districts.map(district => [district.id, district]));
  for (const bridge of layout.workBridges) {
    const a = districtsById.get(bridge.from)!;
    const b = districtsById.get(bridge.to)!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    const ux = dx / length;
    const uz = dz / length;
    const margin = (district: typeof a) => Math.min(district.width / 2 / Math.abs(ux), district.depth / 2 / Math.abs(uz));
    const start = margin(a) - 0.18;
    const end = length - margin(b) + 0.18;
    if (end <= start) continue;
    const x = a.x + ux * (start + end) / 2;
    const z = a.z + uz * (start + end) / 2;
    const angle = Math.atan2(ux, uz);
    part('box', x, -0.12, z, 0.78, 0.21, end - start, 0x40636f, false, angle);
    for (const side of [-1, 1]) {
      part('box', x + uz * side * 0.36, 0.08, z - ux * side * 0.36, 0.055, 0.11, end - start, 0x91b1a9, false, angle);
    }
  }
  const pickParts: Part[] = [];
  const statusParts: Part[] = [];
  for (const asset of layout.assets) {
    const { x, z, kind } = asset;
    if (!minimal) contacts.push({ x, y: 0.041, z: z + 0.12, sx: 1.55, sy: 1, sz: 1.5, color: 0xffffff });
    const shade = districtColors.get(asset.deptId) ?? DISTRICT_COLORS[0]!;
    const store = ['records', 'backup', 'dataset', 'file'].includes(kind);
    const terminal = ['session', 'workstation', 'device'].includes(kind);
    const tower = ['worker', 'service'].includes(kind);
    let height = 0.95;
    part('round', x, 0.09, z, 1.02, 0.13, 0.98, NAVY);
    part('round', x, 0.16, z, 0.92, 0.09, 0.88, shade);
    if (store) {
      height = kind === 'backup' ? 1.17 : 0.95;
      part('cylinder', x, height / 2, z, 0.69, height - 0.13, 0.69, CREAM);
      for (let band = 0; band < 3; band++) part('cylinder', x, 0.30 + band * 0.18, z, 0.74, 0.055, 0.74, band === 1 ? MINT : shade, band === 1);
      part('cylinder', x, height, z, 0.59, 0.11, 0.59, shade);
      part('cylinder', x, height + 0.08, z, 0.34, 0.08, 0.34, CREAM);
    } else if (terminal) {
      height = kind === 'session' ? 0.63 : 0.78;
      part('round', x, 0.30, z, 0.72, 0.31, 0.66, CREAM);
      part('round', x, height - 0.14, z - 0.15, 0.57, 0.41, 0.21, NAVY);
      part('round', x, height - 0.13, z - 0.036, 0.38, 0.21, 0.025, kind === 'session' ? 0xaabfff : MINT, true);
      part('box', x, 0.47, z + 0.20, 0.40, 0.034, 0.14, shade);
    } else if (kind === 'service' && !asset.id.startsWith('id-')) {
      height = 1.12;
      part('round', x, 0.51, z, 1.19, 0.76, 0.93, CREAM);
      part('round', x, 0.94, z, 1.27, 0.19, 1.02, shade);
      part('round', x, 0.49, z + 0.468, 0.83, 0.36, 0.045, NAVY);
      for (let slot = -1; slot <= 1; slot++) part('box', x + slot * 0.23, 0.52, z + 0.493, 0.15, 0.15, 0.023, MINT, true);
      part('cylinder', x - 0.35, 1.11, z - 0.15, 0.17, 0.23, 0.17, CREAM);
    } else {
      height = kind === 'worker' ? 1.57 : tower ? 1.31 : 0.89;
      part('round', x, height / 2 + 0.08, z, 0.73, height - 0.11, 0.68, CREAM);
      part('round', x, height / 2 + 0.09, z + 0.34, 0.50, height * 0.68, 0.04, NAVY);
      for (let band = 0; band < (tower ? 3 : 2); band++) part('box', x, height * 0.43 + band * 0.18, z + 0.373, 0.34, 0.035, 0.04, MINT, true);
      part('round', x, height, z, 0.80, 0.12, 0.73, shade);
      if (tower) {
        part('cylinder', x + 0.16, height + 0.13, z - 0.12, 0.055, 0.23, 0.055, NAVY);
        part('ball', x + 0.16, height + 0.24, z - 0.12, 0.12, 0.13, 0.12, MINT, true);
      }
    }
    pickParts.push({ x, y: height / 2, z, sx: 1, sy: height + 0.25, sz: 0.98, color: 0xffffff });
    statusParts.push({ x, y: 0.18, z, sx: 1.16, sy: 0.1, sz: 1.16, color: MINT });
  }

  const pathParts: Part[] = [];
  const pathKeys: string[] = [];
  for (const edge of layout.edges) {
    const a = assetsById.get(edge.from);
    const b = assetsById.get(edge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.01) continue;
    const x = (a.x + b.x) * 0.5;
    const z = (a.z + b.z) * 0.5;
    const angle = Math.atan2(dx, dz);
    const bridge = a.deptId !== b.deptId;
    part('box', x, bridge ? -0.085 : 0.038, z, bridge ? 0.39 : 0.095, bridge ? 0.11 : 0.023, distance, NAVY, false, angle);
    if (bridge && !minimal && distance > 2.5) {
      for (const t of [0.20, 0.8]) {
        part('round', a.x + dx * t, 0.005, a.z + dz * t, 0.66, 0.3, 0.48, CREAM, false, angle);
      }
    }
    pathKeys.push(`${edge.from}|${edge.to}`);
    for (const side of [-1, 1]) {
      pathParts.push({
        x: x + side * dx * 0.23, y: 0.075, z: z + side * dz * 0.23,
        sx: bridge ? 0.055 : 0.033, sy: 0.016, sz: distance * 0.46, color: 0x346f73, angle,
      });
    }
  }
  const roundedMeshes: THREE.InstancedMesh[] = [];
  for (const batch of batches.values()) {
    const mesh = install(geometries[batch.shape], batch.glow ? glow : matte, batch.parts);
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
          float falloff = 1.0 - smoothstep(0.14, 0.50, length(point));
          gl_FragColor = vec4(0.014, 0.048, 0.067, falloff * 0.43);
        }`,
    });
    resources.add(geometry);
    resources.add(material);
    install(geometry, material, contacts);
  }
  const routes = install(geometries.box, glow, pathParts);

  // Invisible hitboxes remain separate from visible geometry so narrow details do not frustrate selection.
  const picking = install(geometries.box, matte, pickParts);
  picking.visible = false;
  const ringGeometry = new THREE.RingGeometry(0.46, 0.51, minimal ? 12 : 32).rotateX(-Math.PI / 2);
  resources.add(ringGeometry);
  const status = install(ringGeometry, glow, statusParts);
  status.frustumCulled = false;
  const fieldGeometry = new THREE.CylinderGeometry(0.57, 0.57, 0.77, 10, 1, true);
  const fieldMaterial = new THREE.MeshBasicMaterial({ color: 0x79acff, transparent: true, opacity: 0.17, side: THREE.DoubleSide, depthWrite: false, wireframe: true });
  resources.add(fieldGeometry);
  resources.add(fieldMaterial);
  const fields = new THREE.InstancedMesh(fieldGeometry, fieldMaterial, layout.assets.length);
  fields.count = 0;
  fields.frustumCulled = false;
  group.add(fields);

  // The translucent outer enclosure is purely decorative, including during incidents.
  const radius = layout.radius * 1.10;
  const shell = new THREE.SphereGeometry(radius, minimal ? 24 : 48, minimal ? 10 : 18, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.44, 1);
  const veil = new THREE.MeshBasicMaterial({ color: light ? 0x3b96b0 : 0x659dd7, opacity: light ? 0.045 : 0.065, transparent: true, side: THREE.FrontSide, depthWrite: false });
  resources.add(shell);
  resources.add(veil);
  group.add(new THREE.Mesh(shell, veil));
  const grid: number[] = [];
  for (let tier = 0; tier < (minimal ? 2 : 4); tier++) {
    const latitude = tier * Math.PI / 10;
    const r = Math.cos(latitude) * radius;
    const y = Math.sin(latitude) * radius * 0.44;
    for (let i = 0; i < 80; i++) {
      const a = i * Math.PI / 40;
      const b = (i + 1) * Math.PI / 40;
      grid.push(Math.cos(a) * r, y, Math.sin(a) * r, Math.cos(b) * r, y, Math.sin(b) * r);
    }
  }
  if (!minimal) for (let longitude = 0; longitude < 12; longitude++) {
    const azimuth = longitude * Math.PI / 6;
    const point = (angle: number) => [radius * Math.cos(angle) * Math.cos(azimuth), radius * 0.44 * Math.sin(angle), radius * Math.cos(angle) * Math.sin(azimuth)];
    for (let i = 0; i < 8; i++) grid.push(...point(i * Math.PI / 16), ...point((i + 1) * Math.PI / 16));
  }
  const gridGeometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
  const gridMaterial = new THREE.LineBasicMaterial({ color: light ? 0x3685a5 : 0x69bbec, opacity: light ? 0.27 : 0.21, transparent: true, depthWrite: false });
  resources.add(gridGeometry);
  resources.add(gridMaterial);
  group.add(new THREE.LineSegments(gridGeometry, gridMaterial));

  let distant = false;

  return {
    detail(distance: number) {
      const simplify = minimal || (layout.assets.length > 45 && distance > (cinematic ? 45 : 27));
      if (simplify === distant) return;
      distant = simplify;
      for (const mesh of roundedMeshes) mesh.geometry = simplify ? geometries.box : geometries.round;
    },
    update(frame: SceneFrame) {
      let fieldCount = 0;
      for (const [index, asset] of layout.assets.entries()) {
        const current = frame.assets.get(asset.id);
        const selected = asset.id === frame.selected;
        const isolated = current?.quarantined || current?.suspended;
        const marked = selected || isolated || current?.restricted;
        const ringColor = selected ? 0xf7e6aa : isolated ? 0x8cbcff : 0xf5bd7e;
        dummy.position.set(asset.x, 0.18, asset.z);
        dummy.scale.set(marked ? 1.22 : 0, 1, marked ? 1.22 : 0);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        status.setMatrixAt(index, dummy.matrix);
        status.setColorAt(index, color.setHex(ringColor));
        if (isolated) {
          dummy.position.y = 0.58;
          dummy.scale.set(1.18, 1, 1.18);
          dummy.updateMatrix();
          fields.setMatrixAt(fieldCount++, dummy.matrix);
        }
      }
      status.instanceMatrix.needsUpdate = true;
      if (status.instanceColor) status.instanceColor.needsUpdate = true;
      fields.count = fieldCount;
      fields.instanceMatrix.needsUpdate = true;
      for (const [index, key] of pathKeys.entries()) {
        const state = frame.edges.get(key);
        for (const partIndex of [index * 2, index * 2 + 1]) {
          const segment = pathParts[partIndex]!;
          dummy.position.set(segment.x, segment.y, segment.z);
          dummy.scale.set(segment.sx, segment.sy, segment.sz * (state === 'interrupted' ? 0.69 : 1));
          dummy.rotation.set(0, segment.angle ?? 0, 0);
          dummy.updateMatrix();
          routes.setMatrixAt(partIndex, dummy.matrix);
          routes.setColorAt(partIndex, color.setHex(state === 'active' ? 0x66deb9 : state === 'interrupted' ? 0xc8627a : 0x32676d));
        }
      }
      routes.instanceMatrix.needsUpdate = true;
      if (routes.instanceColor) routes.instanceColor.needsUpdate = true;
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
