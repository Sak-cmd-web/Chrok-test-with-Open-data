import { spots } from '../data/floodSpots';
import type { Copy } from '../i18n';

/** Toast text shown when the user taps the storm scrubber. */
export function stormMessage(copy: Copy, step: number): string {
  if (!step) return copy.stormNow;
  const deepest = Math.max(...spots.map((spot) => spot.d[step]));
  return `${copy.rainNow(step)} · ${copy.water} ${deepest} cm`;
}
