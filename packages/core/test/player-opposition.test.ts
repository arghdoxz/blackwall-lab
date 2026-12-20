import { describe, expect, it } from 'vitest';
import {
  branchRun, comparable, createPolicyDecider, firstContactOrg, Opposition, replayRecord, resolveOpposition, Run,
  runBaseline, scoreRecord, validateOppositionConfig, type PlayerPlay,
} from '../src';

const targeted = { cardId: 'availability_drop', zoneId: 'zone:operations', targetId: 'msg-hub' };
const zone = { cardId: targeted.cardId, zoneId: targeted.zoneId };
const config = () => resolveOpposition({ scenario: 'first-contact', player: true });
const makeRun = () => new Run({ seed: 42, decider: createPolicyDecider('adaptive'), incidentAt: 0, opposition: config() });
function queue(run: Run, play: PlayerPlay = targeted) {
  const result = run.queuePlayerPlay(run.playerDeck()!.envelope, play);
  expect(result.accepted).toBe(true);
  return result;
}
function controller(seed = 42) {
  const opposition = new Opposition(config(), seed, firstContactOrg(), 40);
  opposition.begin(0);
  return opposition;
}

describe('player opposition', () => {
  it('applies an accepted play at the next tick boundary and rejects the old envelope', async () => {
    const run = makeRun();
    expect(run.queuePlayerPlay(run.playerDeck()!.envelope, targeted)).toEqual({ accepted: false, reason: 'incident_not_started' });
    run.beginIncident();
    const envelope = run.playerDeck()!.envelope;
    queue(run);
    expect(run.tick).toBe(0);
    expect(run.record().playerPlays).toEqual([]);
    const step = await run.step();
    expect(step.newEvents).toContainEqual(expect.objectContaining({ tick: 1, type: 'opposition_play', data: expect.objectContaining({ ...targeted, actorId: 'player' }) }));
    expect(run.record().playerPlays).toEqual([{ ...targeted, tick: 1, outcome: 'played' }]);
    expect(run.playerDeck()!.queued).toEqual([]);
    expect(run.queuePlayerPlay(envelope, targeted)).toEqual({ accepted: false, reason: 'stale_state' });
  });

  it('logs refusals for an unknown card, an ineligible zone and an ineligible target', () => {
    const opposition = controller();
    const logs: unknown[] = [];
    const outcomes = opposition.turn(1, (type, data) => { if (type === 'opposition_refused') logs.push({ type, data }); }, undefined, [
      { ...zone, cardId: 'unknown_card' }, { ...zone, cardId: 'backup_corrupt' }, { ...targeted, targetId: 'backup-01' },
      { ...zone, freeText: 'sentinel' },
    ]);
    expect(outcomes).toEqual(['illegal_play', 'illegal_play', 'bad_target', 'illegal_play']);
    expect(logs).toEqual(outcomes.map((reason) => expect.objectContaining({ type: 'opposition_refused', data: expect.objectContaining({ reason, actorId: 'player' }) })));
    expect(JSON.stringify(logs)).not.toContain('sentinel');
  });

  it('honours the explicit target and consumes both resolution draws', () => {
    const noop = () => {};
    const untargeted = controller();
    const explicit = controller();
    const control = controller();
    untargeted.turn(1, noop, undefined, [zone]);
    const alternate = ['file-svc', 'msg-hub', 'ws-ops-1'].find((id) => id !== untargeted.insts.at(-1)?.targetId)!;
    explicit.turn(1, noop, undefined, [{ ...zone, targetId: alternate }]);
    control.turn(1, noop);
    control.rng.nextU32();
    control.rng.nextU32();
    expect(explicit.insts.at(-1)?.targetId).toBe(alternate);
    expect(explicit.rng.state()).toEqual(untargeted.rng.state());
    expect(explicit.rng.state()).toEqual(control.rng.state());
  });

  it('plays cards outside the standard computer deck with zero budget and leaves the team pool independent', () => {
    const cfg = resolveOpposition({ scenario: 'compound-storm', player: true, withComputer: true });
    const solo = new Opposition(resolveOpposition({ scenario: 'compound-storm' }), 42, firstContactOrg(), 40);
    const mixed = new Opposition(cfg, 42, firstContactOrg(), 40);
    solo.begin(0);
    mixed.begin(0);
    solo.turn(1, () => {});
    expect(mixed.turn(1, () => {}, undefined, [{ cardId: 'backup_corrupt', zoneId: 'zone:systems' }])).toEqual(['played']);
    expect(mixed.summary().actors.find((actor) => actor.id === 'player')).toMatchObject({ budget: 0, spent: 10, plays: 1 });
    expect(mixed.summary().team).toEqual(solo.summary().team);
  });

  it('caps plays at six, refuses active duplicates, and permits different targets and expired instances', async () => {
    const opposition = controller();
    const ignore = () => {};
    expect(opposition.turn(1, ignore, undefined, [targeted, targeted, ...Array(5).fill({ ...targeted, targetId: 'file-svc' })])).toEqual([
      'played', 'player_duplicate_active', 'played', 'player_duplicate_active', 'player_duplicate_active', 'player_duplicate_active', 'player_cap',
    ]);
    expect(opposition.turn(2, ignore, undefined, [targeted])).toEqual(['player_duplicate_active']);
    expect(opposition.turn(7, ignore, undefined, [targeted])).toEqual(['played']);
    const run = makeRun();
    run.beginIncident();
    const envelope = run.playerDeck()!.envelope;
    for (let i = 0; i < 6; i++) queue(run);
    expect(run.queuePlayerPlay(envelope, targeted)).toEqual({ accepted: false, reason: 'queue_full' });
    const [first, second] = run.playerDeck()!.queued;
    expect(run.cancelPlayerPlay(envelope, first!.index)).toEqual({ accepted: true });
    expect(run.cancelPlayerPlay(envelope, first!.index)).toEqual({ accepted: false, reason: 'play_not_found' });
    expect(run.playerDeck()!.queued[0]).toEqual(second);
    queue(run);
    await run.step();
    expect(run.record().playerPlays).toHaveLength(6);
  });

  it('rejects multiple players and mismatched labels and ignores the player budget', () => {
    const cfg = config();
    const player = cfg.actors[0]!;
    expect(() => validateOppositionConfig({ ...cfg, actors: [player, player] })).toThrow();
    expect(() => validateOppositionConfig({ ...cfg, actors: [{ ...player, id: 'other' }] })).toThrow();
    expect(() => validateOppositionConfig({ ...cfg, sandbox: undefined })).toThrow();
    expect(validateOppositionConfig({ ...cfg, actors: [{ ...player, budget: 900 }] }).actors[0]?.budget).toBe(0);
  });

  it('replays every sandbox tick and checks recorded refusal outcomes', async () => {
    const run = makeRun();
    run.beginIncident();
    queue(run, zone);
    queue(run, { ...targeted, targetId: 'backup-01' });
    await run.runToEnd();
    const record = run.record();
    expect(record.playerPlays).toEqual([{ ...zone, tick: 1, targetId: null, outcome: 'played' }, { ...targeted, tick: 1, targetId: 'backup-01', outcome: 'bad_target' }]);
    const replay = await replayRecord(record);
    expect(replay).toMatchObject({ match: true, actualHash: record.finalStateHash });
    expect(replay.run.record().tickHashes).toEqual(record.tickHashes);
    const altered = structuredClone(record);
    altered.playerPlays![1]!.outcome = 'played';
    expect(await replayRecord(altered)).toMatchObject({ match: false, desync: 'player play outcome mismatch at tick 1' });
  });

  it('branches from settled plays through the fork tick with an empty queue', async () => {
    const run = makeRun();
    run.beginIncident();
    queue(run);
    await run.step();
    queue(run, { ...targeted, targetId: 'file-svc' });
    await run.step();
    queue(run, { ...targeted, targetId: 'ws-ops-1' });
    const parent = run.record();
    const fork = await branchRun(parent, 1, createPolicyDecider('adaptive'), { branchId: 1, defenderKind: 'adaptive' });
    expect(fork.prefixHash).toBe(run.hashAt(1));
    expect(fork.run.record().playerPlays).toEqual(parent.playerPlays!.slice(0, 1));
    expect(fork.run.playerDeck()!.queued).toEqual([]);
    queue(fork.run, { ...targeted, targetId: 'ws-ops-1' });
    await fork.run.runToEnd();
    expect(await replayRecord(fork.run.record())).toMatchObject({ match: true });
    expect(run.playerDeck()!.queued).toHaveLength(1);
  });

  it('scores against the submitted trace and excludes sandbox scores from rankings', async () => {
    const run = makeRun();
    run.beginIncident();
    queue(run);
    await run.runToEnd();
    const record = run.record();
    const baseline = await runBaseline(record);
    const without = await runBaseline({ ...record, playerPlays: [] });
    expect(baseline.key).not.toBe(without.key);
    expect(baseline.harm).toBeGreaterThan(without.harm);
    const score = await scoreRecord(record, { baseline });
    expect(score).toMatchObject({ version: 'score/1', sandbox: true });
    expect(comparable(score, score).ok).toBe(false);
  });

  it.each([
    ['none', 28, '107dfca867a2'], ['playbook', 25, 'f2bb96e9d72f'], ['adaptive', 68, '74bdd157e6e8'],
  ] as const)('preserves the seed 42 %s comparison hash', async (kind, completed, hash) => {
    const run = new Run({ seed: 42, incidentAt: 5, decider: createPolicyDecider(kind) });
    await run.runToEnd();
    expect(run.record().metrics.jobs.completed).toBe(completed);
    expect(run.record().finalStateHash.slice(0, 12)).toBe(hash);
    expect(run.record()).not.toHaveProperty('playerPlays');
  });
});
