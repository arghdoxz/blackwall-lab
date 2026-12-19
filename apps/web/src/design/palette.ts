/** Design palette shared with Three.js and canvas code. Must match tokens.css (enforced by design-tokens.test.ts). */
export type Theme = 'light' | 'dark';

export const COLOR_TOKENS = {
  bg: { light: '#EEF4F3', dark: '#0B1220' },
  surface: { light: '#FFFFFF', dark: '#142033' },
  raised: { light: '#E1EBEE', dark: '#1D2B40' },
  sunken: { light: '#E6EFEF', dark: '#09101C' },
  line: { light: '#A9BFC5', dark: '#324963' },
  lineSoft: { light: '#CBDADD', dark: '#223149' },
  text: { light: '#203448', dark: '#E7EEF5' },
  text2: { light: '#486277', dark: '#A3B8CA' },
  healthy: { light: '#0E6B5A', dark: '#72DCC4' },
  defense: { light: '#1C5DBE', dark: '#6BA8FF' },
  investigate: { light: '#835600', dark: '#F1C675' },
  threat: { light: '#B0203D', dark: '#F06A85' },
  adapt: { light: '#6842BF', dark: '#B29AF2' },
  healthyBg: { light: '#DBF3EE', dark: '#122E36' },
  defenseBg: { light: '#E0ECFC', dark: '#15294A' },
  investigateBg: { light: '#FFF1D7', dark: '#372B25' },
  threatBg: { light: '#FFE7ED', dark: '#3D2530' },
  adaptBg: { light: '#EEE8FB', dark: '#2A2347' },
  onAccent: { light: '#FFFFFF', dark: '#07161B' },
} as const;
export type ColorName = keyof typeof COLOR_TOKENS;

/** CSS custom property for a palette entry, e.g. lineSoft -> --c-line-soft. */
export const cssVar = (name: ColorName) => `--c-${name.replace(/[A-Z0-9]/g, (c) => `-${c.toLowerCase()}`)}`;

export const MOTION = { fast: 100, base: 180, slow: 320, story: 640 } as const;
export const SPACING = [0, 2, 4, 8, 12, 16, 20, 24, 32] as const;
export const FONT = {
  ui: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
  mono: '"Cascadia Mono", Consolas, ui-monospace, monospace',
} as const;

export function paletteFor(theme: Theme): Record<ColorName, string> {
  return Object.fromEntries(Object.entries(COLOR_TOKENS).map(([name, pair]) => [name, pair[theme]])) as Record<ColorName, string>;
}
export const resolveTheme = (theme: 'light' | 'dark' | 'system'): Theme =>
  theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;

/** Stage semantics: every stage has a colour, a short label and a distinct shape glyph so colour is never the only cue. */
export const STAGES = {
  healthy: { color: 'healthy', label: 'Healthy', shape: 'circle' },
  defense: { color: 'defense', label: 'Defending', shape: 'shield' },
  investigate: { color: 'investigate', label: 'Investigating', shape: 'diamond' },
  threat: { color: 'threat', label: 'Threat', shape: 'triangle' },
  adapt: { color: 'adapt', label: 'Adapting', shape: 'hex' },
} as const satisfies Record<string, { color: ColorName; label: string; shape: string }>;
export type StageName = keyof typeof STAGES;
