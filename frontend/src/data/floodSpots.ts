import type { FloodSpot } from '../types';

/** Populated live from `/flood/spots` (derived from OpenData road features + FABDEM). */
export const spots: FloodSpot[] = [];

export function setOpenDataSpots(nextSpots: FloodSpot[]): void {
  spots.splice(0, spots.length, ...nextSpots);
}
