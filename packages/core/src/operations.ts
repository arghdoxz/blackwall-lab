import { z } from 'zod';
import { decisionSchema } from './decision';

export const CLOCK_SPEEDS = [0.5, 1, 2, 4] as const;
export const clockSpeedSchema = z.literal(CLOCK_SPEEDS);
export const clockSchema = z.strictObject({ mode: z.enum(['turn', 'real-time']), speed: clockSpeedSchema });
export type ClockSettings = z.infer<typeof clockSchema>;

export const HINT_TOPICS = ['investigate', 'preserve-work', 'check-recovery'] as const;
export const operatorHintSchema = z.strictObject({ topic: z.enum(HINT_TOPICS), targetId: z.string().min(1).max(40) });
export type OperatorHint = z.infer<typeof operatorHintSchema>;

export const operatorOperationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('action'), decision: decisionSchema.omit({ explanation: true }) }),
  z.strictObject({ kind: z.literal('hint'), hint: operatorHintSchema }),
]);
export type OperatorOperation = z.infer<typeof operatorOperationSchema>;
export const operatorEntrySchema = z.strictObject({ tick: z.number().int().nonnegative().max(200), operation: operatorOperationSchema });
export type OperatorEntry = z.infer<typeof operatorEntrySchema>;
