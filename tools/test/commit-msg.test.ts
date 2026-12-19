import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs hook without type declarations
import { validate } from '../../.githooks/commit-msg.mjs';

const ok = (m: string) => expect(validate(m)).toEqual([]);
const bad = (m: string, re: RegExp) => expect((validate(m) as string[]).join('\n')).toMatch(re);

describe('commit-msg convention', () => {
  it('accepts conforming messages', () => {
    ok('feat(phase-02): add seeded organization generator\n\nVerified:\n- npm test -> 60/60\n\nPhase: 02\nGate: passed\n');
    ok('wip(phase-04): add provider routing (gate blocked: Basalt offline)\n\nGate: blocked\n');
    ok('fix(core): replay incidents begun at tick 0');
    ok('docs: describe commit convention');
    ok('# comment line from template\nbuild(deps): pin vite 8.4.4\n');
    ok('Merge branch \'phase-02-store\'');
  });
  it('rejects bad titles', () => {
    bad('updated stuff', /title must be/);
    bad('feature(core): x', /unknown type/);
    bad('fix: something', /needs a scope/);
    bad('fix(database): x', /unknown scope/);
    bad('fix(core): Fix the thing.', /period/);
    bad('fix(core): ' + 'x'.repeat(70), /max 72/);
    bad('fix(core): x\nbody without blank line', /blank line/);
  });
  it('requires a Gate trailer for phase scope and wip', () => {
    bad('feat(phase-02): add generator', /missing trailer "Gate/);
    bad('wip(core): partial\n\nGate: passed', /cannot have "Gate: passed"/);
  });
});
