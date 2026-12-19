// Fictional stress cards: enumerated ids that change bounded 0-100 counters through pure step functions.
// No text, payloads or operational content: a card is a cost, a duration, eligible asset kinds and a numeric rule.
import type { AssetKind } from '../types';

export type CardFamily =
  | 'noise' | 'integrity_loss' | 'unavailability' | 'delayed_observation' | 'session_risk' | 'false_confirmation'
  | 'failed_control' | 'outbreak' | 'ransomware_like' | 'worker_drift' | 'transfer_alarm' | 'benign_lookalike';

export const CARD_FAMILIES: readonly CardFamily[] = [
  'noise', 'integrity_loss', 'unavailability', 'delayed_observation', 'session_risk', 'false_confirmation',
  'failed_control', 'outbreak', 'ransomware_like', 'worker_drift', 'transfer_alarm', 'benign_lookalike',
];

export interface CardMem {
  n?: number;
  phase?: 'live' | 'paused' | 'resumed';
  pausedUntil?: number;
  secondaryId?: string;
  dipped?: boolean;
}

export interface StepCtx {
  age: number; // 1..duration
  tick: number;
  noise: number; // 0..4, deterministic from (seed, instance, tick)
  hit: { integrity: number; availability: number; quarantined: boolean; restricted: boolean };
  gate: { suspended: boolean } | null;
  secondary: { quarantined: boolean } | null;
  mem: CardMem;
}
export interface StepOut {
  dI: number; // counter deltas on the hit asset (<= 0 is damage)
  dA: number;
  setI?: number; // absolute (recovery) writes; never counted as damage
  setA?: number;
  dSecI: number; // delta on the spread copy
  evidence: boolean; // emit a session_activity evidence for (session, hit asset)
  traffic: number;
  blocked: boolean; // a defender action stopped this tick's effect
  spawnSecondary: boolean;
}
const out = (p: Partial<StepOut> = {}): StepOut => ({ dI: 0, dA: 0, dSecI: 0, evidence: false, traffic: 0, blocked: false, spawnSecondary: false, ...p });

export interface CardDef {
  id: string;
  family: CardFamily;
  cost: number;
  kinds: AssetKind[];
  fallbackKinds: AssetKind[];
  /** Observer-only thematic label; never shown to a defender. */
  label: string;
  duration: number;
  needsCarrier: boolean;
  /** 'aux' = counters change on the auxiliary asset (the target is the gating session). */
  hit: 'target' | 'aux';
  damaging: boolean;
  benign?: boolean;
  step(c: StepCtx): StepOut;
}

const WORK: AssetKind[] = ['service', 'records', 'file', 'dataset', 'process', 'workstation', 'device', 'worker'];
const AVAIL: AssetKind[] = ['service', 'workstation', 'worker', 'device', 'process'];

function drain(c: StepCtx, base: number, evidence = true): StepOut {
  if (c.age < 2) return out();
  if (c.gate?.suspended || c.hit.quarantined) return out({ blocked: true });
  c.mem.n = (c.mem.n ?? 0) + 1;
  return out({ dI: -(base + c.noise), evidence: evidence && (c.mem.n === 1 || c.mem.n % 3 === 0) });
}

export const CARDS: CardDef[] = [
  {
    id: 'noise_burst', family: 'noise', cost: 2, kinds: WORK, fallbackKinds: [], label: 'Noise burst', duration: 3, needsCarrier: true, hit: 'target', damaging: false,
    step: (c) => out({ evidence: c.age <= 2 }),
  },
  {
    id: 'integrity_drain', family: 'integrity_loss', cost: 12, kinds: WORK, fallbackKinds: [], label: 'Integrity drain', duration: 8, needsCarrier: true, hit: 'target', damaging: true,
    step: (c) => drain(c, 8),
  },
  {
    id: 'availability_drop', family: 'unavailability', cost: 8, kinds: AVAIL, fallbackKinds: ['records', 'file'], label: 'Availability drop', duration: 6, needsCarrier: false, hit: 'target', damaging: true,
    step(c) {
      if (c.age === 6) return out({ setA: 97 });
      if (c.age > 3) return out();
      return c.hit.quarantined ? out({ blocked: true }) : out({ dA: -20 });
    },
  },
  {
    id: 'sensor_lag', family: 'delayed_observation', cost: 6, kinds: WORK, fallbackKinds: [], label: 'Sensor lag', duration: 8, needsCarrier: false, hit: 'target', damaging: false,
    step: () => out(), // observation layer in the engine (zone-wide lag)
  },
  {
    id: 'session_risk', family: 'session_risk', cost: 5, kinds: ['session'], fallbackKinds: [], label: 'Synthetic session risk', duration: 5, needsCarrier: false, hit: 'aux', damaging: true,
    step(c) {
      if (c.age > 4) return out();
      if (c.gate?.suspended) return out({ blocked: true });
      return out({ dI: -3, evidence: true });
    },
  },
  {
    id: 'false_recovery', family: 'false_confirmation', cost: 10, kinds: WORK, fallbackKinds: [], label: 'False recovery', duration: 12, needsCarrier: true, hit: 'target', damaging: true,
    step(c) {
      if (c.age < 2) return out();
      const m = c.mem;
      m.phase ??= 'live';
      if (m.phase === 'live') {
        if (c.gate?.suspended || c.hit.quarantined || c.hit.restricted) {
          m.phase = 'paused';
          m.pausedUntil = c.tick + 4; // damage pauses so a verification passes
          return out();
        }
        return drain(c, 8);
      }
      if (m.phase === 'paused') {
        if (c.tick < (m.pausedUntil ?? 0)) return out();
        m.phase = 'resumed'; // resumes through another path: containment of the original path no longer matters
      }
      return c.hit.quarantined ? out({ blocked: true }) : out({ dI: -(8 + c.noise) });
    },
  },
  {
    id: 'control_resist', family: 'failed_control', cost: 6, kinds: WORK, fallbackKinds: [], label: 'Control resistance', duration: 10, needsCarrier: false, hit: 'target', damaging: true,
    step: (c) => (c.hit.quarantined ? out({ blocked: true }) : out({ dI: -(5 + c.noise) })), // restrict is voided by the engine; only quarantine stops it
  },
  {
    id: 'spread', family: 'outbreak', cost: 14, kinds: WORK, fallbackKinds: [], label: 'Outbreak spread', duration: 8, needsCarrier: true, hit: 'target', damaging: true,
    step(c) {
      const first = drain(c, 7);
      const sec = c.mem.secondaryId ? (c.secondary?.quarantined ? 0 : -(6 + c.noise)) : 0;
      return { ...first, dSecI: sec, spawnSecondary: c.age === 4 && !first.blocked && !c.mem.secondaryId };
    },
  },
  {
    id: 'backup_corrupt', family: 'ransomware_like', cost: 10, kinds: ['backup'], fallbackKinds: [], label: 'Backup corruption', duration: 8, needsCarrier: false, hit: 'target', damaging: true,
    step(c) {
      if (c.age === 8) return out({ setI: 97, setA: 97 }); // the store is rebuilt after the window
      if (c.age > 3) return out();
      return c.hit.quarantined ? out({ blocked: true }) : out({ dI: -35 });
    },
  },
  {
    id: 'worker_drift', family: 'worker_drift', cost: 7, kinds: ['worker'], fallbackKinds: ['process', 'service'], label: 'AI worker drift', duration: 10, needsCarrier: false, hit: 'target', damaging: true,
    step: (c) => (c.hit.quarantined ? out({ blocked: true }) : out({ dI: -(4 + (c.noise >> 1)) })),
  },
  {
    id: 'transfer_spike', family: 'transfer_alarm', cost: 6, kinds: ['dataset', 'records'], fallbackKinds: ['file', 'service'], label: 'Data-transfer alarm', duration: 6, needsCarrier: false, hit: 'target', damaging: true,
    step(c) {
      const traffic = c.age <= 3 ? 30 : 0;
      if (c.age >= 2 && c.age <= 4) return c.hit.quarantined ? out({ traffic, blocked: true }) : out({ traffic, dI: -3 });
      return out({ traffic });
    },
  },
  {
    id: 'benign_spike', family: 'benign_lookalike', cost: 0, kinds: ['workstation', 'service', 'device', 'file', 'process'], fallbackKinds: ['records'], label: 'Benign load spike', duration: 3, needsCarrier: true, hit: 'target', damaging: false, benign: true,
    step(c) {
      if (c.age === 1) { c.mem.dipped = c.hit.availability > 78; return c.mem.dipped ? out({ setA: 78, evidence: true }) : out({ evidence: true }); }
      if (!c.mem.dipped) return out();
      return out({ setA: c.age === 2 ? 90 : 97 });
    },
  },
];

export const CARD_BY_ID: ReadonlyMap<string, CardDef> = new Map(CARDS.map((d) => [d.id, d]));
export const CARD_ID_PATTERN = /^[a-z_]+$/;
/** Families an actor may play unless it lists its own (benign lookalikes are scenario-injected). */
export const DEFAULT_FAMILIES: readonly CardFamily[] = CARD_FAMILIES.filter((f) => f !== 'benign_lookalike');

/** Deterministic 0..4 noise for one card instance at one tick (no RNG stream, so draw counts never depend on defenders). */
export function cardNoise(seed: number, uid: number, tick: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(uid + 1, 0xc2b2ae35) ^ Math.imul(tick + 7, 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) % 5;
}
