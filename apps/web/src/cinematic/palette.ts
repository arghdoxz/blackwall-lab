/** Cinematic palette mirroring brief/VISUAL-DESIGN.md section 4 (dark values) for Three.js. Status colours are never reused for decoration. */
export const STATUS = {
  healthy: 0x72dcc4,
  defense: 0x6ba8ff,
  investigate: 0xf1c675,
  threat: 0xf06a85,
  adapt: 0xb29af2,
} as const;

export const SURFACE = { bg: 0x0b1220, secondary: 0x142033, raised: 0x1d2b40, text: 0xe7eef5, text2: 0x94a8bb } as const;

/** Neutral world materials. */
export const WORLD = {
  cream: 0xe6e3d6,
  navy: 0x182f3f,
  deep: 0x0f2230,
  slate: 0x3a5668,
  brass: 0xc9a875,
  leaf: 0x5aa88f,
  leafLight: 0x86c9a8,
  trunk: 0xa88b6b,
  lamp: 0xffe3a8,
  scorch: 0x241d27,
  frost: 0xcdeaff,
} as const;

/** Muted district hues. They avoid the five status colours and carry the landmark identity. */
export const DISTRICT_HUES: readonly { body: number; trim: number; sign: number }[] = [
  { body: 0x2c7a86, trim: 0x4fb2c4, sign: 0x67d0e2 },
  { body: 0x8a6a4a, trim: 0xd29a62, sign: 0xf0b274 },
  { body: 0x4e7d5b, trim: 0x86bd86, sign: 0xa6e0a4 },
  { body: 0x4f5f93, trim: 0x8296d6, sign: 0xa5b8f5 },
  { body: 0x8a5a4b, trim: 0xcf8a72, sign: 0xf0a68c },
  { body: 0x6a6a5a, trim: 0xb6b48c, sign: 0xd8d6a6 },
];

export type MoodName = 'calm' | 'alert' | 'recovery';
export const MOODS: Record<MoodName, { sky: number; ground: number; intensity: number; fog: number; fogDensity: number; tint: number }> = {
  calm: { sky: 0xc9f1f5, ground: 0x4c6a8a, intensity: 2.35, fog: 0x0e2238, fogDensity: 0.0042, tint: 0x72dcc4 },
  alert: { sky: 0xe8c7d6, ground: 0x56405c, intensity: 2.1, fog: 0x2a1626, fogDensity: 0.0062, tint: 0xf06a85 },
  recovery: { sky: 0xd2f6e8, ground: 0x4a7a76, intensity: 2.45, fog: 0x0d2a2e, fogDensity: 0.0045, tint: 0x87f2b8 },
};
