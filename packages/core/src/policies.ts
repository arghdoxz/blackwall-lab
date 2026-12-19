import type { Decider, Decision, DecisionResult, DefenderProjection } from './types';

export type PolicyKind = 'none' | 'playbook' | 'adaptive';

const wait = (p: DefenderProjection): Decision => ({ action: 'wait', targetId: 'none', evidenceIds: [], expectedEffect: 'none', verifyByTick: p.tick + 1 });

/** Visible evidence ids that mention any of the given ids (newest last, max 3). */
function evidenceFor(p: DefenderProjection, ...ids: (string | undefined)[]): string[] {
  const want = new Set(ids.filter((x): x is string => !!x));
  const hit = p.evidence.filter((e) => (e.assetId && want.has(e.assetId)) || (e.sessionId && want.has(e.sessionId)));
  const list = hit.length ? hit : p.evidence.slice(-1);
  return list.slice(-3).map((e) => e.id);
}

function act(p: DefenderProjection, action: Decision['action'], targetId: string, effect: Decision['expectedEffect'], ev: string[], why: string, within = 3): Decision {
  const verifyByTick = Math.max(p.tick + within, p.minVerifyByTick[action] ?? 0);
  return { action, targetId, evidenceIds: ev, expectedEffect: effect, verifyByTick, explanation: why };
}

export function nonePolicy(p: DefenderProjection): Decision {
  return wait(p);
}

/** Fixed alert-type -> action map. Does not adapt; repeats after each failed verification. */
export function playbookPolicy(p: DefenderProjection): Decision {
  if (p.budget.remaining <= 0) return wait(p);
  const pending = new Set(p.pendingVerifications.map((x) => x.targetId));
  const issue = p.unresolvedIssues.find((i) => !pending.has(i.targetId));
  if (!issue) return wait(p);
  // integrity alert -> restrict target ; availability alert -> restrict target
  return act(p, 'restrict', issue.targetId, 'stop_loss', evidenceFor(p, issue.targetId), `playbook: ${issue.counter} alert -> restrict`);
}

/** Session most consistently seen touching the target (activity repeats for a real stress carrier; ordinary sessions only show up now and then). */
function correlatedSession(p: DefenderProjection, targetId: string): string | undefined {
  const score = new Map<string, { n: number; last: number }>();
  for (const e of p.evidence) {
    if (e.assetId !== targetId) continue;
    const ids = e.kind === 'session_activity' && e.sessionId ? [e.sessionId] : e.kind === 'inspect_report' ? (e.sessions ?? []) : [];
    for (const id of ids) {
      const cur = score.get(id) ?? { n: 0, last: 0 };
      score.set(id, { n: cur.n + (e.kind === 'session_activity' ? 1 : 0.5), last: e.tick });
    }
  }
  let best: string | undefined;
  let bs: { n: number; last: number } | undefined;
  for (const [id, v] of score) if (!bs || v.n > bs.n || (v.n === bs.n && v.last > bs.last)) { best = id; bs = v; }
  return best;
}

/** Escalation ladder driven by verified failures: restrict -> suspend correlated session -> quarantine -> restore -> release. */
export function adaptivePolicy(p: DefenderProjection): Decision {
  if (p.budget.remaining <= 0) return wait(p);
  const inv = new Map(p.inventory.map((a) => [a.id, a]));
  const pending = new Set(p.pendingVerifications.map((x) => x.targetId));
  const failed = (action: string, id: string) => p.failedApproaches.some((f) => f.action === action && f.targetId === id);
  const restrictLearned = p.failedApproaches.some((f) => f.action === 'restrict');
  const legal = (a: Decision['action'], id: string) => p.legalTargets[a].includes(id);

  for (const issue of p.unresolvedIssues) {
    if (issue.state === 'new') continue; // let transient alerts settle before acting
    const t = issue.targetId;
    if (pending.has(t)) continue;
    const s = correlatedSession(p, t);
    if (s && pending.has(s)) continue;
    const target = inv.get(t);
    if (!target) continue;
    const sessionStopped = !!s && !!inv.get(s)?.suspended;
    if (sessionStopped || target.quarantined) {
      if (issue.trend !== 'falling' && legal('restore', t)) {
        return act(p, 'restore', t, 'restore_integrity', evidenceFor(p, t, s), 'loss stopped; restore from backup');
      }
      continue;
    }
    if (!restrictLearned && !target.restricted && !failed('restrict', t) && legal('restrict', t)) {
      return act(p, 'restrict', t, 'stop_loss', evidenceFor(p, t), 'first rung: restrict');
    }
    if (s && legal('suspend', s) && !failed('suspend', s)) {
      return act(p, 'suspend', s, 'stop_loss', evidenceFor(p, t, s), 'restrict failed or ruled out; suspend correlated session');
    }
    if (legal('quarantine', t) && !failed('quarantine', t)) {
      return act(p, 'quarantine', t, 'stop_loss', evidenceFor(p, t), 'escalate: quarantine target');
    }
  }
  // Cleanup: lift containment from recovered, issue-free assets (sessions stay suspended).
  const open = new Set(p.unresolvedIssues.map((i) => i.targetId));
  for (const a of p.inventory) {
    if (a.kind === 'session' || !(a.restricted || a.quarantined) || open.has(a.id) || pending.has(a.id)) continue;
    if (a.integrity >= 94 && a.availability >= 94 && legal('release', a.id)) {
      return act(p, 'release', a.id, 'resume_jobs', evidenceFor(p, a.id), 'recovered; release containment', 2);
    }
  }
  return wait(p);
}

export function createPolicyDecider(kind: PolicyKind): Decider {
  const fn = kind === 'none' ? nonePolicy : kind === 'playbook' ? playbookPolicy : adaptivePolicy;
  return {
    origin: `rules:${kind}`,
    source: 'rules',
    decide(p): DecisionResult {
      return { ok: true, decision: fn(p), latencyMs: 0, attempts: 1 };
    },
  };
}
