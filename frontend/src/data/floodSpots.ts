import type { FloodSpot, RainCell } from '../types';

/**
 * 5-step flood depth progression (cm) for Now, +15m, +30m, +45m, +60m:
 * - Now:  0 cm (dry, green)
 * - +15m: 5–9 cm (expanding, still green)
 * - +30m: 15–22 cm (larger, yellow/watch)
 * - +45m: 26–33 cm (larger, red/avoid)
 * - +60m: 36–46 cm (largest & red, reaching motorbike exhaust height 35+ cm)
 */
export const spots: FloodSpot[] = [
  { n: 'Phsar Depo', k: 'ផ្សារដេប៉ូ', p: [11.5665, 104.9055], d: [0, 9, 22, 33, 46] },
  { n: 'Olympic Stadium St.', k: 'ផ្លូវពហុកីឡដ្ឋាន', p: [11.5600, 104.9120], d: [0, 8, 19, 30, 41] },
  { n: 'St. 63 × Sihanouk', k: 'ផ្លូវ ៦៣ × សីហនុ', p: [11.5560, 104.9200], d: [0, 6, 15, 26, 36] },
  { n: 'St. 182 (Depo market)', k: 'ផ្លូវ ១៨២', p: [11.5680, 104.9120], d: [0, 7, 17, 27, 37] },
  { n: 'Mao Tse Toung × 155', k: 'ម៉ៅសេទុង × ១៥៥', p: [11.5490, 104.9120], d: [0, 8, 20, 31, 43] },
  { n: 'Tuol Tompoung', k: 'ទួលទំពូង', p: [11.5425, 104.9150], d: [0, 9, 21, 32, 42] },
];

export const RAIN_CELLS: RainCell[] = [
  { lat: 11.588, lon: 104.898, r: 1.7, ph: 0.0 },
  { lat: 11.568, lon: 104.912, r: 1.1, ph: 1.7 },
  { lat: 11.548, lon: 104.939, r: 1.5, ph: 3.1 },
  { lat: 11.532, lon: 104.959, r: 1.3, ph: 4.6 },
  { lat: 11.576, lon: 104.932, r: 0.9, ph: 5.4 },
];
