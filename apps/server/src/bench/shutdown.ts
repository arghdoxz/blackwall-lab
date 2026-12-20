// Diagnostic degenerate defender (bench only, never a defender kind): shuts down every legal non-session asset until the budget is spent.
// It exists to show that the score does not reward "contain everything". Fictional numerical game only.
import { checkDecision, type Decider, type Decision, type DefenderProjection } from '@blackwall/core';

export const SHUTDOWN_ORIGIN = 'diag:shutdown';

const wait = (p: DefenderProjection): Decision => ({ action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: p.tick + 1 });

export function shutdownPolicy(p: DefenderProjection): Decision {
  if (p.budget.remaining <= 0) return wait(p);
  const evidence = p.evidence.at(-1);
  if (!evidence) return wait(p);
  const state = new Map(p.inventory.map((a) => [a.id, a]));
  const open = (id: string): boolean => {
    const a = state.get(id);
    return !!a && a.kind !== 'session' && !a.restricted && !a.quarantined;
  };
  for (const action of ['restrict', 'quarantine'] as const) {
    const target = (p.legalTargets[action] ?? []).find(open);
    if (!target) continue;
    const verifyByTick = Math.min(p.verifyWindow.max, Math.max(p.tick + 3, p.minVerifyByTick[action] ?? p.verifyWindow.min, p.verifyWindow.min));
    const decision: Decision = { action, targetId: target, evidenceIds: [evidence.id], expectedEffect: 'stop_loss', verifyByTick, explanation: 'diagnostic: shut down everything' };
    if (checkDecision(p, decision).ok) return decision;
  }
  return wait(p);
}

export function createShutdownDecider(): Decider {
  return { origin: SHUTDOWN_ORIGIN, source: 'rules', decide: (p) => ({ ok: true, decision: shutdownPolicy(p), latencyMs: 0, attempts: 1 }) };
}
