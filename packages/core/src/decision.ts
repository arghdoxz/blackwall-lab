import { z } from 'zod';
import { ACTIONS, EFFECTS, NEEDS_EVIDENCE, type Decision, type DefenderProjection } from './types';

export const EXPLANATION_MAX = 160;
export const MAX_EVIDENCE_IDS = 4;

/** Strict wire schema: unknown keys are rejected. */
export const decisionSchema = z
  .object({
    action: z.enum(ACTIONS),
    targetId: z.string().min(1).max(40),
    evidenceIds: z.array(z.string().min(1).max(20)).max(MAX_EVIDENCE_IDS),
    expectedEffect: z.enum(EFFECTS),
    verifyByTick: z.number().int(),
    explanation: z.string().max(EXPLANATION_MAX).optional(),
  })
  .strict();

export type CheckResult = { ok: true; decision: Decision } | { ok: false; reason: string };

/** Validate a candidate decision against a projection (schema, legality, evidence, bounds). Budget/envelope are checked by the engine. */
export function checkDecision(p: DefenderProjection, raw: unknown): CheckResult {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, reason: `schema: ${issue?.code ?? 'invalid'} ${issue?.path.join('.') ?? ''}`.trim() };
  }
  const d = parsed.data as Decision;
  const legal = p.legalTargets[d.action] ?? [];
  if (!legal.includes(d.targetId)) return { ok: false, reason: `illegal_target: ${d.action} -> ${d.targetId}` };
  const visible = new Set(p.evidence.map((e) => e.id));
  for (const id of d.evidenceIds) if (!visible.has(id)) return { ok: false, reason: `evidence_not_visible: ${id}` };
  if (new Set(d.evidenceIds).size !== d.evidenceIds.length) return { ok: false, reason: 'evidence_duplicate' };
  if (NEEDS_EVIDENCE.includes(d.action) && d.evidenceIds.length === 0) return { ok: false, reason: 'evidence_required' };
  if (d.verifyByTick < p.verifyWindow.min || d.verifyByTick > p.verifyWindow.max) {
    return { ok: false, reason: `verify_by_out_of_bounds: ${d.verifyByTick}` };
  }
  const minV = p.minVerifyByTick?.[d.action] ?? p.verifyWindow.min;
  if (d.verifyByTick < minV) return { ok: false, reason: `verify_by_too_early: ${d.action} needs verifyByTick >= ${minV}, got ${d.verifyByTick}` };
  if (d.explanation !== undefined) d.explanation = d.explanation.replace(/\s+/g, ' ').trim();
  return { ok: true, decision: d };
}
