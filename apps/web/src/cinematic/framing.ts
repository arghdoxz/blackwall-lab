/** Pure camera framing math. No Three.js types so it is unit-testable. */
export interface Vec3 { x: number; y: number; z: number }
export interface Box { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }

export function boundsOf(districts: readonly { x: number; z: number; width: number; depth: number }[], minY = -1.3, maxY = 2.4): Box {
  const box: Box = { minX: Infinity, maxX: -Infinity, minY, maxY, minZ: Infinity, maxZ: -Infinity };
  for (const d of districts) {
    box.minX = Math.min(box.minX, d.x - d.width / 2); box.maxX = Math.max(box.maxX, d.x + d.width / 2);
    box.minZ = Math.min(box.minZ, d.z - d.depth / 2); box.maxZ = Math.max(box.maxZ, d.z + d.depth / 2);
  }
  if (!Number.isFinite(box.minX)) return { minX: -6, maxX: 6, minY, maxY, minZ: -6, maxZ: 6 };
  return box;
}

export const centerOf = (box: Box): Vec3 => ({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, z: (box.minZ + box.maxZ) / 2 });
export const cornersOf = (box: Box): Vec3[] => {
  const out: Vec3[] = [];
  for (const x of [box.minX, box.maxX]) for (const y of [box.minY, box.maxY]) for (const z of [box.minZ, box.maxZ]) out.push({ x, y, z });
  return out;
};
const normalize = (v: Vec3): Vec3 => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Exact distance along `direction` (from target toward camera) at which every point fits the view frustum,
 * for a perspective camera with vertical fov (degrees) and aspect. `fill` is the fraction of the half-extent used.
 */
export function fitDistance(points: readonly Vec3[], target: Vec3, direction: Vec3, fovDeg: number, aspect: number, fill = 0.94): number {
  const forward = normalize(direction);
  const right = normalize(cross({ x: 0, y: 1, z: 0 }, forward));
  const up = cross(forward, right);
  const tanV = Math.tan((fovDeg * Math.PI / 180) / 2) * fill;
  const tanH = tanV * aspect;
  let distance = 1;
  for (const p of points) {
    const r = { x: p.x - target.x, y: p.y - target.y, z: p.z - target.z };
    const depth = dot(r, forward);
    distance = Math.max(distance, Math.abs(dot(r, right)) / tanH + depth, Math.abs(dot(r, up)) / tanV + depth);
  }
  return distance;
}

/** Share of the viewport width/height the points cover at this distance (diagnostic and test helper). */
export function coverage(points: readonly Vec3[], target: Vec3, direction: Vec3, distance: number, fovDeg: number, aspect: number) {
  const forward = normalize(direction);
  const right = normalize(cross({ x: 0, y: 1, z: 0 }, forward));
  const up = cross(forward, right);
  const tanV = Math.tan((fovDeg * Math.PI / 180) / 2);
  const tanH = tanV * aspect;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    const r = { x: p.x - target.x, y: p.y - target.y, z: p.z - target.z };
    const depth = distance - dot(r, forward);
    const nx = dot(r, right) / (depth * tanH);
    const ny = dot(r, up) / (depth * tanV);
    minX = Math.min(minX, nx); maxX = Math.max(maxX, nx); minY = Math.min(minY, ny); maxY = Math.max(maxY, ny);
  }
  return { width: (maxX - minX) / 2, height: (maxY - minY) / 2, minX, maxX, minY, maxY };
}

export interface CameraPose { tx: number; ty: number; tz: number; radius: number; theta: number; phi: number }
export const poseOf = (target: Vec3, camera: Vec3): CameraPose => {
  const dx = camera.x - target.x, dy = camera.y - target.y, dz = camera.z - target.z;
  const radius = Math.hypot(dx, dy, dz) || 1;
  return { tx: target.x, ty: target.y, tz: target.z, radius, theta: Math.atan2(dx, dz), phi: Math.acos(Math.min(1, Math.max(-1, dy / radius))) };
};
export const positionOf = (pose: CameraPose): Vec3 => ({
  x: pose.tx + pose.radius * Math.sin(pose.phi) * Math.sin(pose.theta),
  y: pose.ty + pose.radius * Math.cos(pose.phi),
  z: pose.tz + pose.radius * Math.sin(pose.phi) * Math.cos(pose.theta),
});
const shortest = (a: number, b: number) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
export const easeInOut = (t: number) => t * t * (3 - 2 * t);

/** Spherical arc: the camera swings around the scene instead of cutting through it. */
export function arcLerp(a: CameraPose, b: CameraPose, t: number): CameraPose {
  const e = Math.min(1, Math.max(0, t));
  return {
    tx: a.tx + (b.tx - a.tx) * e, ty: a.ty + (b.ty - a.ty) * e, tz: a.tz + (b.tz - a.tz) * e,
    radius: Math.exp(Math.log(a.radius) + (Math.log(b.radius) - Math.log(a.radius)) * e),
    theta: a.theta + shortest(a.theta, b.theta) * e, phi: a.phi + (b.phi - a.phi) * e,
  };
}

/** Centre the projected extents, then fit. Iterates because perspective makes the box centre differ from the screen centre. */
export function frameBox(points: readonly Vec3[], center: Vec3, direction: Vec3, fovDeg: number, aspect: number, fill = 0.94): { target: Vec3; distance: number } {
  const forward = normalize(direction);
  const right = normalize(cross({ x: 0, y: 1, z: 0 }, forward));
  const up = cross(forward, right);
  const target = { ...center };
  let distance = fitDistance(points, target, direction, fovDeg, aspect, fill);
  const tanV = Math.tan((fovDeg * Math.PI / 180) / 2);
  for (let i = 0; i < 6; i++) {
    const c = coverage(points, target, direction, distance, fovDeg, aspect);
    const dx = (c.minX + c.maxX) / 2 * distance * tanV * aspect;
    const dy = (c.minY + c.maxY) / 2 * distance * tanV;
    if (Math.abs(dx) + Math.abs(dy) < 0.01) break;
    target.x += right.x * dx + up.x * dy; target.y += right.y * dx + up.y * dy; target.z += right.z * dx + up.z * dy;
    distance = fitDistance(points, target, direction, fovDeg, aspect, fill);
  }
  return { target, distance };
}

export interface Insets { top: number; right: number; bottom: number; left: number }
export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * Free-area framing. Overlays cover part of the canvas, so the scene is fitted to the free rectangle and the
 * projection is shifted (camera.setViewOffset) so that rectangle's centre is where the scene is centred.
 * Returns the effective vertical fov/aspect of the free rectangle and the pixel shift of the principal point.
 */
export function insetView(width: number, height: number, fovDeg: number, insets: Insets = NO_INSETS) {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
  const left = clamp(insets.left, width * 0.45), right = clamp(insets.right, width * 0.45);
  const top = clamp(insets.top, height * 0.45), bottom = clamp(insets.bottom, height * 0.45);
  const freeW = Math.max(1, width - left - right), freeH = Math.max(1, height - top - bottom);
  const shiftX = (left - right) / 2, shiftY = (top - bottom) / 2;
  const fov = 2 * Math.atan(Math.tan(fovDeg * Math.PI / 360) * freeH / height) * 180 / Math.PI;
  return { fov, aspect: freeW / freeH, shiftX, shiftY, freeW, freeH };
}
