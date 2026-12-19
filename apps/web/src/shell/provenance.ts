import type { RunView, TimelineEvent } from '../api';

/**
 * Where a decision came from. Derived only from existing run/event fields; "Live LLM" requires a real,
 * non-mock model route (run source `live` and a `model:` or harness origin). Rules and mock output never claim it.
 */
export type ProvenanceKind = 'live' | 'rules' | 'mock' | 'unavailable' | 'fallback' | 'operator' | 'imported';
export interface Provenance { kind: ProvenanceKind; label: string; hint: string }

export const PROVENANCE: Record<ProvenanceKind, Provenance> = {
  live: { kind: 'live', label: 'Live LLM', hint: 'Decision came from a configured model route.' },
  rules: { kind: 'rules', label: 'Rules', hint: 'Deterministic rules, no model inference.' },
  mock: { kind: 'mock', label: 'Mock', hint: 'Scripted mock provider. Not live inference.' },
  unavailable: { kind: 'unavailable', label: 'Unavailable', hint: 'The model route was unavailable for this decision.' },
  fallback: { kind: 'fallback', label: 'Fallback', hint: 'No usable model decision; the simulation continued without one.' },
  operator: { kind: 'operator', label: 'Operator', hint: 'Applied by the human operator.' },
  imported: { kind: 'imported', label: 'Imported', hint: 'Imported record; telemetry is unverified.' },
};

const OUTAGE_CODES = new Set(['provider_unavailable', 'unreachable', 'simulated_outage']);

export function runProvenance(run: RunView | null): Provenance {
  if (!run) return PROVENANCE.rules;
  if (run.source === 'imported') return PROVENANCE.imported;
  if (run.inferenceUnavailable) return PROVENANCE.unavailable;
  const latestMiss = run.events.findLast((e) => e.type === 'missed_decision');
  const lastDecision = run.events.findLast((e) => e.type === 'decision_accepted' || e.type === 'missed_decision');
  if (latestMiss && lastDecision?.seq === latestMiss.seq) {
    return OUTAGE_CODES.has(String(latestMiss.data.code)) ? PROVENANCE.unavailable : PROVENANCE.fallback;
  }
  if (run.source === 'mock') return PROVENANCE.mock;
  if (run.source === 'live' && (run.origin.startsWith('model:') || run.origin === 'harness')) return PROVENANCE.live;
  return PROVENANCE.rules;
}

export function eventProvenance(event: TimelineEvent, run: RunView): Provenance {
  if (event.type === 'missed_decision') return OUTAGE_CODES.has(String(event.data.code)) ? PROVENANCE.unavailable : PROVENANCE.fallback;
  const origin = event.origin ?? '';
  if (origin === 'operator') return PROVENANCE.operator;
  if (run.source === 'imported') return PROVENANCE.imported;
  if (origin.startsWith('model:') || origin === 'harness') return run.source === 'mock' ? PROVENANCE.mock : run.source === 'live' ? PROVENANCE.live : PROVENANCE.rules;
  return PROVENANCE.rules;
}
