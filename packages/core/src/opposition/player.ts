import { z } from 'zod';
import { CARD_BY_ID } from './cards';

export const PLAYER_ACTOR_ID = 'player';
export const PLAYER_OPPOSITION_VERSION = 'sandbox-opposition/1';
export const MAX_PLAYER_PLAYS = 6;

export const playerPlaySchema = z.strictObject({
  cardId: z.string().refine((id) => CARD_BY_ID.has(id), 'unknown card'),
  zoneId: z.string().regex(/^zone:[A-Za-z0-9_.:-]{1,43}$/),
  targetId: z.string().regex(/^[A-Za-z0-9_.:-]{1,60}$/).optional(),
});
export type PlayerPlay = z.infer<typeof playerPlaySchema>;

export const playerOutcomeSchema = z.enum(['played', 'illegal_play', 'bad_target', 'player_cap', 'player_duplicate_active']);
export type PlayerOutcome = z.infer<typeof playerOutcomeSchema>;
export interface PlayerPlayRecord {
  tick: number;
  cardId: string;
  zoneId: string;
  targetId: string | null;
  outcome: PlayerOutcome;
}
