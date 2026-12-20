import { z } from 'zod';
import { ACTOR_POLICIES, DIFFICULTIES, SCENARIO_IDS, type OppositionConfig } from './types';
import { CARD_FAMILIES, CARD_ID_PATTERN } from './cards';
import { PLAYER_ACTOR_ID } from './player';

const ACTOR_ID = /^[a-z0-9-]{1,24}$/;

export const tracePlaySchema = z
  .object({ tick: z.number().int().min(0).max(100000), actorId: z.string().regex(ACTOR_ID), cardId: z.string().regex(CARD_ID_PATTERN).max(32), zoneId: z.string().max(48) })
  .strict();
export const traceSchema = z.object({ plays: z.array(tracePlaySchema).max(500) }).strict();
export const actorConfigSchema = z
  .object({
    id: z.string().regex(ACTOR_ID),
    policy: z.enum(ACTOR_POLICIES),
    budget: z.number().optional(),
    families: z.array(z.enum(CARD_FAMILIES as unknown as [string, ...string[]])).max(12).optional(),
  })
  .strict()
  .superRefine((actor, ctx) => {
    if ((actor.id === PLAYER_ACTOR_ID) !== (actor.policy === 'player')) ctx.addIssue({ code: 'custom', message: 'player is reserved for the player policy' });
    if (actor.policy === 'player' ? actor.families !== undefined : actor.budget === undefined || !Number.isInteger(actor.budget) || actor.budget < 0 || actor.budget > 200) {
      ctx.addIssue({ code: 'custom', message: 'player uses the full deck; computer budgets must be integers from 0 to 200' });
    }
  })
  .transform((actor) => ({ ...actor, budget: actor.policy === 'player' ? 0 : actor.budget! }));
export const oppositionConfigSchema = z
  .object({
    scenario: z.enum(SCENARIO_IDS),
    difficulty: z.enum(DIFFICULTIES),
    mode: z.enum(['independent', 'coordinated']),
    actors: z.array(actorConfigSchema).min(1).max(8),
    teamBudget: z.number().int().min(0).max(400).optional(),
    trace: traceSchema.optional(),
    sandbox: z.literal(true).optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    const ids = new Set(c.actors.map((a) => a.id));
    if (ids.size !== c.actors.length) ctx.addIssue({ code: 'custom', message: 'duplicate actor id' });
    if (ids.has('ambient')) ctx.addIssue({ code: 'custom', message: 'ambient is reserved for scenario events' });
    if (ids.has(PLAYER_ACTOR_ID) !== (c.sandbox === true)) ctx.addIssue({ code: 'custom', message: 'sandbox requires one player actor' });
    const needsTrace = c.actors.some((a) => a.policy === 'fixed-trace');
    if (needsTrace !== (c.trace !== undefined)) ctx.addIssue({ code: 'custom', message: 'trace is required iff an actor is fixed-trace' });
    if (c.teamBudget !== undefined && c.mode !== 'coordinated') ctx.addIssue({ code: 'custom', message: 'teamBudget is coordinated-only' });
  });

/** Parse and normalize (coordinated mode gets a default team budget = sum of actor budgets, max 400). Throws on invalid input. */
export function validateOppositionConfig(raw: unknown): OppositionConfig {
  const cfg = oppositionConfigSchema.parse(raw) as OppositionConfig;
  if (cfg.mode === 'coordinated' && cfg.teamBudget === undefined) {
    return { ...cfg, teamBudget: Math.min(400, cfg.actors.reduce((s, a) => s + a.budget, 0)) };
  }
  return cfg;
}

export const LEGACY_ACTOR_ID = 'fc-script';
/** The config that means "the legacy First Contact scripted path" (identical to no opposition at all). */
export function legacyConfig(): OppositionConfig {
  return { scenario: 'first-contact', difficulty: 'normal', mode: 'independent', actors: [{ id: LEGACY_ACTOR_ID, policy: 'scripted', budget: 0 }] };
}
export function isLegacyConfig(c: OppositionConfig): boolean {
  return c.scenario === 'first-contact' && c.difficulty === 'normal' && c.mode === 'independent' && !c.trace && c.teamBudget === undefined &&
    c.actors.length === 1 && c.actors[0]!.id === LEGACY_ACTOR_ID && c.actors[0]!.policy === 'scripted' && c.actors[0]!.budget === 0 && !c.actors[0]!.families;
}
