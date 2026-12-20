// Phase 03 opposition contracts. Everything here is a fictional numerical game: enumerated ids and bounded counters only.
export const DIFFICULTIES = ['easy', 'normal', 'hard', 'progressive'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const ACTOR_POLICIES = ['scripted', 'fixed-trace', 'random', 'adaptive', 'model', 'player'] as const;
export type ActorPolicy = (typeof ACTOR_POLICIES)[number];

export const SCENARIO_IDS = [
  'first-contact', 'outbreak', 'ransom-wave', 'identity-insider', 'exfil-alarm', 'worker-drift',
  'compound-storm', 'unfamiliar-mix', 'lookalike-day', 'adaptive-duel',
] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

export interface TracePlay { tick: number; actorId: string; cardId: string; zoneId: string }
export interface OppositionTrace { plays: TracePlay[] }

export interface ActorConfig { id: string; policy: ActorPolicy; budget: number; families?: string[] }

export interface OppositionConfig {
  scenario: ScenarioId;
  difficulty: Difficulty;
  mode: 'independent' | 'coordinated';
  actors: ActorConfig[];
  teamBudget?: number;
  trace?: OppositionTrace;
  sandbox?: true;
}

export interface OppositionSummary {
  scenario: ScenarioId;
  difficulty: Difficulty;
  mode: 'independent' | 'coordinated';
  label: string;
  actors: { id: string; policy: ActorPolicy; budget: number; spent: number; plays: number; harmDealt: number; neutralized: number }[];
  team?: { budget: number; spent: number };
  plays: { tick: number; actorId: string; cardId: string; family: string; zoneId: string; targetId: string; cost: number; reward: number | null; neutralized: boolean }[];
  refused: number;
  harmDealt: number;
}

/** What an actor may choose: an enumerated card and an abstract zone. Nothing else. */
export interface Play { cardId: string; zoneId: string }
export type ModelPlay = { status: 'choice'; play: Play } | { status: 'pass' | 'missed' | 'invalid' };
export interface LegalPlay extends Play { cost: number }
export interface HistoryEntry { tick: number; cardId: string; zoneId: string; cost: number; reward: number; neutralized: boolean }

/** Permitted public state only. Never the defender projection, bindings, other actors' data or scenario labels. */
export interface OpponentObservation {
  tick: number;
  episodeLength: number;
  budgetRemaining: number;
  zoneIds: string[];
  legalPlays: LegalPlay[];
  history: HistoryEntry[];
}
export const OBSERVATION_KEYS = ['budgetRemaining', 'episodeLength', 'history', 'legalPlays', 'tick', 'zoneIds'] as const;
