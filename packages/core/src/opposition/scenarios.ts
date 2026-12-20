// Repeatable scenarios. Thematic labels are observer-only (never reach a defender projection or prompt).
import type { Difficulty, OppositionConfig, OppositionTrace, ScenarioId, ActorConfig } from './types';
import { genericScript, type ScriptEntry } from './actors';
import { isLegacyConfig, legacyConfig, validateOppositionConfig } from './config';
import { PLAYER_ACTOR_ID } from './player';

export interface ScenarioDef {
  id: ScenarioId;
  /** Observer-only theme label. */
  label: string;
  difficulty: Difficulty;
  mode: 'independent' | 'coordinated';
  actors: ActorConfig[];
  teamBudget?: number;
  scripts: Record<string, ScriptEntry[]>;
  /** Free benign lookalikes injected by the scenario (offsets scale with difficulty). */
  injections: ScriptEntry[];
}

const E = (at: number, card: string, zone: number, sameAs?: number): ScriptEntry => ({ at, card, zone, ...(sameAs !== undefined ? { sameAs } : {}) });

export const SCENARIOS: Record<ScenarioId, ScenarioDef> = {
  'first-contact': {
    id: 'first-contact', label: 'First Contact', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'scripted-1', policy: 'scripted', budget: 40 }],
    scripts: { 'scripted-1': [E(0, 'integrity_drain', 0), E(8, 'session_risk', 1), E(14, 'availability_drop', 2)] },
    injections: [E(3, 'benign_spike', 1)],
  },
  outbreak: {
    id: 'outbreak', label: 'Outbreak', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'worm', policy: 'scripted', budget: 60 }],
    scripts: { worm: [E(0, 'spread', 0), E(3, 'noise_burst', 1), E(5, 'spread', 1), E(10, 'spread', 2)] },
    injections: [E(4, 'benign_spike', 2)],
  },
  'ransom-wave': {
    id: 'ransom-wave', label: 'Ransomware-like wave', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'locker', policy: 'scripted', budget: 60 }],
    scripts: { locker: [E(0, 'backup_corrupt', 0), E(1, 'integrity_drain', 0), E(6, 'integrity_drain', 1), E(10, 'availability_drop', 2)] },
    injections: [E(5, 'benign_spike', 3)],
  },
  'identity-insider': {
    id: 'identity-insider', label: 'Identity anomaly and insider risk', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'insider', policy: 'scripted', budget: 50 }],
    scripts: { insider: [E(0, 'session_risk', 0), E(2, 'integrity_drain', 0), E(7, 'false_recovery', 1), E(12, 'control_resist', 2)] },
    injections: [E(3, 'benign_spike', 0)],
  },
  'exfil-alarm': {
    id: 'exfil-alarm', label: 'Data-transfer alarm', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'exfil', policy: 'scripted', budget: 30 }],
    scripts: { exfil: [E(0, 'transfer_spike', 0), E(2, 'noise_burst', 1), E(4, 'transfer_spike', 1), E(8, 'transfer_spike', 2)] },
    injections: [E(3, 'benign_spike', 3), E(9, 'benign_spike', 0)],
  },
  'worker-drift': {
    id: 'worker-drift', label: 'AI worker drift', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'drifter', policy: 'scripted', budget: 40 }],
    scripts: { drifter: [E(0, 'worker_drift', 0), E(1, 'sensor_lag', 0, 0), E(5, 'control_resist', 1), E(8, 'worker_drift', 0)] },
    injections: [E(6, 'benign_spike', 2)],
  },
  'compound-storm': {
    id: 'compound-storm', label: 'Compound incident', difficulty: 'hard', mode: 'coordinated', teamBudget: 140,
    actors: [{ id: 'alpha', policy: 'scripted', budget: 60 }, { id: 'bravo', policy: 'scripted', budget: 50 }, { id: 'charlie', policy: 'scripted', budget: 40 }],
    scripts: {
      alpha: [E(0, 'integrity_drain', 0), E(8, 'spread', 0)],
      bravo: [E(0, 'availability_drop', 1), E(6, 'false_recovery', 1)],
      charlie: [E(0, 'sensor_lag', 2), E(3, 'backup_corrupt', 3)],
    },
    injections: [E(2, 'benign_spike', 3), E(9, 'benign_spike', 0)],
  },
  'unfamiliar-mix': {
    id: 'unfamiliar-mix', label: 'Unfamiliar combination', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'mix-a', policy: 'random', budget: 50 }, { id: 'mix-b', policy: 'random', budget: 50 }],
    scripts: {},
    injections: [E(4, 'benign_spike', 1)],
  },
  'lookalike-day': {
    id: 'lookalike-day', label: 'Benign lookalike day', difficulty: 'easy', mode: 'independent',
    actors: [{ id: 'bystander', policy: 'random', budget: 0, families: ['benign_lookalike'] }],
    scripts: {},
    injections: [E(0, 'benign_spike', 0), E(4, 'benign_spike', 1), E(8, 'benign_spike', 2), E(13, 'benign_spike', 3), E(19, 'benign_spike', 0)],
  },
  'adaptive-duel': {
    id: 'adaptive-duel', label: 'Adaptive duel', difficulty: 'normal', mode: 'independent',
    actors: [{ id: 'duelist', policy: 'adaptive', budget: 90 }],
    scripts: {},
    injections: [],
  },
};

export function scriptFor(scenario: ScenarioId, actorId: string): ScriptEntry[] {
  return SCENARIOS[scenario].scripts[actorId] ?? genericScript();
}

export interface ScenarioSelection {
  scenario: ScenarioId;
  difficulty?: Difficulty | undefined;
  opponent?: 'scripted' | 'random' | 'adaptive' | 'model' | undefined;
  coordinated?: boolean | undefined;
  trace?: OppositionTrace | undefined;
  player?: boolean | undefined;
  withComputer?: boolean | undefined;
}

/** Build a validated OppositionConfig. 'first-contact' with no overrides is the legacy path (identical to no config). */
export function resolveOpposition(sel: ScenarioSelection): OppositionConfig {
  const def = SCENARIOS[sel.scenario];
  if (!def) throw new Error(`unknown scenario: ${String(sel.scenario)}`);
  if (!sel.player && sel.scenario === 'first-contact' && !sel.difficulty && !sel.opponent && !sel.coordinated && !sel.trace) return legacyConfig();
  const computers = !sel.player || sel.withComputer === true;
  const trace = computers ? sel.trace : undefined;
  const policy = trace ? 'fixed-trace' : sel.opponent;
  const actors: ActorConfig[] = (computers ? def.actors : []).map((a) => ({ ...a, ...(a.families ? { families: [...a.families] } : {}), ...(policy ? { policy } : {}),
    ...(sel.scenario === 'first-contact' && policy === 'model' ? { budget: 60 } : {}),
  }));
  if (sel.player) actors.push({ id: PLAYER_ACTOR_ID, policy: 'player', budget: 0 });
  const coordinated = computers && (def.mode === 'coordinated' || sel.coordinated === true);
  const cfg: OppositionConfig = {
    scenario: sel.scenario, difficulty: sel.difficulty ?? def.difficulty, mode: coordinated ? 'coordinated' : 'independent', actors,
    ...(coordinated ? { teamBudget: def.teamBudget ?? Math.min(400, actors.reduce((s, a) => s + a.budget, 0)) } : {}),
    ...(trace ? { trace } : {}),
    ...(sel.player ? { sandbox: true } : {}),
  };
  const v = validateOppositionConfig(cfg);
  if (isLegacyConfig(v)) throw new Error('internal: resolved config collided with legacy marker');
  return v;
}
