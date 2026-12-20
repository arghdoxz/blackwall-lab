import { z } from 'zod';
import { MAX_PLAYER_PLAYS, PLAYER_OPPOSITION_VERSION, clockSchema, operatorEntrySchema, playerOutcomeSchema, playerPlaySchema } from '@blackwall/core';
import { ACTOR_POLICIES, CARD_BY_ID, CARD_FAMILIES, DIFFICULTIES, HARNESS_VERSION, LEGACY_SCHEMA, ORG_MAX_SIZE, ORG_MIN_SIZE, ORG_TEMPLATES, RECORD_SCHEMA, SCENARIO_IDS, canonicalJson, decisionSchema, harnessSchema, lastRecordedTick, migrateRecord, oppositionConfigSchema, orgHash, playSchema, replayRecord, resolveOrg, type RunRecord } from '@blackwall/core';

export class ImportError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const orgSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('curated'), id: z.string().min(1).max(64) }),
  z.strictObject({ kind: z.literal('generated'), seed: z.number().int().min(0).max(4294967295), size: z.number().int().min(ORG_MIN_SIZE).max(ORG_MAX_SIZE), template: z.enum(ORG_TEMPLATES) }),
]);
/** Imported records are replayed on the server: cap the work (the org size is capped by the org schema). */
export const MAX_IMPORT_EPISODE = 200;
const str = z.string().max(400);
const count = z.number().int().nonnegative();
const modelPlay = z.union([z.strictObject({ status: z.literal('choice'), play: playSchema }), z.strictObject({ status: z.enum(['pass', 'missed', 'invalid']) })]);
const roleAudit = z.strictObject({
  role: z.enum(['analyst', 'coordinator', 'defender', 'opposition', 'rules']), provider: str, source: z.enum(['rules', 'live', 'mock']).optional(),
  input: z.unknown(), output: z.union([decisionSchema, modelPlay]).optional(), status: z.enum(['proposed', 'chosen', 'missed', 'invalid']),
  reason: str.optional(), latencyMs: count, attempts: count.max(3), model: str.optional(),
  parameters: z.strictObject({ maxOutputTokens: count, temperature: z.number().min(0).max(2).optional(), promptVersion: str, configuredModel: str.optional(), adapter: str.optional() }).optional(),
  usage: z.strictObject({ promptTokens: count.optional(), completionTokens: count.optional(), totalTokens: count.optional() }).optional(),
  reservation: z.strictObject({ requests: count.max(3), tokens: count, spendMicros: count }).optional(),
});
const decisionRecord = z.strictObject({
  tick: z.number().int().min(0).max(100000), revision: z.number().int().min(0).max(100000), origin: str,
  status: z.enum(['accepted', 'rejected', 'missed', 'cancelled']),
  candidate: z.unknown().optional(), reason: z.string().max(2000).optional(),
  latencyMs: z.number().min(0), attempts: z.number().int().min(0),
  usage: z.unknown().optional(), estimatedPromptTokens: z.number().optional(),
  sanitizedRequest: z.unknown().optional(), sanitizedResponse: z.unknown().optional(), reportedModel: str.optional(),
  roles: z.array(roleAudit).max(3).optional(),
});
const event = z.strictObject({ seq: z.number().int().min(0), tick: z.number().int().min(0), type: str, origin: str.optional(), data: z.record(z.string(), z.unknown()) });

const actorId = z.string().regex(/^[a-z0-9-]{1,24}$/);
const ledger = { budget: count, spent: count };
const oppositionSummary = z.strictObject({
  scenario: z.enum(SCENARIO_IDS),
  difficulty: z.enum(DIFFICULTIES),
  mode: z.enum(['independent', 'coordinated']),
  label: str,
  actors: z.array(z.strictObject({
    id: actorId, policy: z.enum(ACTOR_POLICIES), ...ledger, plays: count, harmDealt: count, neutralized: count,
  })).min(1).max(8),
  team: z.strictObject(ledger).optional(),
  plays: z.array(z.strictObject({
    tick: count.max(MAX_IMPORT_EPISODE), actorId, cardId: z.string().refine((id) => CARD_BY_ID.has(id)),
    family: z.enum(CARD_FAMILIES), zoneId: z.string().min(1).max(48), targetId: str, cost: count,
    reward: z.number().int().nullable(), neutralized: z.boolean(),
  })).max(MAX_IMPORT_EPISODE * 12),
  refused: count,
  harmDealt: count,
});

export const recordSchema = z.strictObject({
  schema: z.literal(RECORD_SCHEMA),
  runId: z.string().min(1).max(200).regex(/^[A-Za-z0-9._-]+$/),
  seed: z.number().int().min(0).max(4294967295),
  scenarioId: str,
  versions: z.strictObject({ engineVersion: str, rulesVersion: str, promptVersion: str.optional(), harnessVersion: z.literal(HARNESS_VERSION).optional(), oppositionVersion: z.literal(PLAYER_OPPOSITION_VERSION).optional() }),
  config: z.strictObject({
    episodeLength: z.number().int().min(1).max(MAX_IMPORT_EPISODE), actionBudget: z.number().int().min(0).max(1000),
    incidentAtTick: z.number().int().min(0).max(1000).nullable(), org: orgSource, opposition: oppositionConfigSchema.optional(), harness: harnessSchema.optional(), clock: clockSchema.optional(), outageUsed: z.literal(true).optional(),
  }),
  orgHash: z.string().min(8).max(128),
  legacy: z.boolean().optional(),
  deciderFromTick: z.number().int().min(0).max(1000).optional(),
  defender: z.strictObject({ kind: str, origin: str, source: str }),
  rngStreams: z.array(z.strictObject({ name: str, seed: z.number() })).max(16),
  events: z.array(event).max(2_000_000),
  decisions: z.array(decisionRecord).max(100000),
  metrics: z.record(z.string(), z.unknown()),
  status: z.enum(['ready', 'running', 'complete', 'stopped']),
  finalStateHash: z.string().min(8).max(128),
  tickHashes: z.record(z.string().regex(/^\d+$/), z.string().min(8).max(128)).optional(),
  lineage: z.strictObject({ parentRunId: str, parentRecordHash: str.optional(), branchTick: z.number().int().min(0), parentHashAtTick: z.string().max(128) }).optional(),
  opposition: oppositionSummary.optional(),
  oppositionDecisions: z.array(z.strictObject({ tick: count.max(MAX_IMPORT_EPISODE), actorId, result: modelPlay, audit: roleAudit.optional() })).max(MAX_IMPORT_EPISODE * 8).optional(),
  operatorEntries: z.array(operatorEntrySchema).min(1).max(MAX_IMPORT_EPISODE * 2).optional(),
  sandbox: z.literal(true).optional(),
  playerPlays: z.array(z.strictObject({
    ...playerPlaySchema.shape,
    tick: count.min(1).max(MAX_IMPORT_EPISODE),
    targetId: playerPlaySchema.shape.targetId.unwrap().nullable(),
    outcome: playerOutcomeSchema,
  })).max(MAX_IMPORT_EPISODE * MAX_PLAYER_PLAYS).optional(),
});

/**
 * Validate an untrusted record end to end. Nothing is stored here; the caller stores the returned record only on success.
 * Order: JSON shape/schema -> org resolves and hashes -> full replay reproduces the recorded state hash (no provider is called).
 */
export async function validateImport(raw: unknown): Promise<{ record: RunRecord; tick: number }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ImportError('not_a_record', 'body must be a JSON object');
  const schema = (raw as Record<string, unknown>).schema;
  if (schema !== RECORD_SCHEMA && schema !== LEGACY_SCHEMA) throw new ImportError('wrong_schema', `schema must be ${RECORD_SCHEMA} (or ${LEGACY_SCHEMA})`);
  let candidate: unknown = raw;
  if (schema === LEGACY_SCHEMA) {
    // v1 has no org/orgHash: its strict shape is the v2 shape minus those fields. Migrate first, then validate strictly.
    const r = raw as Record<string, unknown>;
    if ('orgHash' in r || 'legacy' in r || 'tickHashes' in r || 'lineage' in r || 'opposition' in r) throw new ImportError('invalid_record', 'unknown keys for a v1 record');
    try {
      const cfg = (r.config ?? {}) as Record<string, unknown>;
      if ('org' in cfg || 'opposition' in cfg) throw new Error('unknown keys in v1 config');
      candidate = migrateRecord(raw);
    } catch (e) {
      throw new ImportError('invalid_record', (e as Error).message);
    }
  }
  const parsed = recordSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ImportError('invalid_record', parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ').slice(0, 400));
  }
  const record = parsed.data as unknown as RunRecord;
  if (record.legacy && (record.config.opposition || record.opposition || record.config.harness || record.config.clock || record.config.outageUsed || record.operatorEntries || record.oppositionDecisions || record.sandbox || record.playerPlays || record.decisions.some((decision) => decision.roles))) throw new ImportError('invalid_record', 'legacy records cannot contain harness, operator or sandbox data');
  const sandbox = record.config.opposition?.sandbox === true;
  if (sandbox !== Boolean(record.sandbox) || sandbox !== Boolean(record.playerPlays) || sandbox !== Boolean(record.versions.oppositionVersion)) throw new ImportError('invalid_record', 'sandbox runs must carry matching player metadata');
  const modelOpposition = record.config.opposition?.actors.some((actor) => actor.policy === 'model') ?? false;
  if (modelOpposition !== Boolean(record.oppositionDecisions)) throw new ImportError('invalid_record', 'Model opposition must carry its recorded decisions');
  if (record.status === 'stopped') throw new ImportError('stopped_unsupported', 'stopped runs cannot be imported (a frozen world is not replayable)');
  let org;
  try {
    org = resolveOrg(record.config.org);
  } catch (e) {
    throw new ImportError('bad_org', `organization config rejected: ${(e as Error).message}`.slice(0, 300));
  }
  if (!org) throw new ImportError('bad_org', 'unknown curated organization');
  // The hash is recomputed from the organization the config describes (never trusted from the record).
  if (orgHash(org) !== record.orgHash) throw new ImportError('org_hash_mismatch', 'orgHash does not match the organization the config describes');
  const complete = record.status === 'complete';
  const last = lastRecordedTick(record);
  if (!complete && !record.legacy && record.tickHashes?.[last] === undefined) throw new ImportError('invalid_record', 'in-progress record needs tickHashes');
  let res;
  try {
    res = await replayRecord(record, { org, yieldEvery: 5, ...(complete || record.legacy ? {} : { untilTick: last }) });
  } catch (e) {
    throw new ImportError('replay_failed', `replay failed: ${(e as Error).message}`.slice(0, 300));
  }
  if (!res.match) throw new ImportError('replay_mismatch', `replay does not reproduce the record: ${res.desync ?? 'state hash differs'}`);
  if (!record.legacy) {
    // Everything that replay can reproduce must be reproduced: nothing left over, and the replayed record equals the imported one.
    if (res.leftover > 0) throw new ImportError('replay_mismatch', `${res.leftover} recorded decision(s) were never consumed by the replay`);
    if (!record.tickHashes) throw new ImportError('invalid_record', 'record has no tickHashes');
    const replayed = res.run.record();
    if (record.config.opposition && replayed.scenarioId !== record.scenarioId) throw new ImportError('replay_mismatch', 'opposition scenario does not match the replayed run');
    const decisionKey = (d: RunRecord['decisions'][number]) => ({ tick: d.tick, revision: d.revision, status: d.status, origin: d.origin, candidate: d.candidate });
    if (canonicalJson(replayed.decisions.map(decisionKey)) !== canonicalJson(record.decisions.map(decisionKey))) throw new ImportError('replay_mismatch', 'decisions do not match the replayed run');
    if (canonicalJson(replayed.events) !== canonicalJson(record.events)) throw new ImportError('replay_mismatch', 'event log does not match the replayed run');
    if (canonicalJson(replayed.operatorEntries) !== canonicalJson(record.operatorEntries)) throw new ImportError('replay_mismatch', 'operator entries do not match the replayed run');
    if (canonicalJson(replayed.playerPlays) !== canonicalJson(record.playerPlays)) throw new ImportError('replay_mismatch', 'player plays do not match the replayed run');
    if (canonicalJson(replayed.tickHashes) !== canonicalJson(record.tickHashes)) throw new ImportError('replay_mismatch', 'tick hashes do not match the replayed run');
    if (replayed.finalStateHash !== record.finalStateHash) throw new ImportError('replay_mismatch', 'finalStateHash does not match the replayed state');
    if (canonicalJson(replayed.metrics) !== canonicalJson(record.metrics)) throw new ImportError('replay_mismatch', 'metrics do not match the replayed run');
    if (canonicalJson(replayed.opposition) !== canonicalJson(record.opposition)) throw new ImportError('replay_mismatch', 'opposition summary does not match the replayed run');
  }
  // Telemetry (latency, usage, reported model, sanitized request/response) and defender.source cannot be verified by replay: the caller
  // stores the save with provenance 'imported'. Lineage cannot be verified either (the parent is not available): it is dropped.
  const { lineage: _lineage, ...kept } = record;
  return { record: kept as RunRecord, tick: res.run.tick };
}
