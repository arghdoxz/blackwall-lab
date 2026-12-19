import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createActors } from './actors';
import { createDirector, handOver, offer, resume, setEnabled, shotPose, step as stepDirector, type Beat, type DirectorState } from './director';
import { createEffects, moodFor } from './effects';
import { NO_INSETS, arcLerp, boundsOf, cornersOf, easeInOut, frameBox, insetView, poseOf, positionOf, type CameraPose, type Insets } from './framing';
import { createBrain, createGuardian } from './guardian';
import { MOODS, type MoodName } from './palette';
import type { Quality, SceneFrame, SceneLayout } from './projection';
import { uiReaction, type ActiveReaction, type Reaction } from './reactions';
import { createWorld } from './world';
import { districtHealth } from '../story';

export const QUALITY_FPS: Record<Quality, number> = { minimal: 30, balanced: 45, cinematic: 60 };
const pixelDensity: Record<Quality, number> = { minimal: 0.8, balanced: 1.25, cinematic: 1.65 };
const sampleLimit = 240;
const labelLimit = 9;
const MOVE_SECONDS = 0.95;
const SHOT_MOVE_SECONDS = 1.7;

export interface ReactionView { kind: string; emote: string; text: string; target: string | null; decorative: boolean }
export interface DirectorView { enabled: boolean; manual: boolean; shot: string | null }

interface StageOptions {
  canvas: HTMLCanvasElement;
  layout: SceneLayout;
  quality: Quality;
  light: boolean;
  directorEnabled?: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onManualCamera: () => void;
  onLost: () => void;
  onReaction?: (reaction: ReactionView | null) => void;
  onDirector?: (state: DirectorView) => void;
}

export function createStage({ canvas, layout, quality, light, directorEnabled = false, onSelect, onHover, onManualCamera, onLost, onReaction, onDirector }: StageOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = light ? 1.2 : 1.13;

  const scene = new THREE.Scene();
  const hemisphere = new THREE.HemisphereLight(MOODS.calm.sky, MOODS.calm.ground, MOODS.calm.intensity);
  if (light) { hemisphere.color.setHex(0xe9fffd); hemisphere.groundColor.setHex(0x73858d); }
  scene.add(hemisphere);
  const key = new THREE.DirectionalLight(0xffefd7, 2.8);
  key.position.set(-12, 20, 13);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x78d8ff, 1.75);
  rim.position.set(8, 7, -15);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(37, 1, 0.1, layout.radius * 24 + 200);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 4;
  controls.maxDistance = layout.radius * 8 + 40;
  controls.maxPolarAngle = Math.PI * 0.48;
  const world = createWorld(scene, layout, quality, light);
  const actors = createActors(scene, layout, quality, world.paths, world.bundledPaths);
  const effects = createEffects(scene, layout, quality, light, world.anchor);
  const guardian = createGuardian(scene, layout, quality, light);
  const brain = createBrain();
  const meter = canvas.dataset;
  meter.frames = '0';
  const ray = new THREE.Raycaster();
  const cursor = new THREE.Vector2();
  const projected = new THREE.Vector3();
  const direction = new THREE.Vector3(0.88, 0.92, 1.24).normalize();
  const point = new THREE.Vector3();
  const target = new THREE.Vector3();
  const assets = new Map(layout.assets.map(asset => [asset.id, asset]));
  const districtOf = new Map(layout.districts.map(district => [district.id, district]));
  const bounds = boundsOf(layout.districts);
  const corners = cornersOf(bounds);
  const intervals: number[] = [];
  const submission: number[] = [];
  let marker: { element: HTMLElement; position: THREE.Vector3 } | null = null;
  let emoteElement: HTMLElement | null = null;
  const districtMarkers = layout.districts.map((district, index) => ({
    element: canvas.parentElement?.querySelector<HTMLElement>(`[data-district-label="${index}"]`),
    position: new THREE.Vector3(district.x, -0.3, district.z + district.depth / 2 + 0.3),
  }));

  // Imperative overlay: pooled asset labels and district badges. It is pure presentation of the scoped frame.
  const overlay = document.createElement('div');
  overlay.className = 'cinematic-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  const badges = layout.districts.map((district, index) => {
    const element = document.createElement('span');
    element.className = 'cinematic-badge';
    element.dataset.districtBadge = String(index);
    element.hidden = true;
    overlay.append(element);
    return { element, district, text: '' };
  });
  const labels = Array.from({ length: labelLimit }, () => {
    const element = document.createElement('span');
    element.className = 'cinematic-asset-label';
    element.hidden = true;
    overlay.append(element);
    return element;
  });
  canvas.parentElement?.append(overlay);
  let hoverPoint: { x: number; y: number } | null = null;
  let pointerDown: { x: number; y: number } | null = null;
  let frame: SceneFrame | null = null;
  let visible = true;
  let suspended = false;
  let reduced = false;
  let animate = true;
  let following = false;
  let raf = 0;
  let wake = 0;
  let frames = 0;
  let lastRender = 0;
  let nextRender = 0;
  let timeline = 0;
  let fps = QUALITY_FPS[quality];
  let density = 1;
  let width = 1;
  let height = 1;
  let disposed = false;
  let cameraReady = false;
  let renderNeeded = true;
  let transition: { from: CameraPose; to: CameraPose; elapsed: number; duration: number } | null = null;
  let director: DirectorState = createDirector(directorEnabled);
  let shotKey = '';
  let reactionKey = '';
  let insets: Insets = NO_INSETS;
  let overviewPose: CameraPose = poseOf({ x: 0, y: 0.35, z: 0 }, { x: 14, y: 14, z: 18 });
  let currentMood: MoodName = 'calm';
  const moodSky = new THREE.Color(MOODS.calm.sky);
  const moodGround = new THREE.Color(MOODS.calm.ground);
  const moodTarget = new THREE.Color();
  let moodIntensity: number = MOODS.calm.intensity;
  const now = () => performance.now() / 1000;
  const announceDirector = () => onDirector?.({ enabled: director.enabled, manual: director.manual, shot: director.current?.kind ?? null });

  const currentPose = () => poseOf(controls.target, camera.position);
  function computeOverview() {
    const view = insetView(width, height, camera.fov, insets);
    const fit = frameBox(corners, { x: 0, y: 0.35, z: 0 }, direction, view.fov, view.aspect, 0.95);
    overviewPose = poseOf(fit.target, { x: fit.target.x + direction.x * fit.distance, y: fit.target.y + direction.y * fit.distance, z: fit.target.z + direction.z * fit.distance });
    controls.maxDistance = Math.max(layout.radius * 8 + 40, overviewPose.radius * 1.9);
  }

  function applyPose(pose: CameraPose) {
    const position = positionOf(pose);
    controls.target.set(pose.tx, pose.ty, pose.tz);
    camera.position.set(position.x, position.y, position.z);
    controls.update();
  }

  function moveTo(pose: CameraPose, snap: boolean, seconds = MOVE_SECONDS) {
    if (snap || reduced) {
      transition = null;
      applyPose(pose);
    } else transition = { from: currentPose(), to: pose, elapsed: 0, duration: seconds };
    invalidate();
  }

  function overview(snap = false) {
    following = false;
    moveTo(overviewPose, snap);
  }

  function focusPose(id: string, distance = 12.8): CameraPose | null {
    const asset = assets.get(id);
    if (!asset) return null;
    const at = { x: asset.x, y: 0.92, z: asset.z };
    return poseOf(at, { x: at.x + direction.x * distance, y: at.y + direction.y * distance, z: at.z + direction.z * distance });
  }

  /** Follow framing: the guardian and the asset it attends to, plus their neighbourhood. */
  function followPoseFor(attend: { x: number; z: number; top: number } | null): CameraPose {
    guardian.worldPosition(target);
    let separation = 0;
    if (attend) {
      separation = Math.hypot(attend.x - target.x, attend.z - target.z);
      target.set((target.x + attend.x) / 2, (target.y + attend.top) / 2 - 0.5, (target.z + attend.z) / 2);
    } else target.y -= 0.9;
    const radius = Math.min(40, Math.max(15.5, 8 + separation * 1.6));
    return poseOf(target, { x: target.x + direction.x * radius, y: target.y + direction.y * radius, z: target.z + direction.z * radius });
  }

  function sizeRenderer() {
    const deviceDensity = Math.max(devicePixelRatio || 1, quality === 'cinematic' ? 1.2 : 1);
    renderer.setPixelRatio(Math.min(deviceDensity, pixelDensity[quality]) * density);
    renderer.setSize(width, height, false);
  }

  /** Shift the projection so the camera's centre is the centre of the free (un-overlaid) area. */
  function applyView() {
    const view = insetView(width, height, camera.fov, insets);
    if (view.shiftX === 0 && view.shiftY === 0) camera.clearViewOffset();
    else camera.setViewOffset(width, height, -view.shiftX, -view.shiftY, width, height);
    camera.updateProjectionMatrix();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    camera.aspect = width / height;
    applyView();
    sizeRenderer();
    const wasOverview = !cameraReady || currentPose().radius >= overviewPose.radius * 0.97;
    computeOverview();
    if (!cameraReady) {
      cameraReady = true;
      overview(true);
    } else if (wasOverview && !director.current) applyPose(overviewPose);
    invalidate();
  }

  function pick(clientX: number, clientY: number) {
    const rect = canvas.getBoundingClientRect();
    cursor.set((clientX - rect.left) / rect.width * 2 - 1, (1 - (clientY - rect.top) / rect.height) * 2 - 1);
    ray.setFromCamera(cursor, camera);
    return world.pick(ray);
  }

  function schedule() {
    if (!raf && !disposed && visible && !document.hidden && !suspended) raf = requestAnimationFrame(draw);
  }

  function invalidate() {
    renderNeeded = true;
    schedule();
  }

  function wakeIn(seconds: number) {
    clearTimeout(wake);
    if (Number.isFinite(seconds)) wake = window.setTimeout(() => { if (!disposed) invalidate(); }, Math.max(30, seconds * 1000 + 40));
  }

  function place(element: HTMLElement, position: THREE.Vector3, margin = 38, clamp = false) {
    projected.copy(position).project(camera);
    let x = (projected.x + 1) * width / 2;
    let y = (1 - projected.y) * height / 2;
    if (clamp && projected.z > -1 && projected.z < 1) { x = Math.min(width - margin - 8, Math.max(margin + 8, x)); y = Math.min(height - margin - 10, Math.max(margin + 26, y)); }
    const show = projected.z > -1 && projected.z < 1 && x > margin + 7 && y > margin && x < width - margin - 7 && y < height - margin - 9;
    element.style.visibility = show ? 'visible' : 'hidden';
    if (show) element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -70%)`;
    return show;
  }

  /** Summary badges appear for large organizations once a district no longer fills the view. */
  const badgeActive = (index: number) => layout.assets.length > 50 && Boolean(world.districtBadge[index]);

  function updateOverlay() {
    if (!frame) return;
    const far = world.districtFar;
    for (const [index, badge] of badges.entries()) {
      const show = badgeActive(index);
      badge.element.hidden = !show;
      if (!show) continue;
      const members: { id: string; integrity: number; availability: number; restricted: boolean; quarantined: boolean; suspended: boolean }[] = [];
      for (const asset of layout.assets) {
        if (asset.deptId !== badge.district.id) continue;
        const state = frame.assets.get(asset.id);
        if (state) members.push(state);
      }
      // Same definition as the Spectator storyboard: affected = damaged now; controls on healthy assets are counted separately.
      const { affected, controlled, total } = districtHealth(members);
      const text = `${badge.district.label} · ${affected ? `${affected} of ${total} affected` : controlled ? `${controlled} of ${total} under control` : `healthy · ${total}`}`;
      if (text !== badge.text) {
        badge.text = text;
        badge.element.textContent = text;
        badge.element.dataset.health = affected ? 'affected' : controlled ? 'controlled' : 'healthy';
        badge.element.dataset.total = String(total);
        badge.element.dataset.affected = String(affected);
      }
      point.set(badge.district.x, 1.4, badge.district.z + badge.district.depth * 0.18);
      place(badge.element, point);
    }
    // Labels: selected and hovered assets use the React tag, so here only affected and near assets.
    let used = 0;
    const wanted: { id: string; score: number }[] = [];
    for (const asset of layout.assets) {
      const state = frame.assets.get(asset.id);
      const affected = (frame.stage.damage.get(asset.id) ?? 0) > 0 || state?.restricted || state?.quarantined || state?.suspended;
      const index = layout.districts.findIndex(district => district.id === asset.deptId);
      if (far[index] && !affected) continue;
      const distance = Math.hypot(camera.position.x - asset.x, camera.position.y, camera.position.z - asset.z);
      if (affected) wanted.push({ id: asset.id, score: distance - 1000 });
      else if (distance < 15) wanted.push({ id: asset.id, score: distance });
    }
    wanted.sort((a, b) => a.score - b.score);
    for (const entry of wanted) {
      if (used >= labelLimit) break;
      if (entry.id === frame.selected) continue;
      const element = labels[used]!;
      const asset = assets.get(entry.id)!;
      const text = frame.assets.get(entry.id)?.label ?? asset.label;
      if (element.textContent !== text) element.textContent = text;
      if (world.anchor(entry.id, point, 0.5) && place(element, point, 30)) { element.hidden = false; used++; }
    }
    for (let i = used; i < labelLimit; i++) labels[i]!.hidden = true;
  }

  function present(active: ActiveReaction | null) {
    const next = active ? `${active.reaction.kind}|${active.reaction.emote}|${active.reaction.target ?? ''}` : '';
    if (next === reactionKey) return;
    reactionKey = next;
    onReaction?.(active ? { kind: active.reaction.kind, emote: active.reaction.emote, text: active.reaction.text, target: active.reaction.target, decorative: Boolean(active.reaction.decorative) } : null);
    if (active && Number.isFinite(active.end)) wakeIn(active.end - now());
  }

  function directCamera(stamp: number) {
    const before = director;
    director = stepDirector(director, stamp);
    const shot = director.current;
    const key = shot ? `${shot.kind}:${shot.targetId}:${shot.seq ?? ''}` : '';
    if (key !== shotKey) {
      shotKey = key;
      announceDirector();
      if (shot) {
        const asset = assets.get(shot.targetId);
        const district = asset ? districtOf.get(asset.deptId) : undefined;
        if (asset && district) {
          const radius = Math.hypot(district.width, district.depth) / 2;
          moveTo(shotPose(shot, asset, { cx: district.x, cz: district.z, radius }, overviewPose), false, SHOT_MOVE_SECONDS);
        }
      } else if (before.current && !director.manual && director.enabled) moveTo(overviewPose, false, SHOT_MOVE_SECONDS);
    }
    if (shot && reduced) wakeIn(shot.dwell - (stamp - director.startedAt));
  }

  function draw(frameTime: number) {
    raf = 0;
    if (disposed || !visible || document.hidden || suspended || !frame) return;
    const elapsed = lastRender ? frameTime - lastRender : 0;
    const interval = 1000 / fps;
    const directing = director.enabled && !director.manual && director.current !== null;
    const continuous = !reduced && (animate || transition !== null || following || directing);
    if (frameTime + 1 < nextRender) {
      schedule();
      return;
    }
    if (!renderNeeded && !continuous) return;
    lastRender = frameTime;
    nextRender += interval;
    if (nextRender <= frameTime) nextRender = frameTime + interval;
    renderNeeded = false;
    const dt = Math.min(elapsed / 1000, 0.08);
    const still = reduced || !animate;
    if (!still) timeline += dt;
    const stamp = now();

    const step = brain.step(frame, stamp, dt, still);
    const motion = still ? { ...step.motion, hop: 0, squash: 0, spin: 0, shake: 0, dash: 0, headShake: 0, lean: 0 } : step.motion;
    present(step.active);
    const attendId = step.active?.reaction.target ?? frame.guardian.target;
    const attend = attendId && world.anchor(attendId, point, 0) ? { x: point.x, z: point.z, top: point.y } : null;
    guardian.update({ pose: step.pose, motion, time: timeline, dt, reduced: still, camera, attend, state: step.state, viewportHeight: height,
      reactionKind: step.active && !step.active.reaction.decorative ? step.active.reaction.kind : null, reactionPhase: step.active?.phase ?? 0 });
    world.tick(timeline, camera, height, still);
    actors.update(frame, timeline, still, world.bundled);
    effects.tick(timeline, still, camera.position.distanceTo(controls.target));
    directCamera(stamp);

    if (following) {
      const pose = currentPose();
      const blend = reduced ? 1 : 1 - Math.exp(-dt * 4);
      applyPose({ ...arcLerp(pose, followPoseFor(attend), blend) });
    } else if (transition) {
      transition.elapsed += reduced ? transition.duration : dt;
      const t = Math.min(1, transition.elapsed / transition.duration);
      applyPose(arcLerp(transition.from, transition.to, easeInOut(t)));
      if (t >= 1) transition = null;
    }
    controls.update();

    if (hoverPoint) {
      const id = pick(hoverPoint.x, hoverPoint.y);
      canvas.style.cursor = id ? 'pointer' : '';
      onHover(id);
      hoverPoint = null;
    }
    // Mood eases between calm, alert and recovery from the scoped stage phase.
    const mood = MOODS[currentMood];
    const ease = still ? 1 : 1 - Math.exp(-dt * 2.2);
    hemisphere.color.lerp(light ? moodTarget.setHex(0xe9fffd) : moodSky.setHex(mood.sky), ease);
    hemisphere.groundColor.lerp(light ? moodGround.setHex(0x73858d) : moodGround.setHex(mood.ground), ease);
    moodIntensity += (mood.intensity * (light ? 1.04 : 1) - moodIntensity) * ease;
    hemisphere.intensity = moodIntensity;

    for (const [index, label] of districtMarkers.entries()) {
      if (!label.element) continue;
      // The district name is part of its summary badge when one is showing.
      if (badgeActive(index)) label.element.style.visibility = 'hidden';
      else place(label.element, label.position, 45);
    }
    if (marker) place(marker.element, marker.position, 45);
    if (emoteElement) {
      guardian.worldPosition(point);
      point.y += 1.5;
      place(emoteElement, point, 30, true);
    }
    updateOverlay();
    const started = performance.now();
    world.detail(camera.position.distanceTo(controls.target));
    renderer.render(scene, camera);
    const cost = performance.now() - started;
    meter.frames = String(++frames);
    meter.pixelRatio = renderer.getPixelRatio().toFixed(2);
    if (continuous && elapsed > 0 && elapsed < 500) {
      intervals.push(elapsed);
      submission.push(cost);
      if (intervals.length > sampleLimit) {
        intervals.shift();
        submission.shift();
      }
      if (frames % 90 === 0 && intervals.length >= 45) {
        const recent = intervals.slice(-45);
        const delayed = recent.filter(value => value > interval * 1.55).length;
        const next = delayed > 18 ? Math.max(0.6, density - 0.15) : delayed < 3 ? Math.min(1, density + 0.05) : density;
        if (next !== density) {
          density = next;
          sizeRenderer();
        }
      }
    }
    if (continuous || transition) schedule();
  }

  /** Any pointer, wheel or key input hands the camera to the viewer until they resume the director. */
  function manual() {
    following = false;
    transition = null;
    if (director.enabled && !director.manual) {
      director = handOver(director);
      shotKey = '';
      announceDirector();
    }
    onManualCamera();
  }

  function start(event: PointerEvent) { pointerDown = { x: event.clientX, y: event.clientY }; manual(); }
  function wheel() { manual(); }
  function keys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      director = setEnabled(director, false);
      shotKey = '';
      transition = null;
      announceDirector();
      onManualCamera();
      return;
    }
    manual();
  }
  function move(event: PointerEvent) {
    if (event.buttons !== 0 || event.pointerType === 'touch') return;
    hoverPoint = { x: event.clientX, y: event.clientY };
    invalidate();
  }
  function leave() { pointerDown = null; hoverPoint = null; onHover(null); }
  function release(event: PointerEvent) {
    if (pointerDown && event.button === 0 && Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) < 5) {
      const id = pick(event.clientX, event.clientY);
      if (id) onSelect(id);
      else if (guardian.hit(ray)) { brain.queue.push(uiReaction('wave', null), now()); invalidate(); }
    }
    pointerDown = null;
  }
  function lost(event: Event) {
    event.preventDefault();
    if (!disposed) onLost();
  }
  function updateVisibility() {
    if (document.hidden || !visible || suspended) {
      cancelAnimationFrame(raf);
      raf = 0;
      lastRender = 0;
      nextRender = 0;
    } else invalidate();
  }

  const observer = new IntersectionObserver(entries => {
    visible = entries[0]?.isIntersecting ?? false;
    updateVisibility();
  });
  observer.observe(canvas);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  controls.addEventListener('change', invalidate);
  controls.listenToKeyEvents(canvas);
  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('wheel', wheel, { passive: true });
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('keydown', keys);
  document.addEventListener('visibilitychange', updateVisibility);
  resize();

  return {
    setInsets(next: Insets) {
      if (next.top === insets.top && next.left === insets.left && next.right === insets.right && next.bottom === insets.bottom) return;
      insets = { ...next };
      if (!cameraReady) return;
      const wasOverview = currentPose().radius >= overviewPose.radius * 0.97;
      applyView();
      computeOverview();
      if (wasOverview && !director.current) applyPose(overviewPose);
      invalidate();
    },
    update(next: SceneFrame | null, settings: { fps: number; reduced: boolean; animate: boolean; suspended: boolean }) {
      const wasSuspended = suspended;
      fps = settings.fps;
      animate = settings.animate;
      reduced = settings.reduced;
      suspended = settings.suspended;
      if (frame !== next) {
        if (next) {
          world.update(next);
          effects.update(next);
          currentMood = moodFor(next);
        }
        frame = next;
      }
      if (reduced && transition) { applyPose(transition.to); transition = null; }
      if (wasSuspended !== suspended) updateVisibility();
      invalidate();
    },
    /** Defender-visible reactions and director beats for the tick that just became current. */
    react(reactions: readonly Reaction[], beats: readonly Beat[]) {
      const stamp = now();
      brain.queue.pushAll(reactions, stamp);
      director = offer(director, beats, stamp);
      announceDirector();
      invalidate();
    },
    overview,
    focus(id: string) {
      const pose = focusPose(id);
      if (!pose) return;
      following = false;
      moveTo(pose, false);
    },
    follow(enabled: boolean) {
      following = enabled;
      if (following && reduced) applyPose(followPoseFor(frame?.guardian.target && world.anchor(frame.guardian.target, point, 0) ? { x: point.x, z: point.z, top: point.y } : null));
      invalidate();
    },
    resumeDirector() {
      director = resume(director);
      shotKey = '';
      announceDirector();
      invalidate();
    },
    setDirector(enabled: boolean) {
      director = setEnabled(director, enabled);
      shotKey = '';
      if (!enabled) transition = null;
      announceDirector();
      invalidate();
    },
    label(id: string | null, element: HTMLElement | null) {
      const asset = id ? assets.get(id) : undefined;
      marker = element && asset ? { element, position: new THREE.Vector3(asset.x, (world.tops[layout.assets.indexOf(asset)] ?? 1.8) + 0.9, asset.z) } : null;
      if (id && asset) brain.queue.push(uiReaction('glance', id, asset.label), now());
      invalidate();
    },
    emote(element: HTMLElement | null) { emoteElement = element; invalidate(); },
    metrics() {
      const summarize = (values: number[]) => {
        const sorted = values.toSorted((a, b) => a - b);
        return { p50: sorted[Math.floor(sorted.length * 0.5)] ?? null, p95: sorted[Math.floor(sorted.length * 0.95)] ?? null };
      };
      return {
        samples: intervals.length, intervalMs: summarize(intervals), submissionMs: summarize(submission),
        calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures, pixelRatio: renderer.getPixelRatio(),
      };
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(wake);
      observer.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', updateVisibility);
      canvas.removeEventListener('pointerdown', start);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', release);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointercancel', leave);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('keydown', keys);
      controls.dispose();
      overlay.remove();
      actors.dispose();
      effects.dispose();
      guardian.dispose();
      world.dispose();
      renderer.dispose();
      // A preset or theme update reuses the same canvas and context.
      queueMicrotask(() => { if (!canvas.isConnected) renderer.forceContextLoss(); });
    },
  };
}
