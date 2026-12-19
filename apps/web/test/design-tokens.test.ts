import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLOR_TOKENS, FONT, MOTION, SPACING, cssVar, type ColorName } from '../src/design/palette';

const css = readFileSync(new URL('../src/design/tokens.css', import.meta.url), 'utf8');

describe('design tokens', () => {
  it('keeps every palette colour identical in tokens.css (light and dark)', () => {
    const parsed = new Map<string, { light: string; dark: string }>();
    for (const m of css.matchAll(/(--c-[\w-]+):\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/g)) {
      parsed.set(m[1]!, { light: m[2]!.toUpperCase(), dark: m[3]!.toUpperCase() });
    }
    for (const name of Object.keys(COLOR_TOKENS) as ColorName[]) {
      const entry = parsed.get(cssVar(name));
      expect(entry, `${cssVar(name)} is defined`).toBeDefined();
      expect(entry).toEqual({ light: COLOR_TOKENS[name].light.toUpperCase(), dark: COLOR_TOKENS[name].dark.toUpperCase() });
    }
    expect(parsed.size).toBe(Object.keys(COLOR_TOKENS).length);
  });
  it('matches the specified stage colours', () => {
    expect(COLOR_TOKENS.healthy.dark).toBe('#72DCC4');
    expect(COLOR_TOKENS.defense.dark).toBe('#6BA8FF');
    expect(COLOR_TOKENS.investigate.dark).toBe('#F1C675');
    expect(COLOR_TOKENS.threat.dark).toBe('#F06A85');
    expect(COLOR_TOKENS.adapt.dark).toBe('#B29AF2');
  });
  it('matches motion, spacing and font tokens', () => {
    for (const [name, ms] of Object.entries(MOTION)) expect(css).toContain(`--dur-${name}: ${ms}ms`);
    SPACING.slice(1).forEach((px, i) => expect(css).toContain(`--space-${i === 0 ? 0 : [1, 2, 3, 4, 5, 6, 8][i - 1]}: ${px}px`));
    expect(css).toContain(`--font-ui: ${FONT.ui}`);
    expect(css).toContain(`--font-mono: ${FONT.mono}`);
  });
});
