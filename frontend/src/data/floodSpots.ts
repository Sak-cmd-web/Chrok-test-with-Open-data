import type { FloodSpot, RainCell } from '../types';

/** Populated live from `/flood/spots` (derived from OpenData road features + FABDEM). */
export const spots: FloodSpot[] = [];

/** Dynamic storm cell anchors derived from live OpenData flood corridors. */
export const RAIN_CELLS: RainCell[] = [];

export function setOpenDataSpots(nextSpots: FloodSpot[]): void {
  spots.splice(0, spots.length, ...nextSpots);
  const nextCells: RainCell[] = nextSpots.slice(0, 5).map((s, idx) => ({
    lat: s.p[0],
    lon: s.p[1],
    r: 1.0 + (idx % 3) * 0.3,
    ph: idx * 1.35,
  }));
  RAIN_CELLS.splice(0, RAIN_CELLS.length, ...nextCells);
}
