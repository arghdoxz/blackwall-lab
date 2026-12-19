import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayRecord, type RunRecord } from '@blackwall/core';
import { ConfigError, providerTest } from '@blackwall/providers';
import { DEFENDERS, runOne, saveRecord, setupProvider, type DefenderKind, type RunOutcome } from './runner';
import { UsageError, flagInt, flagStr, parseArgs, percentile, table, type Args } from './util';

const HELP = `blackwall - offline defensive research simulation (fictional numerical game)

  blackwall run --seed 42 --defender none|playbook|adaptive|model [--incident-at 5] [--out runs/x.json] [--provider-url URL] [--mock-provider]
  blackwall replay <record.json>
  blackwall provider-test [--provider-url URL] [--mock-provider]
  blackwall compare --seed 42 [--defenders none,playbook,adaptive,model] [--incident-at 5] [--provider-url URL] [--mock-provider]
`;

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
  return [
    `jobs: completed ${m.jobs.completed}  blocked ${m.jobs.blocked}  dropped ${m.jobs.dropped}  (scheduled ${m.jobs.scheduled}, late-completed ${m.jobs.lateCompleted})`,
    `decisions: accepted ${m.decisions.accepted}  waits ${m.decisions.waits}  rejected ${m.decisions.rejected}  missed ${m.decisions.missed}`,
    `verification: passed ${m.verification.passed}  failed ${m.verification.failed}  adaptation: ${m.adaptation ? 'yes' : 'no'}`,
    `false-positive actions ${m.falsePositiveActions}  disruption job-ticks ${m.disruptionJobTicks}  compromised asset-ticks ${m.compromisedAssetTicks}`,
    `state hash ${o.record.finalStateHash}`,
  ].join('\n');
}

async function cmdRun(a: Args): Promise<number> {
  const seed = flagInt(a, 'seed', 42);
  const kind = (flagStr(a, 'defender') ?? 'adaptive') as DefenderKind;
  if (!DEFENDERS.includes(kind)) throw new UsageError(`--defender must be one of ${DEFENDERS.join('|')}`);
  const incidentAt = flagInt(a, 'incident-at', 5);
  const mock = a.flags.has('mock-provider');
  const url = flagStr(a, 'provider-url');
  const setup = kind === 'model' ? await setupProvider({ ...(url ? { providerUrl: url } : {}), mock }) : undefined;
  try {
    const src = kind === 'model' ? (setup!.source === 'mock' ? 'MOCK provider (not live inference)' : `live provider ${setup!.config.baseUrl}`) : 'rules';
    console.log(`Blackwall run | seed ${seed} | defender ${kind} | incident at tick ${incidentAt} | evidence source: ${src}`);
    const out = await runOne(seed, kind, { incidentAt, ...(setup ? { setup } : {}) });
    console.log('\n' + timeline(out.record) + '\n\n' + summary(out));
    const file = saveRecord(out.record, flagStr(a, 'out') ?? join('runs', `run-seed${seed}-${kind}${setup?.source === 'mock' ? '-mock' : ''}.json`));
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
  const r = await replayRecord(record);
  console.log(`replay of ${file}\n  original hash ${r.expectedHash}\n  replay hash   ${r.actualHash}\n  hash match: ${r.match ? 'yes' : 'NO'}${r.desync ? `\n  desync: ${r.desync}` : ''}`);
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
  const seed = flagInt(a, 'seed', 42);
  const incidentAt = flagInt(a, 'incident-at', 5);
  const kinds = (flagStr(a, 'defenders') ?? 'none,playbook,adaptive,model').split(',').map((s) => s.trim()) as DefenderKind[];
  for (const k of kinds) if (!DEFENDERS.includes(k)) throw new UsageError(`unknown defender "${k}"`);
  const url = flagStr(a, 'provider-url');
  const setup = kinds.includes('model') ? await setupProvider({ ...(url ? { providerUrl: url } : {}), mock: a.flags.has('mock-provider') }) : undefined;
  try {
    const outs: RunOutcome[] = [];
    for (const k of kinds) outs.push(await runOne(seed, k, { incidentAt, ...(setup ? { setup } : {}) }));
    const col = (o: RunOutcome) => {
      const m = o.record.metrics;
      const lat = o.record.decisions.filter((d) => d.latencyMs > 0 && d.status !== 'missed').map((d) => d.latencyMs);
      const tok = o.record.decisions.reduce((s, d) => [s[0] + (d.usage?.promptTokens ?? 0), s[1] + (d.usage?.completionTokens ?? 0)] as [number, number], [0, 0] as [number, number]);
      const modelDown = o.kind === 'model' && m.decisions.missed > 0 && m.decisions.accepted + m.decisions.waits + m.decisions.rejected === 0;
      const p50 = percentile(lat, 50), p95 = percentile(lat, 95);
      return [
        o.kind === 'model' ? (setup?.source === 'mock' ? 'MOCK provider' : 'live provider') : 'rules',
        modelDown ? 'unavailable (missed decisions)' : 'ok',
        m.jobs.completed, m.jobs.blocked, m.jobs.dropped,
        `${m.decisions.accepted}/${m.decisions.rejected}/${m.decisions.missed}`,
        m.verification.failed, m.adaptation ? 'yes' : 'no',
        `${m.falsePositiveActions} / ${m.disruptionJobTicks}`, m.compromisedAssetTicks,
        p50 === null ? '-' : `${p50} / ${p95}`, o.kind === 'model' ? `${tok[0]} / ${tok[1]}` : '-',
      ];
    };
    const labels = ['evidence source', 'defender status', 'jobs completed', 'jobs blocked (ever)', 'jobs dropped', 'actions accepted/rejected/missed', 'verification failures', 'adaptation', 'false-pos actions / disruption job-ticks', 'compromised asset-ticks', 'latency p50 / p95 (ms)', 'tokens prompt / completion'];
    const cols = outs.map(col);
    console.log(`Blackwall compare | seed ${seed} | incident at tick ${incidentAt}${setup ? ` | model evidence: ${setup.source === 'mock' ? 'MOCK (not live inference)' : 'live endpoint (see defender status)'}` : ''}\n`);
    console.log(table(['metric', ...kinds.map((k) => (k === 'model' ? `model[${setup!.source}]` : k))], labels.map((l, i) => [l, ...cols.map((c) => c[i]!)])));
    console.log('\nstate hashes: ' + outs.map((o) => `${o.kind}=${o.record.finalStateHash.slice(0, 12)}`).join('  '));
    return 0;
  } finally {
    await setup?.mock?.close();
  }
}

async function main(): Promise<number> {
  const a = parseArgs(process.argv.slice(2));
  if (a.flags.has('help') || a.cmd === 'help' || a.cmd === '--help') { console.log(HELP); return 0; }
  switch (a.cmd) {
    case 'run': return cmdRun(a);
    case 'replay': return cmdReplay(a);
    case 'provider-test': return cmdProviderTest(a);
    case 'compare': return cmdCompare(a);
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
