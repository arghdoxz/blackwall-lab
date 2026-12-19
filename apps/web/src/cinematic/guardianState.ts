/**
 * Guardian state machine shared by the 3D guardian and the 2D glyph.
 * Everything here is presentation only: it never feeds back into the simulation.
 *
 * Supported states and their observable source:
 *  - the ten projection states (monitoring ... unavailable) come from scoped events and live defender request state;
 *  - observing: an `evidence` event is the relevant event at this tick;
 *  - awaitingVerification: a disruptive accepted action whose `verifyByTick` window is still open;
 *  - frozen: the run is stopped (live) or a `run_frozen` event is recorded;
 *  - complete: the run is complete (live).
 * Unsupported (no observable field exists, so they are deliberately never produced):
 *  - selecting: the harness records no separate "candidate selected" signal before acceptance;
 *  - awaitingAuthorization: operator review is a UI flow, not a recorded defender state.
 */
export type ProjectedState = 'monitoring' | 'investigating' | 'waiting' | 'evaluating' | 'acting' | 'verifying' | 'unsuccessful' | 'adaptation' | 'recovery' | 'unavailable';
export type GuardianState = ProjectedState | 'observing' | 'awaitingVerification' | 'frozen' | 'complete';
export type EyeShape = 'oval' | 'arc' | 'scan' | 'dots' | 'droop' | 'spark' | 'bar' | 'fuzz';
export type FragmentMode = 'orbit' | 'shield' | 'tight' | 'scatter';

export interface Pose {
  color: number;
  eye: EyeShape;
  eyeW: number;
  eyeH: number;
  /** -1 drooping, 0 relaxed, +1 perked. */
  ears: number;
  earSpread: number;
  tilt: number;
  bob: number;
  hover: number;
  coreGlow: number;
  fragments: FragmentMode;
  cone: boolean;
  tether: boolean;
  dim: number;
  fuzz: number;
  frost: number;
}

const base: Pose = { color: 0x72dcc4, eye: 'oval', eyeW: 1, eyeH: 1, ears: 0, earSpread: 0, tilt: 0, bob: 1, hover: 0, coreGlow: 0.55, fragments: 'orbit', cone: false, tether: false, dim: 0, fuzz: 0, frost: 0 };
const make = (patch: Partial<Pose>): Pose => ({ ...base, ...patch });

const poses: Record<GuardianState, Pose> = {
  monitoring: make({}),
  observing: make({ color: 0xf1c675, eyeW: 1.1, eyeH: 1.15, ears: 0.7, earSpread: 0.15, coreGlow: 0.7 }),
  investigating: make({ color: 0xf1c675, eye: 'scan', eyeW: 1.25, eyeH: 0.8, ears: 0.35, earSpread: 0.22, tilt: 0.14, cone: true, tether: true, coreGlow: 0.7 }),
  waiting: make({ color: 0x98b6ff, eye: 'dots', eyeW: 1, eyeH: 1, ears: -0.1, earSpread: -0.13, tilt: -0.09, bob: 1.5, coreGlow: 0.45 }),
  evaluating: make({ color: 0xe8bdff, eyeW: 1.05, eyeH: 0.7, ears: 0.15, earSpread: 0.12, tilt: 0.11, coreGlow: 0.65 }),
  acting: make({ color: 0x6ba8ff, eyeW: 0.95, eyeH: 0.7, ears: 0.4, earSpread: 0.33, tilt: 0.2, fragments: 'shield', tether: true, coreGlow: 1 }),
  awaitingVerification: make({ color: 0x6ba8ff, eye: 'scan', eyeW: 1.05, eyeH: 0.8, ears: 0.25, earSpread: 0.2, fragments: 'shield', tether: true, coreGlow: 0.85, bob: 0.6 }),
  verifying: make({ color: 0xaad9ff, eye: 'arc', eyeW: 1.14, eyeH: 0.8, ears: 0.45, earSpread: 0.16, tilt: 0.06, coreGlow: 0.8 }),
  unsuccessful: make({ color: 0xf06a85, eye: 'droop', eyeW: 1.05, eyeH: 0.6, ears: -0.9, earSpread: -0.28, tilt: -0.2, bob: 0.4, hover: -0.25, coreGlow: 0.35, fragments: 'scatter' }),
  adaptation: make({ color: 0xb29af2, eye: 'spark', eyeW: 1.2, eyeH: 1.1, ears: 0.8, earSpread: 0.36, tilt: 0.16, coreGlow: 1, fragments: 'orbit' }),
  recovery: make({ color: 0x87f2b8, eye: 'arc', eyeW: 1.1, eyeH: 1.13, ears: 0.6, earSpread: 0.24, tilt: 0.04, coreGlow: 0.9 }),
  unavailable: make({ color: 0xa7b3c1, eye: 'fuzz', eyeW: 1.1, eyeH: 0.5, ears: -0.6, earSpread: -0.39, tilt: -0.13, dim: 0.5, fuzz: 1, bob: 0.3, coreGlow: 0.2, fragments: 'tight' }),
  frozen: make({ color: 0xcdeaff, eye: 'bar', eyeW: 1.2, eyeH: 0.3, ears: -0.2, bob: 0, frost: 1, dim: 0.15, coreGlow: 0.3, fragments: 'tight' }),
  complete: make({ color: 0x72dcc4, eye: 'arc', eyeW: 1, eyeH: 0.95, ears: 0.2, bob: 0.6, coreGlow: 0.5, fragments: 'tight' }),
};

export const poseFor = (state: GuardianState): Pose => poses[state];

export interface FrameSignals {
  state: ProjectedState;
  /** Type of the relevant recorded event, or 'pending' | 'adaptation' | 'waiting' | 'unavailable' | 'frozen'. */
  cause?: string | undefined;
  frozen?: boolean | undefined;
  complete?: boolean | undefined;
  pendingVerification?: boolean | undefined;
}

export function deriveGuardianState(signals: FrameSignals): GuardianState {
  if (signals.frozen) return 'frozen';
  if (signals.state === 'unavailable' || signals.state === 'waiting') return signals.state;
  if (signals.state === 'monitoring' && signals.complete) return 'complete';
  if (signals.state === 'investigating' && signals.cause === 'evidence') return 'observing';
  if (signals.state === 'verifying' && (signals.pendingVerification || signals.cause === 'pending')) return 'awaitingVerification';
  return signals.state;
}

export const MIN_DWELL: Record<GuardianState, number> = {
  monitoring: 0.4, observing: 1.1, investigating: 1.2, waiting: 0.8, evaluating: 0.9, acting: 1.3, awaitingVerification: 1,
  verifying: 1.4, unsuccessful: 1.8, adaptation: 1.8, recovery: 1.8, unavailable: 1.2, frozen: 0.2, complete: 0.6,
};
export const TRANSITION_SECONDS = 0.42;

export interface Machine { state: GuardianState; from: GuardianState; /** eased 0..1 */ t: number; dwell: number }
export const createMachine = (state: GuardianState = 'monitoring'): Machine => ({ state, from: state, t: 1, dwell: 0 });

const ease = (t: number) => t * t * (3 - 2 * t);
const urgent = new Set<GuardianState>(['frozen', 'unavailable']);

/** Advance the visual-only machine. A change is held until the current state has dwelt long enough, except urgent states. */
export function advance(machine: Machine, desired: GuardianState, dt: number, instant = false): Machine {
  let { state, from, t, dwell } = machine;
  dwell += dt;
  if (desired !== state && (instant || dwell >= MIN_DWELL[state] || urgent.has(desired))) {
    from = instant ? desired : state;
    state = desired;
    t = instant ? 1 : 0;
    dwell = 0;
  }
  t = instant ? 1 : Math.min(1, t + dt / TRANSITION_SECONDS);
  return { state, from, t, dwell };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixColor = (a: number, b: number, t: number) => {
  const r = Math.round(mix((a >> 16) & 255, (b >> 16) & 255, t));
  const g = Math.round(mix((a >> 8) & 255, (b >> 8) & 255, t));
  const bl = Math.round(mix(a & 255, b & 255, t));
  return (r << 16) | (g << 8) | bl;
};

/** Blend two poses. Eye shape swaps at the midpoint while the eye squashes shut, which reads as a morph. */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  if (t >= 1) return b;
  if (t <= 0) return a;
  const squash = Math.abs(1 - 2 * t);
  const eye = t < 0.5 ? a.eye : b.eye;
  return {
    color: mixColor(a.color, b.color, t), eye, eyeW: mix(a.eyeW, b.eyeW, t), eyeH: mix(a.eyeH, b.eyeH, t) * (a.eye === b.eye ? 1 : squash),
    ears: mix(a.ears, b.ears, t), earSpread: mix(a.earSpread, b.earSpread, t), tilt: mix(a.tilt, b.tilt, t), bob: mix(a.bob, b.bob, t),
    hover: mix(a.hover, b.hover, t), coreGlow: mix(a.coreGlow, b.coreGlow, t), fragments: t < 0.5 ? a.fragments : b.fragments,
    cone: t < 0.5 ? a.cone : b.cone, tether: t < 0.5 ? a.tether : b.tether,
    dim: mix(a.dim, b.dim, t), fuzz: mix(a.fuzz, b.fuzz, t), frost: mix(a.frost, b.frost, t),
  };
}

export const currentPose = (machine: Machine): Pose => blendPose(poseFor(machine.from), poseFor(machine.state), ease(machine.t));

export const STATE_LABEL: Record<GuardianState, string> = {
  monitoring: 'Monitoring', observing: 'Observing evidence', investigating: 'Investigating', waiting: 'Waiting for inference',
  evaluating: 'Evaluating', acting: 'Executing action', awaitingVerification: 'Awaiting verification', verifying: 'Effect verified',
  unsuccessful: 'Response unsuccessful', adaptation: 'Adapting', recovery: 'Recovery recorded', unavailable: 'Model unavailable',
  frozen: 'Frozen', complete: 'Run complete',
};
