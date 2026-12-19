/** Flood-depth levels and the colours the forecast timeline uses. */
export const FORECAST_STEPS = [0, 1, 2, 3, 4] as const;

export type Level = 'safe' | 'watch' | 'avoid';

export const levelOf = (depthCm: number): Level => (depthCm >= 25 ? 'avoid' : depthCm >= 10 ? 'watch' : 'safe');

export const LEVEL_COLOR: Record<Level, string> = {
  safe: 'var(--dry)',
  watch: 'var(--amber)',
  avoid: 'var(--crimson)',
};

export const STORM_COLORS = [
  'var(--brand)',
  'var(--amber)',
  'color-mix(in srgb,var(--amber) 65%,var(--crimson))',
  'color-mix(in srgb,var(--amber) 30%,var(--crimson))',
  'var(--crimson)',
];

export const STORM_TINT = [0, 0.035, 0.07, 0.105, 0.14];
