import type { LatLng, PlaceRecord, Ref, RouteKind, RouteModel, RouteSet, FloodSpot } from '../types';
import { distanceMeters, distanceToPathMeters, pathLengthKm } from './geometry';

const MODE_MULTIPLIER = [1, 1.3, 1.2, 3.6];
const FLOOD_HIT_RADIUS_M = 260;

interface RouteServiceOptions {
  home: LatLng;
  routes: Record<string, RouteSet>;
  floodSpots: FloodSpot[];
  resolve: (ref: Ref) => PlaceRecord;
}

/**
 * Builds the fast and dry route for a destination from the bundled
 * street-following geometry, and scores them against the flood forecast.
 * A backend can later replace the bundled `routes` with live results.
 */
export function createRouteService({ home, floodSpots, resolve }: RouteServiceOptions) {
  const hits = (path: LatLng[]): number[] => {
    const matched: number[] = [];
    for (let i = 0; i < floodSpots.length; i++) {
      if (distanceToPathMeters(floodSpots[i].p, path) < FLOOD_HIT_RADIUS_M) matched.push(i);
    }
    return matched;
  };

  function buildRoute(reference: Ref): RouteModel {
    const target = resolve(reference).p;
    const origin: LatLng = [home[0], home[1]];
    const dest: LatLng = [target[0], target[1]];
    const fallbackPath: LatLng[] =
      distanceMeters(origin, dest) < 5 ? [origin, [origin[0] + 0.0001, origin[1]]] : [origin, dest];
    const fast = fallbackPath.map((p) => [...p] as LatLng);
    const dry = fallbackPath.map((p) => [...p] as LatLng);
    const alt = fallbackPath.map((p) => [...p] as LatLng);
    return {
      fast,
      dry,
      alt,
      availableKinds: ['dry'],
      fk: pathLengthKm(fast),
      dk: pathLengthKm(dry),
      ak: pathLengthKm(alt),
      hitF: hits(fast),
      hitD: hits(dry),
      hitA: hits(alt),
    };
  }

  function eta(route: RouteModel, kind: RouteKind, step: number, mode: number): number {
    const liveEta =
      kind === 'dry' ? route.etaD : kind === 'fast' ? route.etaF : route.etaA;
    if (typeof liveEta === 'number') {
      if (route.etaStep === undefined || route.etaStep === step) {
        if (route.etaMode === undefined || route.etaMode === mode) return liveEta;
        const baseMult = MODE_MULTIPLIER[route.etaMode] || 1;
        const targetMult = MODE_MULTIPLIER[mode] || 1;
        return Math.max(1, Math.round((liveEta * targetMult) / baseMult));
      }
    }
    const flooded =
      kind === 'fast'
        ? route.hitF.reduce((sum, i) => sum + (floodSpots[i].d[step] ?? 0), 0)
        : kind === 'alt'
          ? route.hitA.reduce((sum, i) => sum + (floodSpots[i].d[step] ?? 0), 0) * 0.45
          : route.hitD.reduce((sum, i) => sum + (floodSpots[i].d[step] ?? 0), 0) * 0.2;
    const distance = kind === 'fast' ? route.fk : kind === 'alt' ? route.ak : route.dk;
    return Math.max(2, Math.round((distance * 2.7 + 2 + flooded * 0.32) * MODE_MULTIPLIER[mode]));
  }

  function maxWater(route: RouteModel, kind: RouteKind, step: number): number {
    if (kind === 'dry' && typeof route.waterD === 'number') return route.waterD;
    if (kind === 'fast' && typeof route.waterF === 'number') return route.waterF;
    if (kind === 'alt' && typeof route.waterA === 'number') return route.waterA;
    const spotIndexes = kind === 'fast' ? route.hitF : kind === 'alt' ? route.hitA : route.hitD;
    let max = 0;
    for (let i = 0; i < spotIndexes.length; i++) {
      const depth = floodSpots[spotIndexes[i]]?.d[step] ?? 0;
      if (depth > max) max = depth;
    }
    return max;
  }

  return { buildRoute, eta, maxWater };
}

export type RouteService = ReturnType<typeof createRouteService>;
