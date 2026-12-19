import { describe, expect, it } from 'vitest';
import {
  ADAPTIVE_EPSILON, CARDS, CARD_FAMILIES, Engine, OBSERVATION_KEYS, Opposition, Rng, Run, SCENARIO_IDS,
  adaptiveChoose, branchRun, createPolicyDecider, extractTrace, firstContactOrg, generateOrg, parsePlay, replayRecord,
  resolveOpposition, type OpponentObservation, type OppositionConfig, type TracePlay,
} from '../src/index';

const org = firstContactOrg();
const seed = 41;
const incidentAt = 5;

async function play(opposition?: OppositionConfig, defender: 'none' | 'adaptive' = 'none') {
  const run = new Run({ seed, decider: createPolicyDecider(defender), incidentAt, opposition });
  await run.runToEnd();
  return run.record();
}

function traceConfig(cards: string[], ticks = cards.map(() => 1)): OppositionConfig {
  const cfg = resolveOpposition({ scenario: 'adaptive-duel', coordinated: false });
  const actor = cfg.actors[0]!;
  const legal = new Opposition(cfg, seed, org, 40).observationFor(actor.id, 0).legalPlays;
  const zoneId = legal.find((p) => p.cardId === cards[0] && cards.every((id) => legal.some((q) => q.cardId === id && q.zoneId === p.zoneId)))!.zoneId;
  const plays: TracePlay[] = cards.map((cardId, i) => ({ tick: ticks[i]!, cardId, zoneId, actorId: actor.id }));
  return { ...cfg, actors: [{ ...actor, policy: 'fixed-trace' }], trace: { plays } };
}

describe('offline numerical opposition', () => {
  it('keeps the legacy First Contact path when selected without overrides', async () => {
    const legacy = await play();
    const explicit = await play(resolveOpposition({ scenario: 'first-contact' }));
    expect(explicit).toEqual(legacy);
    expect(explicit.config.opposition).toBeUndefined();
  });

  it('completes and replays every scenario and exercises the card registry', async () => {
    expect(new Set(CARDS.map((c) => c.family))).toEqual(new Set(CARD_FAMILIES));
    for (const scenario of SCENARIO_IDS) {
      if (scenario === 'first-contact') continue;
      const record = await play(resolveOpposition({ scenario }));
      const outcome = record.opposition!;
      expect(record).toMatchObject({ status: 'complete', scenarioId: scenario });
      expect(outcome.plays.length).toBeGreaterThan(0);
      expect(outcome.actors.every((a) => a.spent <= a.budget)).toBe(true);
      expect(outcome.plays.every((p) => p.actorId === 'ambient' || p.reward !== null)).toBe(true);
      if (scenario === 'lookalike-day') {
        expect(outcome.harmDealt).toBe(0);
        expect(outcome.plays.some((p) => p.family === 'benign_lookalike')).toBe(true);
      }
      if (scenario === 'compound-storm') {
        expect(outcome.team!.spent).toBeLessThanOrEqual(outcome.team!.budget);
        expect(outcome.team!.spent).toBe(outcome.actors.reduce((total, a) => total + a.spent, 0));
        expect(outcome.plays.filter((p) => p.tick === incidentAt + 1 && p.actorId !== 'ambient')).toHaveLength(3);
      }
      const replay = await replayRecord(structuredClone(record));
      expect(replay.match, scenario).toBe(true);
      expect(replay.run.record().opposition).toEqual(outcome);
    }
  });

  it('ramps cadence and keeps independent actor spending finite', () => {
    const cfg = resolveOpposition({ scenario: 'adaptive-duel', difficulty: 'progressive' });
    const opposition = new Opposition(cfg, seed, org, 85);
    opposition.begin(0);
    const actor = cfg.actors[0]!.id;
    const initialBudget = opposition.observationFor(actor, 1).budgetRemaining;
    expect(initialBudget).toBeLessThan(opposition.observationFor(actor, 80).budgetRemaining);
    for (let tick = 1; tick <= 85; tick++) {
      opposition.turn(tick, () => {});
      opposition.finalize(tick);
    }
    const { plays, actors } = opposition.summary();
    const turns = plays.filter((p) => p.actorId === actor).map((p) => p.tick);
    expect(turns.slice(0, 3)).toEqual([1, 9, 16]);
    expect(actors[0]!.spent).toBeLessThanOrEqual(actors[0]!.budget);
  });

  it('keeps finalized rewards local even when sharing a budget', () => {
    const cfg = resolveOpposition({ scenario: 'compound-storm' });
    const opposition = new Opposition(cfg, seed, org, 40);
    opposition.begin(0);
    for (let tick = 1; tick <= 20; tick++) {
      opposition.turn(tick, () => {});
      opposition.finalize(tick);
    }
    const observation = opposition.observationFor('alpha', 20);
    expect(Object.keys(observation).sort()).toEqual(OBSERVATION_KEYS);
    expect(observation.history.map((h) => h.cardId)).toEqual(['integrity_drain', 'spread']);
    expect(JSON.stringify(observation)).not.toMatch(/bravo|charlie|targetId|Compound incident/);
    const play = observation.legalPlays[0]!;
    expect(parsePlay({ cardId: play.cardId, zoneId: play.zoneId }, observation.legalPlays).ok).toBe(true);
    expect(parsePlay({ cardId: play.cardId, zoneId: play.zoneId, text: 'extra' }, observation.legalPlays).ok).toBe(false);
    expect(parsePlay({ cardId: play.cardId, zoneId: 'unknown' }, observation.legalPlays).ok).toBe(false);
  });

  it('chooses differently when only prior rewards change', () => {
    const zoneId = 'zone:fictional';
    const legalPlays = ['integrity_drain', 'availability_drop'].map((cardId) => ({ cardId, zoneId, cost: 10 }));
    const observation = (rewards: number[]): OpponentObservation => ({
      tick: 12, episodeLength: 40, budgetRemaining: 20, zoneIds: [zoneId], legalPlays,
      history: legalPlays.map((p, i) => ({ ...p, tick: 1, reward: rewards[i]!, neutralized: false })),
    });
    const makeRng = (n: number) => new Rng(n, 'counterfactual');
    const n = Array.from({ length: 32 }, (_, i) => i).find((i) => makeRng(i).int(0, 99) >= ADAPTIVE_EPSILON)!;
    expect(adaptiveChoose(observation([25, -10]), makeRng(n))).toEqual({ cardId: legalPlays[0]!.cardId, zoneId });
    expect(adaptiveChoose(observation([-10, 25]), makeRng(n))).toEqual({ cardId: legalPlays[1]!.cardId, zoneId });
  });

  it('reuses exact actor plays across defenders and branches a generated organization', async () => {
    const scenario = 'adaptive-duel';
    const parent = await play(resolveOpposition({ scenario }));
    const trace = extractTrace(parent);
    const fixed = resolveOpposition({ scenario, trace });
    for (const defender of ['none', 'adaptive'] as const) {
      const record = await play(fixed, defender);
      expect(extractTrace(record)).toEqual(trace);
      expect(record.opposition!.refused).toBe(0);
      const timeline = (r: typeof record) => r.opposition!.plays.map(({ tick, actorId, cardId, zoneId, targetId }) => ({ tick, actorId, cardId, zoneId, targetId }));
      expect(timeline(record)).toEqual(timeline(parent));
    }
    const generated = new Run({
      seed, org: generateOrg({ seed: 13, size: 50, template: 'finance' }), incidentAt, decider: null,
      opposition: resolveOpposition({ scenario, difficulty: 'hard' }),
    });
    await generated.runToEnd();
    const record = generated.record();
    const { run } = await branchRun(record, 12, createPolicyDecider('adaptive'), { branchId: 1, defenderKind: 'adaptive' });
    expect(run.engine.stateHash()).toBe(record.tickHashes![12]);
    await run.runToEnd();
    expect((await replayRecord(run.record())).match).toBe(true);
  });

  it('rejects incompatible trace turns before applying them', () => {
    const duplicate = traceConfig(['sensor_lag', 'integrity_drain']);
    expect(() => new Engine({ seed, opposition: duplicate })).toThrow('duplicate turn');
    const invalid = traceConfig(['integrity_drain']);
    invalid.trace!.plays[0]!.zoneId = 'zone:unknown';
    expect(() => new Engine({ seed, opposition: invalid })).toThrow('illegal card or zone');
    const mistimed = new Engine({ seed, opposition: traceConfig(['integrity_drain']) });
    mistimed.advance();
    expect(() => mistimed.beginIncident()).toThrow('before the first opposition turn');
    expect(mistimed.incidentStartTick).toBeNull();
    const unaffordable = traceConfig(['integrity_drain']);
    unaffordable.actors[0]!.budget = 0;
    expect(() => new Engine({ seed, opposition: unaffordable }).beginIncident()).toThrow('budget exceeded');
  });

  it('delays visible deterioration and omits hidden card and actor data', () => {
    const engine = new Engine({ seed, opposition: traceConfig(['sensor_lag', 'integrity_drain'], [1, 2]) });
    engine.beginIncident();
    for (let i = 0; i < 3; i++) engine.advance();
    const target = engine.oppositionSummary()!.plays.find((p) => p.cardId === 'integrity_drain')!.targetId;
    const inventory = () => engine.projection().inventory.find((a) => a.id === target)!;
    const truth = () => engine.spectatorView().assets.find((a) => a.id === target)!;
    expect(inventory().integrity).toBeGreaterThan(truth().integrity);
    expect(engine.projection().evidence.some((e) => e.assetId === target && e.tick === 3)).toBe(false);
    expect(JSON.stringify(engine.projection())).not.toMatch(/adaptive-duel|duelist|sensor_lag|integrity_drain|opposition/);
    for (let i = 0; i < 3; i++) engine.advance();
    expect(engine.projection().evidence.some((e) => e.assetId === target && e.kind === 'integrity_drop')).toBe(true);
  });

  it.each([['false_recovery', 'passed'], ['control_resist', 'failed']] as const)(
    'records %s verification as %s while later deterioration remains visible',
    (card, expected) => {
      const engine = new Engine({ seed, opposition: traceConfig([card]) });
      engine.beginIncident();
      for (let i = 0; i < 3; i++) engine.advance();
      const targetId = engine.oppositionSummary()!.plays.find((p) => p.cardId === card)!.targetId;
      const envelope = () => ({ runId: engine.runId, tick: engine.tick, revision: engine.revision });
      expect(engine.applyDecision(envelope(), { action: 'inspect', targetId, evidenceIds: [], expectedEffect: 'gather_info', verifyByTick: 4 }, 'manual').accepted).toBe(true);
      const evidence = engine.projection().evidence.findLast((e) => e.kind === 'inspect_report')!;
      expect(engine.applyDecision(envelope(), { action: 'restrict', targetId, evidenceIds: [evidence.id], expectedEffect: 'stop_loss', verifyByTick: 5 }, 'manual').accepted).toBe(true);
      engine.advance();
      engine.advance();
      expect(engine.projection().recentOutcomes.find((o) => o.action === 'restrict')?.result).toBe(expected);
      const counter = () => engine.projection().inventory.find((a) => a.id === targetId)!.integrity;
      const checked = counter();
      for (let i = 0; i < 5; i++) engine.advance();
      expect(counter()).toBeLessThan(checked);
    },
  );
});
