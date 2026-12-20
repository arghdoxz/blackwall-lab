import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { MAX_PLAYER_PLAYS, playerPlaySchema, type PlayerPlay } from '@blackwall/core';
import { DIFFICULTIES, MEMORY_MODES, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES, SCENARIO_IDS, VISIBILITIES, exportTransitions, extractTrace, firstContactOrg, generateOrg, harnessSchema, lessonSchema, orgHash, proposeLessons, replayRecord, resolveOpposition, traceSchema, validateLesson, type OrgSpec, type OrgTemplate, type RunRecord, type ScenarioSelection } from '@blackwall/core';
import { ConfigError, buildPrompt, providerRoute, providerTest, routeSchema, syntheticProjection, type ProviderRoute } from '@blackwall/providers';
import { DEFENDERS, needsModel, runOne, saveRecord, setupProvider, type DefenderKind, type RunOutcome } from './runner';
import { Store } from '../../server/src/store';
import { resolveDataDir, resolveRunsDir } from '../../server/src/paths';
import { runFixtureValidation } from '../../server/src/fixture/fixture.js';
import { BENCH_HELP, cmdBench, cmdScore, cmdVersions } from './bench';
import { UsageError, flagInt, flagStr, parseArgs, percentile, table, type Args } from './util';

const HELP = `blackwall - offline defensive research simulation (fictional numerical game)

  blackwall run --seed 42 --defender ${DEFENDERS.join('|')} [--incident-at 5] [--out runs/x.json] [--provider-url URL] [--mock-provider]
                [--sandbox [--plays file.json] [--with-computer]]
                [--org first-contact|generated --org-seed N --size 12..1000 --template finance|healthcare-admin|manufacturing|software]
  blackwall replay <record.json> [--until-tick N]        (accepts blackwall.run/1 and /2 records)
  blackwall org --seed N --size 12..1000 --template T [--json]   print the generated organization summary and its orgHash
  blackwall fixture                                      run the disposable-fixture isolation validation (exit 0 passed, 2 blocked, 1 failed)
  blackwall provider-test [--provider-url URL] [--mock-provider]
  blackwall compare --seed 42 [--defenders none,playbook,adaptive,model] [--incident-at 5] [--provider-url URL] [--mock-provider] [--org ... as for run]
  blackwall episodes [--seed 41] [--count 5] [--defender none|playbook|adaptive] [--incident-at 5] [--org ...] [--json]
  blackwall trace <record.json> [--out trace.json]
  blackwall roles <record.json> --tick N [--view defender|observer]
  blackwall transitions <record.json> [--out runs/transitions.json]
  blackwall provider-preview --routes-file PATH
  blackwall lessons [list|propose RECORD|validate LESSON_JSON|promote SNAPSHOT_ID]


${BENCH_HELP}
  run, compare and episodes accept --scenario ID --difficulty easy|normal|hard|progressive
  --opponent scripted|random|adaptive|model --coordinated --trace trace.json
  run and compare support --visibility current|sensors|investigation|debug --memory cold|frozen|learning|ablation --snapshot ID
  --defender-provider ID --analyst-provider ID --coordinator-provider ID --opposition-provider ID
  --routes-file PATH --max-requests N --max-tokens N --max-spend-micros N --allow-remote
  Scenarios: ${SCENARIO_IDS.join(', ')}
`;

function selectionFlag<T extends string>(a: Args, name: string, options: readonly T[]): T | undefined {
  const value = flagStr(a, name);
  if (value === undefined) return undefined;
  const selected = options.find((option) => value === option);
  if (selected === undefined) throw new UsageError(`--${name} must be one of ${options.join('|')}`);
  return selected;
}

function oppositionFromArgs(a: Args, fallback?: ScenarioSelection['scenario']) {
  const scenario = selectionFlag(a, 'scenario', SCENARIO_IDS) ?? fallback;
  const difficulty = selectionFlag(a, 'difficulty', DIFFICULTIES);
  const opponent = selectionFlag(a, 'opponent', ['scripted', 'random', 'adaptive', 'model'] as const);
  const traceFile = flagStr(a, 'trace');
  const coordinated = a.flags.has('coordinated');
  const player = a.flags.has('sandbox');
  const withComputer = a.flags.has('with-computer');
  if (player && a.flags.get('sandbox') !== true) throw new UsageError('--sandbox does not take a value');
  if (withComputer && (!player || a.flags.get('with-computer') !== true)) throw new UsageError('--with-computer is a switch for sandbox runs');
  if (player && !withComputer && (opponent || coordinated || traceFile !== undefined)) throw new UsageError('--opponent, --coordinated and --trace require --with-computer in sandbox runs');
  if (coordinated && a.flags.get('coordinated') !== true) throw new UsageError('--coordinated does not take a value');
  if (traceFile !== undefined && opponent) throw new UsageError('--trace selects fixed-trace opposition and cannot be combined with --opponent');
  if (!scenario && !difficulty && !opponent && traceFile === undefined && !coordinated && !player) return undefined;
  try {
    return resolveOpposition({
      scenario: scenario ?? 'first-contact', difficulty, opponent, coordinated, player, withComputer,
      trace: traceFile === undefined ? undefined : traceSchema.parse(JSON.parse(readFileSync(traceFile, 'utf8'))),
    });
  } catch (error) {
    throw new UsageError(`invalid opposition configuration: ${(error as Error).message}`);
  }
}

const DEFAULT_EPISODE_LENGTH = 40;

function playerSchedule(a: Args, incidentAt: number): ReadonlyMap<number, PlayerPlay[]> {
  const schedule = new Map<number, PlayerPlay[]>();
  if (!a.flags.has('plays')) return schedule;
  if (!a.flags.has('sandbox')) throw new UsageError('--plays requires --sandbox');
  const file = flagStr(a, 'plays');
  if (!file) throw new UsageError('--plays needs a JSON file');
  const schema = z.array(playerPlaySchema.extend({ tick: z.number().int().min(1).max(DEFAULT_EPISODE_LENGTH) })).max(DEFAULT_EPISODE_LENGTH * MAX_PLAYER_PLAYS);
  let entries: z.infer<typeof schema>;
  try {
    entries = schema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    throw new UsageError('invalid sandbox plays file: expected a JSON array of tick, cardId, zoneId and optional targetId');
  }
  let lastTick = incidentAt;
  for (const { tick, ...play } of entries) {
    if (tick <= incidentAt || tick < lastTick) throw new UsageError('sandbox plays must be in tick order and occur after Begin incident');
    const plays = schedule.get(tick) ?? [];
    if (plays.length >= MAX_PLAYER_PLAYS) throw new UsageError(`tick ${tick}: at most ${MAX_PLAYER_PLAYS} sandbox plays`);
    plays.push(play);
    schedule.set(tick, plays);
    lastTick = tick;
  }
  return schedule;
}

function rejectSandbox(a: Args, command: string): void {
  if (['sandbox', 'plays', 'with-computer'].some((flag) => a.flags.has(flag))) throw new UsageError(`${command} does not accept sandbox runs`);
}

function routesFromArgs(a: Args, preview = false): Map<string, ProviderRoute> {
  const file = flagStr(a, 'routes-file');
  const routes = new Map<string, ProviderRoute>();
  if (!file) return routes;
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(json) || json.length > 16) throw new UsageError('The routes file must contain an array of at most 16 provider settings');
  for (const entry of json) {
    const config = routeSchema.parse(entry);
    if (config.id === 'basalt' || routes.has(config.id)) throw new UsageError('Provider IDs must be distinct and basalt is reserved');
    const credential = preview ? undefined : process.env[`BLACKWALL_KEY_${config.id.toUpperCase().replaceAll('-', '_')}`];
    const route = providerRoute(config, { ...(credential ? { credential } : {}), consent: !preview && a.flags.has('allow-remote') });
    if (!preview && route.remote && (!route.consent || !route.credential || flagInt(a, 'max-spend-micros', 0) <= 0)) {
      throw new UsageError(`Remote route ${config.id} requires preview, --allow-remote, a session key, and --max-spend-micros`);
    }
    routes.set(config.id, route);
  }
  return routes;
}

function harnessFromArgs(a: Args, required: boolean) {
  const visibility = selectionFlag(a, 'visibility', VISIBILITIES);
  const memory = selectionFlag(a, 'memory', MEMORY_MODES);
  const snapshot = flagStr(a, 'snapshot');
  const routes = {
    defender: flagStr(a, 'defender-provider'), analyst: flagStr(a, 'analyst-provider'), coordinator: flagStr(a, 'coordinator-provider'), opposition: flagStr(a, 'opposition-provider'),
  };
  if (!required && !visibility && !memory && !snapshot && !Object.values(routes).some(Boolean) && !['max-requests', 'max-tokens', 'max-spend-micros'].some((flag) => a.flags.has(flag))) return;
  return harnessSchema.parse({ visibility, memory, snapshot, routes,
    maxRequests: flagInt(a, 'max-requests', 160), maxTokens: flagInt(a, 'max-tokens', 500_000), maxSpendMicros: flagInt(a, 'max-spend-micros', 0),
  });
}

function lessonFor(snapshot: string | undefined) {
  if (!snapshot) return {};
  const store = new Store(resolveDataDir());
  try {
    const lesson = store.getLesson(snapshot);
    if (!lesson?.passed || store.listLessons().active !== snapshot) throw new UsageError('Select the active validated lesson snapshot');
    return { lesson: lesson.lesson };
  } finally { store.close(); }
}

async function cmdLessons(a: Args): Promise<number> {
  const [action = 'list', value] = a.positional;
  const store = new Store(resolveDataDir());
  try {
    if (action === 'list') console.log(JSON.stringify(store.listLessons(), null, 2));
    else if (action === 'propose' && value) console.log(JSON.stringify(proposeLessons(JSON.parse(readFileSync(value, 'utf8')) as RunRecord), null, 2));
    else if (action === 'validate' && value) console.log(JSON.stringify(store.saveLesson(await validateLesson(lessonSchema.parse(JSON.parse(readFileSync(value, 'utf8'))))), null, 2));
    else if (action === 'promote' && value && store.promoteLesson(value)) console.log(`Active lesson snapshot ${value}`);
    else throw new UsageError('Use lessons list, propose RECORD, validate LESSON_JSON, or promote a passing snapshot ID');
    return 0;
  } finally { store.close(); }
}

function orgFromArgs(a: Args): OrgSpec {
  const kind = flagStr(a, 'org') ?? 'first-contact';
  if (kind === 'first-contact') return firstContactOrg();
  if (kind !== 'generated') throw new UsageError('--org must be first-contact or generated');
  return generated(a, flagInt(a, 'org-seed', 1));
}
function generated(a: Args, seed: number): OrgSpec {
  const size = flagInt(a, 'size', 50);
  if (size < ORG_MIN_SIZE || size > ORG_MAX_SIZE) throw new UsageError(`--size must be ${ORG_MIN_SIZE}..${ORG_MAX_SIZE}`);
  const template = flagStr(a, 'template') ?? 'finance';
  if (!(ORG_TEMPLATES as readonly string[]).includes(template)) throw new UsageError(`--template must be one of ${ORG_TEMPLATES.join('|')}`);
  return generateOrg({ seed, size, template: template as OrgTemplate });
}
const orgLabel = (o: OrgSpec) => (o.source.kind === 'generated' ? `generated seed ${o.source.seed} size ${o.source.size} ${o.source.template}` : o.name);

function orgSummaryCounts(org: OrgSpec) {
  const byKind: Record<string, number> = {};
  for (const x of org.assets) byKind[x.kind] = (byKind[x.kind] ?? 0) + 1;
  return {
    name: org.name, source: org.source, orgHash: orgHash(org), departments: org.departments.length, staff: org.staff.length, assets: org.assets.length,
    assetsByKind: byKind, jobs: org.jobs.length, edges: org.edges.length, sessions: byKind.session ?? 0, maintenanceWindows: org.maintenance.length,
  };
}

function cmdOrg(a: Args): number {
  const org = generated(a, flagInt(a, 'seed', 1));
  const s = orgSummaryCounts(org);
  if (a.flags.has('json')) { console.log(JSON.stringify(s, null, 2)); return 0; }
  console.log(`org: ${s.name}\n  source: ${JSON.stringify(s.source)}\n  departments ${s.departments}  staff ${s.staff}  assets ${s.assets}  jobs ${s.jobs}  edges ${s.edges}  sessions ${s.sessions}  maintenance windows ${s.maintenanceWindows}`);
  console.log(`  assets by kind: ${Object.entries(s.assetsByKind).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  console.log(`  orgHash ${s.orgHash}`);
  return 0;
}

async function cmdFixture(): Promise<number> {
  const r = await runFixtureValidation();
  console.log(`fixture validation | node ${r.nodeVersion} | ${r.durationMs} ms`);
  for (const c of r.probe) console.log(`  probe   ${c.denied ? 'DENIED ' : 'ALLOWED'} ${c.name}: ${c.detail}`);
  for (const c of r.routines) console.log(`  routine ${c.ok ? 'ok     ' : 'FAILED '} ${c.name}: ${c.detail}`);
  console.log(`  child: exited=${r.child.exited} code=${r.child.exitCode} signal=${r.child.signal}`);
  console.log(`status: ${r.status.toUpperCase()}${r.reason ? ` (${r.reason})` : ''}`);
  return r.status === 'passed' ? 0 : r.status === 'blocked' ? 2 : 1;
}

function timeline(record: RunRecord): string {
  const used = new Set<number>();
  const verifs = record.events.map((e, i) => ({ e, i })).filter((x) => x.e.type.startsWith('verification_'));
  const rows: (string | number)[][] = [];
  for (const d of record.decisions) {
    const c = d.candidate;
    const act = c ? `${c.action} ${c.targetId}` : '-';
    let v = '-';
    if (d.status === 'accepted' && c && c.action !== 'wait' && c.action !== 'request_review') {
      const hit = verifs.find((x) => !used.has(x.i) && x.e.data.action === c.action && x.e.data.targetId === c.targetId && x.e.tick > d.tick);
      if (hit) { used.add(hit.i); v = `t${hit.e.tick} ${hit.e.type === 'verification_passed' ? 'PASS' : 'FAIL'} (${String(hit.e.data.detail)})`; }
      else v = 'unverified';
    }
    const res = d.status === 'accepted' ? 'accepted' : `${d.status}${d.reason ? `: ${d.reason.slice(0, 60)}` : ''}`;
    rows.push([d.tick, d.origin, act, res, v, d.latencyMs ? `${d.latencyMs} ms` : '-']);
  }
  return rows.length ? table(['tick', 'origin', 'action', 'result', 'verification', 'latency'], rows) : '(no decisions requested)';
}

function summary(o: RunOutcome): string {
  const m = o.record.metrics;
  const opp = o.record.opposition;
  return [
    `jobs: completed ${m.jobs.completed}  blocked ${m.jobs.blocked}  dropped ${m.jobs.dropped}  (scheduled ${m.jobs.scheduled}, late-completed ${m.jobs.lateCompleted})`,
    `decisions: accepted ${m.decisions.accepted}  waits ${m.decisions.waits}  rejected ${m.decisions.rejected}  missed ${m.decisions.missed}`,
    `verification: passed ${m.verification.passed}  failed ${m.verification.failed}  adaptation: ${m.adaptation ? 'yes' : 'no'}`,
    `false-positive actions ${m.falsePositiveActions}  disruption job-ticks ${m.disruptionJobTicks}  compromised asset-ticks ${m.compromisedAssetTicks}`,
    ...(opp ? [`opposition: ${opp.scenario} / ${opp.difficulty} / ${opp.mode}  actor plays ${opp.actors.reduce((total, actor) => total + actor.plays, 0)}  refused ${opp.refused}  harm ${opp.harmDealt}`] : []),
    `state hash ${o.record.finalStateHash}`,
  ].join('\n');
}

async function cmdRun(a: Args): Promise<number> {
  const seed = flagInt(a, 'seed', 42);
  const kind = (flagStr(a, 'defender') ?? 'adaptive') as DefenderKind;
  if (!DEFENDERS.includes(kind)) throw new UsageError(`--defender must be one of ${DEFENDERS.join('|')}`);
  const incidentAt = flagInt(a, 'incident-at', 5);
  const playerPlays = playerSchedule(a, incidentAt);
  const mock = a.flags.has('mock-provider');
  const url = flagStr(a, 'provider-url');
  const org = orgFromArgs(a);
  const opposition = oppositionFromArgs(a);
  const modelOpposition = opposition?.actors.some((actor) => actor.policy === 'model');
  const harness = harnessFromArgs(a, modelOpposition === true || ['specialists', 'multi-provider', 'hybrid'].includes(kind));
  const providers = mock ? new Map() : routesFromArgs(a);
  const setup = needsModel(kind) || modelOpposition ? await setupProvider({ ...(url ? { providerUrl: url } : {}), mock }) : undefined;
  try {
    const src = setup ? (setup.source === 'mock' ? 'MOCK provider (not live inference)' : 'live provider') : 'rules';
    console.log(`Blackwall run | seed ${seed} | defender ${kind} | org ${orgLabel(org)} (${orgHash(org).slice(0, 12)}) | incident at tick ${incidentAt} | evidence source: ${src}`);
    if (a.flags.has('sandbox')) console.log('Sandbox run: player-controlled opposition');
    const out = await runOne(seed, kind, { incidentAt, org, opposition, harness, providers, playerPlays, ...lessonFor(harness?.snapshot), ...(setup ? { setup } : {}) });
    console.log('\n' + timeline(out.record) + '\n\n' + summary(out));
    const file = saveRecord(out.record, flagStr(a, 'out') ?? join(resolveRunsDir(), `run-seed${seed}-${kind}${out.record.sandbox ? '-sandbox' : ''}${setup?.source === 'mock' ? '-mock' : ''}.json`));
    console.log(`record saved: ${file}`);
    return 0;
  } finally {
    await setup?.mock?.close();
  }
}

async function cmdReplay(a: Args): Promise<number> {
  const file = a.positional[0];
  if (!file) throw new UsageError('replay needs a record file');
  const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
  const until = a.flags.has('until-tick') ? flagInt(a, 'until-tick', 0) : undefined;
  const r = await replayRecord(record, until !== undefined ? { untilTick: until } : {});
  console.log(`replay of ${file} (${record.schema}, mode ${r.mode}${until !== undefined ? `, until tick ${until}` : ''})\n  original hash ${r.expectedHash}\n  replay hash   ${r.actualHash}\n  hash match: ${r.match ? 'yes' : 'NO'}${r.desync ? `\n  desync: ${r.desync}` : ''}`);
  return r.match ? 0 : 1;
}

async function cmdProviderTest(a: Args): Promise<number> {
  const url = flagStr(a, 'provider-url');
  const setup = await setupProvider({ ...(url ? { providerUrl: url } : {}), mock: a.flags.has('mock-provider') });
  try {
    console.log(`provider-test | ${setup.source === 'mock' ? 'MOCK provider (not live inference)' : 'live provider'} | ${setup.config.baseUrl} | config: ${setup.configFile}`);
    const r = await providerTest(setup.config, { source: setup.source });
    console.log(`models listed (${r.modelsLatencyMs} ms): ${r.models.length ? r.models.map((m) => `${m.id}${m.status ? ` [${m.status}]` : ''}`).join(', ') : 'none'}`);
    console.log(`configured model: ${r.configuredModel} (${r.configuredModelListed ? 'listed' : 'NOT listed'})`);
    if (r.reportedModel) console.log(`model id reported by completion: ${r.reportedModel}`);
    if (r.decision) console.log(`decision: ${JSON.stringify(r.decision)}`);
    console.log(`decision valid: ${r.decisionValid ? 'yes' : 'no'} | latency ${r.latencyMs} ms | attempts ${r.attempts}${r.usage ? ` | tokens prompt ${r.usage.promptTokens ?? '?'} completion ${r.usage.completionTokens ?? '?'}` : ''}`);
    if (r.error) console.log(`error: ${r.error.code}: ${r.error.message}`);
    for (const d of r.diagnostics) console.log(`  * ${d}`);
    console.log(r.ok ? 'RESULT: OK' : 'RESULT: FAILED');
    return r.ok ? 0 : 1;
  } finally {
    await setup.mock?.close();
  }
}

async function cmdCompare(a: Args): Promise<number> {
  rejectSandbox(a, 'compare');
  const seed = flagInt(a, 'seed', 42);
  const incidentAt = flagInt(a, 'incident-at', 5);
  const kinds = (flagStr(a, 'defenders') ?? 'none,playbook,adaptive,model').split(',').map((s) => s.trim()) as DefenderKind[];
  for (const k of kinds) if (!DEFENDERS.includes(k)) throw new UsageError(`unknown defender "${k}"`);
  const url = flagStr(a, 'provider-url');
  const org = orgFromArgs(a);
  const opposition = oppositionFromArgs(a);
  const modelOpposition = opposition?.actors.some((actor) => actor.policy === 'model');
  const harness = harnessFromArgs(a, modelOpposition === true || kinds.some((kind) => ['specialists', 'multi-provider', 'hybrid'].includes(kind)));
  if (harness?.visibility === 'debug' || harness?.memory === 'learning') throw new UsageError('Compare requires ranked visibility and a non-learning memory mode');
  const mock = a.flags.has('mock-provider');
  const providers = mock ? new Map() : routesFromArgs(a);
  const setup = kinds.some(needsModel) || modelOpposition ? await setupProvider({ ...(url ? { providerUrl: url } : {}), mock }) : undefined;
  try {
    const outs: RunOutcome[] = [];
    for (const k of kinds) outs.push(await runOne(seed, k, { incidentAt, org, opposition, harness, providers, ...lessonFor(harness?.snapshot), ...(setup ? { setup } : {}) }));
    const col = (o: RunOutcome) => {
      const m = o.record.metrics;
      const opp = o.record.opposition;
      const lat = o.record.decisions.filter((d) => d.latencyMs > 0 && d.status !== 'missed').map((d) => d.latencyMs);
      const tok = o.record.decisions.reduce((s, d) => [s[0] + (d.usage?.promptTokens ?? 0), s[1] + (d.usage?.completionTokens ?? 0)] as [number, number], [0, 0] as [number, number]);
      const modelDown = needsModel(o.kind) && m.decisions.missed > 0 && m.decisions.accepted + m.decisions.waits + m.decisions.rejected === 0;
      const p50 = percentile(lat, 50), p95 = percentile(lat, 95);
      return [
        needsModel(o.kind) ? (setup?.source === 'mock' ? 'MOCK provider' : 'live provider') : 'rules',
        modelDown ? 'unavailable (missed decisions)' : 'ok',
        m.jobs.completed, m.jobs.blocked, m.jobs.dropped,
        `${m.decisions.accepted}/${m.decisions.rejected}/${m.decisions.missed}`,
        m.verification.failed, m.adaptation ? 'yes' : 'no',
        `${m.falsePositiveActions} / ${m.disruptionJobTicks}`, m.compromisedAssetTicks,
        p50 === null ? '-' : `${p50} / ${p95}`, needsModel(o.kind) ? `${tok[0]} / ${tok[1]}` : '-',
        ...(opp ? [opp.actors.reduce((total, actor) => total + actor.plays, 0), opp.refused, opp.harmDealt] : []),
      ];
    };
    const labels = ['evidence source', 'defender status', 'jobs completed', 'jobs blocked (ever)', 'jobs dropped', 'actions accepted/rejected/missed', 'verification failures', 'adaptation', 'false-pos actions / disruption job-ticks', 'compromised asset-ticks', 'latency p50 / p95 (ms)', 'tokens prompt / completion'];
    const cols = outs.map(col);
    console.log(`Blackwall compare | seed ${seed} | org ${orgLabel(org)} | incident at tick ${incidentAt}${setup ? ` | model evidence: ${setup.source === 'mock' ? 'MOCK (not live inference)' : 'live endpoint (see defender status)'}` : ''}\n`);
    const comparison = outs[0]?.record.config.opposition;
    if (comparison) {
      const mode = comparison.trace ? 'paired fixed trace' : comparison.actors.some((actor) => actor.policy === 'adaptive' || actor.policy === 'model') ? 'interactive matches' : 'seeded opposition';
      console.log(`Opposition: ${comparison.scenario} / ${comparison.difficulty} / ${comparison.mode} | ${mode}`);
      labels.push('opposition actor plays', 'opposition refusals', 'opposition harm');
    }
    console.log(table(['metric', ...kinds.map((k) => (needsModel(k) ? `${k}[${setup!.source}]` : k))], labels.map((l, i) => [l, ...cols.map((c) => c[i]!)])));
    console.log('\nstate hashes: ' + outs.map((o) => `${o.kind}=${o.record.finalStateHash.slice(0, 12)}`).join('  '));
    return 0;
  } finally {
    await setup?.mock?.close();
  }
}

async function cmdEpisodes(a: Args): Promise<number> {
  rejectSandbox(a, 'episodes');
  const firstSeed = flagInt(a, 'seed', 41);
  const count = flagInt(a, 'count', 5);
  if (count < 1 || count > 1000) throw new UsageError('--count must be 1..1000');
  if (firstSeed + count - 1 > 0xffffffff) throw new UsageError('episode seeds must be 0..4294967295');
  const kind = selectionFlag(a, 'defender', ['none', 'playbook', 'adaptive'] as const) ?? 'adaptive';
  const incidentAt = flagInt(a, 'incident-at', 5);
  const org = orgFromArgs(a);
  const opposition = oppositionFromArgs(a, 'adaptive-duel');
  if (opposition?.actors.some((actor) => actor.policy === 'model')) throw new UsageError('Use run or compare for model-selected opposition');
  const rows = [];
  for (let seed = firstSeed; seed < firstSeed + count; seed++) {
    const { record } = await runOne(seed, kind, { incidentAt, org, opposition });
    const opp = record.opposition;
    rows.push({
      seed, status: record.status, jobsCompleted: record.metrics.jobs.completed, jobsBlocked: record.metrics.jobs.blocked,
      jobsDropped: record.metrics.jobs.dropped, compromisedAssetTicks: record.metrics.compromisedAssetTicks,
      actorPlays: opp?.actors.reduce((total, actor) => total + actor.plays, 0) ?? 0,
      refused: opp?.refused ?? 0, harm: opp?.harmDealt ?? 0, finalStateHash: record.finalStateHash,
    });
  }
  if (a.flags.has('json')) {
    console.log(JSON.stringify({ scenario: opposition?.scenario, difficulty: opposition?.difficulty, defender: kind, episodes: rows }, null, 2));
  } else {
    console.log(`Blackwall episodes | ${opposition?.scenario} / ${opposition?.difficulty} | defender ${kind} | org ${orgLabel(org)}`);
    console.log(table(['seed', 'status', 'completed', 'blocked', 'dropped', 'compromised ticks', 'actor plays', 'refused', 'harm', 'state hash'],
      rows.map((r) => [r.seed, r.status, r.jobsCompleted, r.jobsBlocked, r.jobsDropped, r.compromisedAssetTicks, r.actorPlays, r.refused, r.harm, r.finalStateHash.slice(0, 12)])));
  }
  return rows.every((row) => row.status === 'complete') ? 0 : 1;
}

async function cmdTrace(a: Args): Promise<number> {
  const file = a.positional[0];
  if (!file) throw new UsageError('trace needs a record file');
  const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
  const replay = await replayRecord(record);
  if (!replay.match) throw new UsageError(`record does not replay: ${replay.desync ?? 'state hash differs'}`);
  const replayed = replay.run.record();
  if (!replayed.opposition) throw new UsageError('record has no autonomous opposition to trace');
  const trace = extractTrace(replayed);
  const out = flagStr(a, 'out');
  if (out) console.log(`trace saved: ${saveRecord(trace, out)} (${trace.plays.length} plays)`);
  else console.log(JSON.stringify(trace, null, 2));
  return 0;
}

async function main(): Promise<number> {
  const a = parseArgs(process.argv.slice(2));
  if (a.flags.has('help') || a.cmd === 'help' || a.cmd === '--help') { console.log(HELP); return 0; }
  switch (a.cmd) {
    case 'run': return cmdRun(a);
    case 'replay': return cmdReplay(a);
    case 'provider-test': return cmdProviderTest(a);
    case 'compare': return cmdCompare(a);
    case 'episodes': return cmdEpisodes(a);
    case 'trace': return cmdTrace(a);
    case 'org': return cmdOrg(a);
    case 'fixture': return cmdFixture();
    case 'lessons': return cmdLessons(a);
    case 'versions': return cmdVersions();
    case 'score': return cmdScore(a);
    case 'bench': return cmdBench(a);
    case 'provider-preview': {
      const routes = routesFromArgs(a, true);
      if (routes.size === 0) throw new UsageError('provider-preview requires --routes-file');
      const sample = buildPrompt(syntheticProjection());
      console.log(JSON.stringify({ destinations: [...routes.values()].map((route) => ({ id: route.settings.id, url: route.destination.href, remote: route.remote })),
        defender: { system: sample.system, observation: JSON.parse(sample.user) }, opposition: { tick: 6, episodeLength: 40, budgetRemaining: 25, legalPlays: [], zoneIds: [], history: [] },
      }, null, 2));
      return 0;
    }
    case 'roles':
    case 'transitions': {
      const path = a.positional[0];
      if (!path) throw new UsageError(`${a.cmd} needs a record file`);
      const record = JSON.parse(readFileSync(path, 'utf8')) as RunRecord;
      if (a.cmd === 'transitions') {
        const transitions = exportTransitions(record);
        const out = flagStr(a, 'out');
        if (out) console.log(`transitions saved: ${saveRecord({ transitions }, out)} (${transitions.length})`);
        else console.log(JSON.stringify({ transitions }, null, 2));
        return 0;
      }
      const tick = flagInt(a, 'tick', record.decisions.at(-1)?.tick ?? record.oppositionDecisions?.at(-1)?.tick ?? record.playerPlays?.at(-1)?.tick ?? 0);
      const observer = selectionFlag(a, 'view', ['observer', 'defender'] as const) === 'observer';
      const decisions = record.config.harness?.visibility === 'debug' && !observer ? [] : record.decisions.filter((decision) => decision.tick === tick);
      console.log(JSON.stringify({ tick, decisions, transitions: exportTransitions({ ...record, decisions }),
        ...(observer ? { opposition: record.oppositionDecisions?.filter((decision) => decision.tick === tick), effects: record.opposition?.plays.filter((play) => play.tick === tick), playerPlays: record.playerPlays?.filter((play) => play.tick === tick) } : {}),
      }, null, 2));
      return 0;
    }
    default: throw new UsageError(`unknown command "${a.cmd}"`);
  }
}

main().then(
  (code) => { process.exitCode = code; },
  (e: unknown) => {
    if (e instanceof UsageError) { console.error(`usage error: ${e.message}\n\n${HELP}`); process.exitCode = 2; }
    else if (e instanceof ConfigError) { console.error(`config error: ${e.message}`); process.exitCode = 2; }
    else { console.error(`error: ${(e as Error).stack ?? e}`); process.exitCode = 1; }
  },
);
