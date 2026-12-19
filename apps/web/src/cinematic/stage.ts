import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createActors } from './actors';
import type { Quality, SceneFrame, SceneLayout } from './projection';
import { createWorld } from './world';

export const QUALITY_FPS: Record<Quality, number> = { minimal: 30, balanced: 45, cinematic: 60 };
const pixelDensity: Record<Quality, number> = { minimal: 0.8, balanced: 1.25, cinematic: 1.65 };
const sampleLimit = 240;

interface StageOptions {
  canvas: HTMLCanvasElement;
  layout: SceneLayout;
  quality: Quality;
  light: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onManualCamera: () => void;
  onLost: () => void;
}

export function createStage({ canvas, layout, quality, light, onSelect, onHover, onManualCamera, onLost }: StageOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = light ? 1.2 : 1.13;

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(light ? 0xe9fffd : 0xc4f3ff, light ? 0x73858d : 0x49668b, 2.45));
  const key = new THREE.DirectionalLight(0xffefd7, 2.8);
  key.position.set(-12, 20, 13);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x78d8ff, 1.75);
  rim.position.set(8, 7, -15);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(37, 1, 0.1, layout.radius * 20 + 150);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 4;
  controls.maxDistance = layout.radius * 8 + 40;
  controls.maxPolarAngle = Math.PI * 0.48;
  const world = createWorld(scene, layout, quality, light);
  const actors = createActors(scene, layout, quality);
  const meter = canvas.dataset;
  meter.frames = '0';
  const ray = new THREE.Raycaster();
  const cursor = new THREE.Vector2();
  const projected = new THREE.Vector3();
  const direction = new THREE.Vector3(0.88, 0.92, 1.24).normalize();
  const destination = new THREE.Vector3();
  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const assets = new Map(layout.assets.map(asset => [asset.id, asset]));
  const intervals: number[] = [];
  const submission: number[] = [];
  let marker: { element: HTMLElement; position: THREE.Vector3 } | null = null;
  const districtMarkers = layout.districts.map((district, index) => ({
    element: canvas.parentElement?.querySelector<HTMLElement>(`[data-district-label="${index}"]`),
    position: new THREE.Vector3(district.x, -0.3, district.z + district.depth / 2 + 0.3),
  }));
  let hoverPoint: { x: number; y: number } | null = null;
  let pointerDown: { x: number; y: number } | null = null;
  let frame: SceneFrame | null = null;
  let visible = true;
  let suspended = false;
  let reduced = false;
  let animate = true;
  let following = false;
  let moving = false;
  let raf = 0;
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

  const fitDistance = () => {
    const vertical = THREE.MathUtils.degToRad(camera.fov / 2);
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    return Math.max(12, layout.radius * 0.82 / Math.sin(Math.min(vertical, horizontal)));
  };

  function focus(position: THREE.Vector3, distance: number, snap: boolean) {
    target.copy(position);
    destination.copy(position).addScaledVector(direction, distance);
    moving = !snap && !reduced;
    if (!moving) {
      camera.position.copy(destination);
      controls.target.copy(target);
      controls.update();
    }
    invalidate();
  }

  function overview(snap = false) {
    following = false;
    focus(new THREE.Vector3(0, 0.35, 0), fitDistance(), snap);
  }

  function sizeRenderer() {
    const deviceDensity = Math.max(devicePixelRatio || 1, quality === 'cinematic' ? 1.2 : 1);
    renderer.setPixelRatio(Math.min(deviceDensity, pixelDensity[quality]) * density);
    renderer.setSize(width, height, false);
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    width = Math.round(rect.width);
    height = Math.round(rect.height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    sizeRenderer();
    if (!cameraReady) {
      cameraReady = true;
      overview(true);
    }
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

  function positionLabel(element: HTMLElement, position: THREE.Vector3) {
    projected.copy(position).project(camera);
    const x = (projected.x + 1) * width / 2;
    const y = (1 - projected.y) * height / 2;
    const show = projected.z > -1 && projected.z < 1 && x > 45 && y > 38 && x < width - 45 && y < height - 47;
    element.style.visibility = show ? 'visible' : 'hidden';
    if (show) element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -70%)`;
  }

  function draw(now: number) {
    raf = 0;
    if (disposed || !visible || document.hidden || suspended || !frame) return;
    const elapsed = lastRender ? now - lastRender : 0;
    const interval = 1000 / fps;
    const continuous = !reduced && (animate || moving || following);
    if (now + 1 < nextRender) {
      schedule();
      return;
    }
    if (!renderNeeded && !continuous) return;
    lastRender = now;
    nextRender += interval;
    if (nextRender <= now) nextRender = now + interval;
    renderNeeded = false;
    const dt = Math.min(elapsed / 1000, 0.08);
    if (!reduced && animate) timeline += dt;
    actors.update(frame, timeline, dt, reduced || !animate);
    if (following) {
      actors.guardian.getWorldPosition(target);
      target.y -= 0.2;
      destination.copy(target).addScaledVector(direction, 8.5);
    }
    if (moving || following) {
      const step = reduced ? 1 : 1 - Math.exp(-dt * 7);
      controls.target.lerp(target, step);
      camera.position.lerp(destination, step);
      if (camera.position.distanceToSquared(destination) < 0.001) moving = false;
    }
    controls.update();

    if (hoverPoint) {
      const id = pick(hoverPoint.x, hoverPoint.y);
      canvas.style.cursor = id ? 'pointer' : '';
      onHover(id);
      hoverPoint = null;
    }
    for (const label of districtMarkers) if (label.element) positionLabel(label.element, label.position);
    if (marker) positionLabel(marker.element, marker.position);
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
    if (continuous) schedule();
  }

  function manual() {
    following = false;
    moving = false;
    onManualCamera();
  }

  function start(event: PointerEvent) { pointerDown = { x: event.clientX, y: event.clientY }; }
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
  controls.addEventListener('start', manual);
  controls.addEventListener('change', invalidate);
  controls.listenToKeyEvents(canvas);
  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('keydown', manual);
  document.addEventListener('visibilitychange', updateVisibility);
  resize();

  return {
    update(next: SceneFrame | null, settings: { fps: number; reduced: boolean; animate: boolean; suspended: boolean }) {
      const wasSuspended = suspended;
      fps = settings.fps;
      animate = settings.animate;
      reduced = settings.reduced;
      suspended = settings.suspended;
      if (frame !== next) {
        if (next) world.update(next);
        frame = next;
      }
      if (reduced && moving) focus(target, offset.subVectors(destination, target).length(), true);
      if (wasSuspended !== suspended) updateVisibility();
      invalidate();
    },
    overview,
    focus(id: string) {
      const asset = assets.get(id);
      if (!asset) return;
      following = false;
      focus(new THREE.Vector3(asset.x, 0.92, asset.z), 12.8, false);
    },
    follow(enabled: boolean) {
      following = enabled;
      if (following && reduced) {
        actors.guardian.getWorldPosition(target);
        focus(target, 8.5, true);
      }
      invalidate();
    },
    label(id: string | null, element: HTMLElement | null) {
      const asset = id ? assets.get(id) : undefined;
      marker = element && asset ? { element, position: new THREE.Vector3(asset.x, 2.75, asset.z) } : null;
      invalidate();
    },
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
      observer.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener('visibilitychange', updateVisibility);
      canvas.removeEventListener('pointerdown', start);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', release);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointercancel', leave);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('keydown', manual);
      controls.dispose();
      actors.dispose();
      world.dispose();
      renderer.dispose();
      // A preset or theme update reuses the same canvas and context.
      queueMicrotask(() => { if (!canvas.isConnected) renderer.forceContextLoss(); });
    },
  };
}
