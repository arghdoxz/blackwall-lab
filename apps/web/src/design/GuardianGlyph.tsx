import './glyph.css';

/** Mirrors the cinematic guardian states, plus the two states only the app shell can know. */
export type GuardianGlyphState =
  | 'monitoring' | 'investigating' | 'waiting' | 'evaluating' | 'acting' | 'verifying'
  | 'unsuccessful' | 'adaptation' | 'recovery' | 'unavailable' | 'frozen' | 'complete';
export type GuardianEmote = '!' | '?' | '✓' | '✗' | '↻' | '…' | '♥' | 'zz';

export const GUARDIAN_LABELS: Record<GuardianGlyphState, string> = {
  monitoring: 'Monitoring', investigating: 'Investigating', waiting: 'Waiting for a decision', evaluating: 'Evaluating',
  acting: 'Acting', verifying: 'Verifying the effect', unsuccessful: 'Effect not achieved', adaptation: 'Adapting',
  recovery: 'Recovering', unavailable: 'Model unavailable', frozen: 'Run frozen', complete: 'Run complete',
};

/** Small SVG guardian portrait. Pure presentation: state in, picture out. */
export function GuardianGlyph({ state, emote, size = 56, label }: { state: GuardianGlyphState; emote?: GuardianEmote | undefined; size?: number; label?: string }) {
  const name = label ?? GUARDIAN_LABELS[state];
  return <svg className="guardian-glyph" data-state={state} viewBox="0 0 64 64" width={size} height={size} role="img" aria-label={`Guardian: ${name}`}>
    <title>{`Guardian: ${name}`}</title>
    <g className="gg-ear gg-ear-l"><path d="M14 27 5 17c-1.500-1.700.500-4.200 2.500-3.200L19 20z" /></g>
    <g className="gg-ear gg-ear-r"><path d="M50 27 59 17c1.500-1.700-.500-4.200-2.500-3.200L45 20z" /></g>
    <rect className="gg-body" x="12" y="14" width="40" height="38" rx="15" />
    <rect className="gg-visor" x="17" y="21" width="30" height="19" rx="8.500" />
    <g className="gg-eye gg-eye-l"><ellipse cx="25.500" cy="30.500" rx="3.600" ry="4.200" /></g>
    <g className="gg-eye gg-eye-r"><ellipse cx="38.500" cy="30.500" rx="3.600" ry="4.200" /></g>
    <path className="gg-arc gg-arc-l" d="M21.500 32c1.200-3.600 5.800-3.600 8 0" />
    <path className="gg-arc gg-arc-r" d="M34.500 32c2.200-3.600 6.800-3.600 8 0" />
    <circle className="gg-core" cx="32" cy="46" r="3.300" />
    {emote && <g className="gg-emote"><circle cx="52" cy="10" r="7" /><text x="52" y="13.500" textAnchor="middle">{emote}</text></g>}
  </svg>;
}
