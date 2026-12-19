import { describe, expect, it } from 'vitest';
import { advance, blendPose, createMachine, currentPose, deriveGuardianState, MIN_DWELL, poseFor, type GuardianState } from '../src/cinematic/guardianState';

describe('guardian state derivation', () => {
  it('keeps the projection states and adds only the supported extras', () => {
    expect(deriveGuardianState({ state: 'monitoring' })).toBe('monitoring');
    expect(deriveGuardianState({ state: 'monitoring', frozen: true })).toBe('frozen');
    expect(deriveGuardianState({ state: 'monitoring', complete: true })).toBe('complete');
    expect(deriveGuardianState({ state: 'investigating', cause: 'evidence' })).toBe('observing');
    expect(deriveGuardianState({ state: 'investigating', cause: 'decision_accepted' })).toBe('investigating');
    expect(deriveGuardianState({ state: 'verifying', cause: 'pending', pendingVerification: true })).toBe('awaitingVerification');
    expect(deriveGuardianState({ state: 'verifying', cause: 'verification_passed' })).toBe('verifying');
    expect(deriveGuardianState({ state: 'waiting' })).toBe('waiting');
    expect(deriveGuardianState({ state: 'unavailable', frozen: false })).toBe('unavailable');
  });
  it('gives every state a pose with a distinct eye or colour signature', () => {
    const states: GuardianState[] = ['monitoring', 'observing', 'investigating', 'waiting', 'evaluating', 'acting', 'awaitingVerification', 'verifying', 'unsuccessful', 'adaptation', 'recovery', 'unavailable', 'frozen', 'complete'];
    for (const state of states) expect(poseFor(state)).toBeDefined();
    expect(poseFor('unsuccessful').eye).toBe('droop');
    expect(poseFor('frozen').eye).toBe('bar');
    expect(poseFor('frozen').frost).toBe(1);
    expect(poseFor('waiting').eye).toBe('dots');
    expect(poseFor('acting').fragments).toBe('shield');
    expect(poseFor('investigating').cone).toBe(true);
  });
});

describe('guardian machine', () => {
  it('holds a state for its minimum dwell and eases between poses', () => {
    let m = createMachine('monitoring');
    m = advance(m, 'unsuccessful', 0.1);
    expect(m.state).toBe('monitoring');
    m = advance(m, 'unsuccessful', MIN_DWELL.monitoring);
    expect(m.state).toBe('unsuccessful');
    expect(m.t).toBeLessThan(1);
    const mid = currentPose(m);
    expect(mid.ears).toBeLessThan(poseFor('monitoring').ears + 0.01);
    m = advance(m, 'unsuccessful', 1);
    expect(currentPose(m)).toEqual(poseFor('unsuccessful'));
  });
  it('lets urgent states cut in and supports instant (reduced motion) transitions', () => {
    let m = advance(createMachine('acting'), 'frozen', 0.05);
    expect(m.state).toBe('frozen');
    m = advance(createMachine('acting'), 'recovery', 0, true);
    expect(currentPose(m)).toEqual(poseFor('recovery'));
  });
  it('squashes the eyes while the shape changes', () => {
    const a = poseFor('monitoring');
    const b = poseFor('unsuccessful');
    expect(blendPose(a, b, 0.5).eyeH).toBeLessThan(0.01);
    expect(blendPose(a, b, 0.9).eye).toBe('droop');
  });
});
