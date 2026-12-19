import * as THREE from 'three';
import { advance, createMachine, currentPose, deriveGuardianState, type EyeShape, type GuardianState, type Machine, type Pose } from './guardianState';
import { ambientReaction, ReactionQueue, reactionMotion, type ActiveReaction, type Reaction, type ReactionMotion } from './reactions';
import type { Quality, SceneFrame, SceneLayout } from './projection';

const IVORY = 0xfff1e4;
const DARK = 0x122038;
const eyeShapes: EyeShape[] = ['oval', 'arc', 'scan', 'droop', 'spark', 'bar', 'fuzz'];

/** Visual-only brain: eased state machine plus the reaction queue. It reads a projected frame and never writes back. */
export function createBrain() {
  let machine: Machine = createMachine();
  const queue = new ReactionQueue();
  let lastFrame: SceneFrame | null = null;
  let idleSince = 0;
  return {
    queue,
    get state(): GuardianState { return machine.state; },
    /** Returns the state, eased pose, and the reaction to present (queued event reaction, else ambient). */
    step(frame: SceneFrame, now: number, dt: number, instant: boolean): { state: GuardianState; pose: Pose; active: ActiveReaction | null; motion: ReactionMotion } {
      if (frame !== lastFrame) { lastFrame = frame; idleSince = now; }
      const damaged = Array.from(frame.stage.damage).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
      const desired = deriveGuardianState({ state: frame.guardian.state, cause: frame.guardian.cause, frozen: frame.signals.frozen,
        complete: frame.signals.complete, pendingVerification: frame.signals.pendingVerification });
      machine = advance(machine, desired, dt, instant);
      let active = queue.current(now);
      if (!active) {
        const ambient: Reaction | null = ambientReaction({
          waiting: frame.guardian.state === 'waiting', waitingMs: frame.signals.waitingMs, unavailable: frame.guardian.state === 'unavailable',
          frozen: frame.signals.frozen, complete: frame.signals.complete, damagedTarget: damaged?.[0] ?? null,
          damagedLabel: damaged ? frame.assets.get(damaged[0])?.label : undefined, idleSeconds: frame.signals.live ? now - idleSince : 0,
        });
        if (ambient) active = { reaction: ambient, start: 0, end: Infinity, phase: (now % ambient.duration) / ambient.duration };
      }
      const motion = active ? reactionMotion(active.reaction.kind, active.phase) : reactionMotion('glance', 0);
      return { state: machine.state, pose: currentPose(machine), active, motion };
    },
    reset() { machine = createMachine(); queue.clear(); lastFrame = null; },
  };
}

export interface GuardianInput {
  pose: Pose;
  motion: ReactionMotion;
  time: number;
  dt: number;
  reduced: boolean;
  camera: THREE.Camera;
  /** World position of the asset the guardian is attending to, if any. */
  attend: { x: number; z: number; top: number } | null;
  /** Target of the current reaction when it differs from the frame target. */
  state: GuardianState;
}

export function createGuardian(scene: THREE.Scene, layout: SceneLayout, quality: Quality) {
  const minimal = quality === 'minimal';
  const group = new THREE.Group();
  scene.add(group);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  group.add(root);

  const shell = new THREE.MeshStandardMaterial({ color: IVORY, roughness: 0.34, metalness: 0.18 });
  const plated = new THREE.MeshStandardMaterial({ color: 0x566785, roughness: 0.48, metalness: 0.28 });
  const visor = new THREE.MeshStandardMaterial({ color: DARK, roughness: 0.2, metalness: 0.45 });
  const lamp = new THREE.MeshBasicMaterial({ color: 0x72dcc4 });
  const glass = new THREE.MeshBasicMaterial({ color: 0x72dcc4, transparent: true, opacity: 0.38, depthWrite: false });
  const beam = new THREE.MeshBasicMaterial({ color: 0x72dcc4, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const frostMaterial = new THREE.MeshBasicMaterial({ color: 0xcdeaff, transparent: true, opacity: 0.4, depthWrite: false });
  const sphere = new THREE.SphereGeometry(1, minimal ? 12 : 28, minimal ? 8 : 18);
  const facet = new THREE.OctahedronGeometry(1);
  const box = new THREE.BoxGeometry();
  const arc = new THREE.TorusGeometry(1, 0.26, 6, 14, Math.PI);
  const hoop = new THREE.TorusGeometry(1, 0.026, 8, 56);
  const shieldArcGeometry = new THREE.TorusGeometry(1, 0.03, 6, 28, Math.PI * 0.9).rotateZ(Math.PI * 0.05);
  const coneGeometry = new THREE.CylinderGeometry(0.02, 0.9, 1, 20, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const tetherGeometry = new THREE.CylinderGeometry(0.025, 0.025, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const geometries = [sphere, facet, box, arc, hoop, shieldArcGeometry, coneGeometry, tetherGeometry];
  const materials = [shell, plated, visor, lamp, glass, beam, frostMaterial];

  const piece = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number, host: THREE.Object3D = body) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    host.add(mesh);
    return mesh;
  };

  piece(sphere, shell, 0, 0.02, -0.05, 0.84, 0.7, 0.65);
  piece(sphere, plated, 0, -0.25, -0.05, 0.65, 0.48, 0.54);
  piece(sphere, visor, 0, 0.07, 0.43, 0.65, 0.4, 0.26);
  piece(sphere, shell, 0, -0.39, 0.34, 0.24, 0.27, 0.21);
  piece(sphere, visor, 0, -0.39, 0.5, 0.16, 0.16, 0.08);
  const core = piece(facet, lamp, 0, -0.39, 0.58, 0.085, 0.11, 0.075);
  const coreHalo = piece(sphere, beam, 0, -0.39, 0.58, 0.3, 0.3, 0.3);

  // Emissive eyes. Each shape is a separate mesh that scales in and out, so a morph is a cross-fade of silhouettes.
  const eyes = [-1, 1].map((side) => {
    const host = new THREE.Group();
    host.position.set(side * 0.235, 0.11, 0.685);
    body.add(host);
    const shapes = new Map<EyeShape, THREE.Mesh>();
    const add = (shape: EyeShape, geometry: THREE.BufferGeometry, sx: number, sy: number, sz: number) => {
      const mesh = piece(geometry, lamp, 0, 0, 0, sx, sy, sz, host);
      mesh.userData = { sx, sy, sz };
      mesh.visible = false;
      shapes.set(shape, mesh);
    };
    add('oval', sphere, 0.1, 0.14, 0.026);
    add('arc', arc, 0.09, 0.09, 0.03);
    add('scan', box, 0.2, 0.03, 0.02);
    add('droop', box, 0.17, 0.04, 0.02);
    add('spark', facet, 0.1, 0.15, 0.03);
    add('bar', box, 0.19, 0.028, 0.02);
    add('fuzz', box, 0.14, 0.1, 0.02);
    return { host, shapes, side };
  });
  const waitDots = [-1, 0, 1].map((i) => piece(sphere, lamp, i * 0.15, 0.1, 0.69, 0.04, 0.04, 0.025));
  const weights = new Map<EyeShape, number>(eyeShapes.map((shape) => [shape, shape === 'oval' ? 1 : 0]));

  // Articulated ear fins: a root hinge on the head and a second hinge for the glassy tip.
  const fins = [-1, 1].map((side) => {
    const hinge = new THREE.Group();
    hinge.position.set(side * 0.79, 0.12, -0.08);
    body.add(hinge);
    piece(sphere, shell, side * 0.1, 0.17, 0, 0.16, 0.34, 0.11, hinge);
    const tip = new THREE.Group();
    tip.position.set(side * 0.16, 0.34, -0.02);
    hinge.add(tip);
    piece(sphere, glass, side * 0.04, 0.14, 0, 0.1, 0.28, 0.08, tip);
    return { hinge, tip, side };
  });

  const fragmentCount = minimal ? 3 : 5;
  const fragments = new THREE.InstancedMesh(facet, lamp, fragmentCount);
  fragments.frustumCulled = false;
  root.add(fragments);
  const hoverRing = piece(hoop, glass, 0, -0.82, 0, 0.59, 0.59, 0.59, root);
  hoverRing.rotation.x = Math.PI / 2;
  const shield = new THREE.Mesh(shieldArcGeometry, lamp);
  shield.scale.setScalar(0.95);
  shield.position.set(0, -0.05, 0.85);
  shield.visible = false;
  root.add(shield);
  const frost = piece(sphere, frostMaterial, 0, -0.05, -0.02, 1.0, 0.86, 0.8);
  frost.visible = false;
  const pause = [-1, 1].map((side) => {
    const bar = piece(box, frostMaterial, side * 0.13, 1.05, 0, 0.1, 0.34, 0.06, root);
    bar.visible = false;
    return bar;
  });
  const scan = new THREE.Mesh(coneGeometry, beam);
  scan.visible = false;
  scan.frustumCulled = false;
  const tether = new THREE.Mesh(tetherGeometry, beam);
  tether.visible = false;
  tether.frustumCulled = false;
  group.add(scan, tether);
  // Far-distance identification: a tall beacon and a bigger core glow.
  const beacon = new THREE.Mesh(tetherGeometry, beam);
  beacon.rotation.x = -Math.PI / 2;
  beacon.scale.set(5, 5, 14);
  beacon.visible = false;
  root.add(beacon);
  const farGlow = piece(sphere, beam, 0, -0.1, 0, 1.5, 1.5, 1.5, root);
  farGlow.visible = false;

  const home = layout.districts.toSorted((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z)[0];
  const origin = new THREE.Vector3(home?.x ?? 0, 4.1, (home?.z ?? 0) + (home?.depth ?? 0) * 0.3);
  root.position.copy(origin);
  const goal = new THREE.Vector3();
  const aim = new THREE.Vector3();
  const here = new THREE.Vector3();
  const tint = new THREE.Color();
  const dim = new THREE.Color(0x5a6572);
  const dummy = new THREE.Object3D();
  let initialized = false;
  let squashed = 1;
  let spin = 0;
  const baseScale = 1.45;

  function morph(pose: Pose, motion: ReactionMotion, reduced: boolean, blend: number, time: number) {
    const shape: EyeShape = motion.eye ?? pose.eye;
    const showDots = shape === 'dots' || (pose.eye === 'dots' && !motion.eye);
    const blink = !reduced && time % 4.8 > 4.64 && shape === 'oval' ? 0.15 : 1;
    for (const key of eyeShapes) {
      const target = !showDots && key === shape ? 1 : 0;
      const w = weights.get(key)! + (target - weights.get(key)!) * blend;
      weights.set(key, w);
      for (const eye of eyes) {
        const mesh = eye.shapes.get(key)!;
        mesh.visible = w > 0.03;
        if (!mesh.visible) continue;
        const { sx, sy, sz } = mesh.userData as { sx: number; sy: number; sz: number };
        let wy = 1;
        mesh.rotation.set(0, 0, 0);
        if (key === 'oval') { wy = blink; mesh.rotation.z = -eye.side * pose.tilt; }
        if (key === 'scan') mesh.position.y = reduced ? 0 : Math.sin(time * 4 + eye.side) * 0.045;
        if (key === 'droop') mesh.rotation.z = eye.side * 0.5;
        if (key === 'spark') mesh.rotation.z = reduced ? 0 : time * 2;
        if (key === 'fuzz') mesh.scale.set(sx * (0.5 + ((Math.sin(time * 61 + eye.side) + 1) / 2)) * w, sy * (0.3 + ((Math.cos(time * 47) + 1) / 2)) * w, sz);
        else mesh.scale.set(sx * pose.eyeW * w, sy * pose.eyeH * wy * w, sz);
      }
    }
    for (const [i, dot] of waitDots.entries()) {
      const w = showDots ? 1 : 0;
      dot.visible = showDots;
      const pulse = reduced ? 1 : 0.55 + 0.45 * Math.sin(time * 5 - i * 0.9);
      dot.scale.setScalar(0.04 * pulse * w + 0.0001);
    }
  }

  function update({ pose, motion, time, dt, reduced, camera, attend, state }: GuardianInput) {
    const t = reduced ? 0 : time;
    const blend = reduced || !initialized ? 1 : 1 - Math.exp(-12 * dt);
    const follow = reduced || !initialized ? 1 : 1 - Math.exp(-3.8 * dt);
    initialized = true;
    goal.copy(origin);
    if (attend) goal.set(attend.x + 0.9, Math.max(3.1, attend.top + 2.2), attend.z + 2.0);
    if (attend && motion.dash) {
      aim.set(attend.x, attend.top + 0.8, attend.z);
      goal.lerp(aim, Math.max(-0.4, Math.min(0.62, motion.dash * 0.6)));
    }
    if (pose.hover) goal.y += pose.hover;
    goal.y += (Math.sin(t * 2.3) * 0.19 + Math.sin(t * 4.1) * 0.04) * pose.bob + motion.hop;
    root.position.lerp(goal, follow);
    const distance = camera.position.distanceTo(root.position);
    root.scale.setScalar(baseScale * THREE.MathUtils.clamp(distance / 34, 1, 2.8));
    squashed += ((1 - motion.squash) - squashed) * Math.min(1, blend * 1.2);
    body.scale.set(1 + motion.squash * 0.5, squashed, 1 + motion.squash * 0.5);
    // Face the viewer, turning partway toward what the guardian is attending to.
    const toCamera = Math.atan2(camera.position.x - root.position.x, camera.position.z - root.position.z);
    const toTarget = attend ? Math.atan2(attend.x - root.position.x, attend.z - root.position.z) : toCamera;
    let delta = toTarget - toCamera;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    spin += (motion.spin - spin) * Math.min(1, blend * 1.4);
    body.rotation.y = toCamera + delta * (0.3 + 0.25 * Math.abs(motion.lean)) + spin + Math.sin(t * 1.1) * 0.08 + motion.headShake * Math.sin(t * 22) * 0.2
      + (reduced ? 0 : motion.shake * Math.sin(time * 55) * 0.08);
    body.rotation.x = Math.sin(t * 1.7) * 0.06 * pose.bob + pose.tilt * 0.5 + motion.lean * 0.18;
    body.rotation.z = (reduced ? 0 : motion.shake * Math.sin(time * 47) * 0.07) + pose.tilt * -0.35;

    const effectiveColor = motion.color !== undefined ? tint.setHex(pose.color).lerp(new THREE.Color(motion.color), 0.65).getHex() : pose.color;
    tint.setHex(effectiveColor).lerp(dim, pose.dim);
    lamp.color.copy(tint);
    glass.color.copy(tint);
    beam.color.copy(tint);
    const flicker = pose.fuzz && !reduced ? 0.6 + 0.4 * Math.sin(time * 70) : 1;
    glass.opacity = (minimal ? 0.25 : 0.38) * (1 - pose.dim * 0.6);
    beam.opacity = Math.min(0.5, 0.12 + (pose.coreGlow + motion.coreFlash) * 0.2) * flicker;
    core.rotation.y = t * 1.35;
    core.scale.setScalar(0.085 * (0.8 + pose.coreGlow * 0.5 + motion.coreFlash * 0.7));
    coreHalo.scale.setScalar(0.22 + pose.coreGlow * 0.14 + motion.coreFlash * 0.2);
    morph(pose, motion, reduced, blend, time);

    for (const fin of fins) {
      const perk = THREE.MathUtils.clamp(pose.ears + motion.earsAdd, -1.2, 1.2);
      const flick = reduced ? 0 : Math.sin(t * 2.2 + fin.side) * 0.07 + (motion.earsAdd > 0.5 ? Math.sin(t * 18) * 0.06 : 0);
      fin.hinge.rotation.z = fin.side * -(0.38 - perk * 0.4 + pose.earSpread * 0.6) + flick * fin.side;
      fin.tip.rotation.z = fin.side * -(0.1 - perk * 0.55) + flick * 0.5 * fin.side;
    }

    // Fragments orbit, tuck in, scatter low, or assemble into a shield arc in front of the guardian.
    const shielding = pose.fragments === 'shield' || motion.shield;
    for (let i = 0; i < fragmentCount; i++) {
      const phase = t * (state === 'waiting' ? 1.3 : 0.58) + i * (Math.PI * 2 / fragmentCount);
      const spread = (i - (fragmentCount - 1) / 2) / ((fragmentCount - 1) / 2 || 1);
      let x = Math.cos(phase) * 1.04;
      let y = -0.15 + Math.sin(phase * 2) * 0.13;
      let z = Math.sin(phase) * 0.62;
      if (shielding) { x = spread * 0.78; y = -0.02 + Math.cos(spread * 1.2) * 0.2; z = 0.88 - Math.abs(spread) * 0.25; }
      else if (pose.fragments === 'tight') { x *= 0.72; z *= 0.8; y = -0.35 + Math.sin(phase) * 0.04; }
      else if (pose.fragments === 'scatter') { x *= 1.15; y = -0.62 + Math.sin(phase * 3) * 0.05; z *= 1.1; }
      dummy.position.set(x, y, z);
      dummy.rotation.set(phase, phase * 0.65, 0);
      dummy.scale.set(0.053, 0.085, 0.053).multiplyScalar(shielding ? 1.35 : 1);
      dummy.updateMatrix();
      fragments.setMatrixAt(i, dummy.matrix);
    }
    fragments.instanceMatrix.needsUpdate = true;
    shield.visible = shielding && !minimal;
    shield.rotation.z = shielding ? Math.sin(t * 2) * 0.02 : 0;
    hoverRing.material = glass;
    frost.visible = pose.frost > 0.05;
    frostMaterial.opacity = 0.42 * pose.frost;
    for (const bar of pause) bar.visible = pose.frost > 0.5;

    // Holo scan cone and tether beam point at the attended asset.
    here.copy(root.position);
    scan.visible = Boolean(attend && pose.cone) && !minimal;
    tether.visible = Boolean(attend && pose.tether);
    if (attend) {
      aim.set(attend.x, attend.top * 0.8, attend.z);
      const length = here.distanceTo(aim);
      if (scan.visible) {
        scan.position.copy(here).add(dummy.position.set(0, -0.1, 0));
        scan.lookAt(aim);
        scan.scale.set(1, 1, length);
        scan.rotation.z += reduced ? 0 : Math.sin(t * 2.6) * 0.06;
      }
      if (tether.visible) {
        tether.position.copy(here).add(dummy.position.set(0, -0.5, 0));
        tether.lookAt(aim);
        tether.scale.set(1, 1, Math.max(0.1, length));
      }
    }
    const far = distance > 42;
    beacon.visible = far;
    farGlow.visible = far;
    if (far) beacon.position.set(0, 7, 0);
  }

  function hit(ray: THREE.Raycaster) {
    const sphereHit = new THREE.Sphere(root.position, 1.35 * root.scale.x);
    return ray.ray.intersectsSphere(sphereHit);
  }
  function worldPosition(out: THREE.Vector3) { return root.getWorldPosition(out); }

  function dispose() {
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    fragments.dispose();
    group.removeFromParent();
  }

  return { root, update, hit, worldPosition, dispose };
}
