import { RAIN_CELLS, spots } from '../data/floodSpots';
import { HOME, LIVE_HEADING, SHICON, cardinalOf, isInPhnomPenh, places, setHomeLocation, setLiveHeading, setLiveMotion, shelters } from '../data/places';
import { ROUTES } from '../data/routes';
import type { LatLng, Place, PlaceRecord, Ref } from '../types';

/**
 * The dashboard's source of places, flood forecasts, and routes.
 */
export { HOME, LIVE_HEADING, RAIN_CELLS, ROUTES, SHICON, cardinalOf, isInPhnomPenh, places, setHomeLocation, setLiveHeading, setLiveMotion, shelters, spots };

/** Mutable destination pin created when a user clicks anywhere on the map. */
export const customPin: Place = {
  n: 'Pinned Location',
  k: 'ទីតាំងជ្រើសរើស',
  p: HOME,
  sub: 'Selected on map',
};

export function setCustomPin(latLng: LatLng, label?: string, labelKm?: string, sub?: string): Ref {
  customPin.p = latLng;
  customPin.n = label ?? `Pinned (${latLng[0].toFixed(4)}, ${latLng[1].toFixed(4)})`;
  customPin.k = labelKm ?? label ?? `ទីតាំង (${latLng[0].toFixed(4)}, ${latLng[1].toFixed(4)})`;
  customPin.sub = sub ?? 'Selected on map';
  return { kind: 'p', i: -1 };
}

/** Resolves a { kind, i } reference to its place, shelter, or flood spot. */
export const resolveRecord = (ref: Ref): PlaceRecord =>
  ref.kind === 'p'
    ? ref.i < 0
      ? customPin
      : places[ref.i]
    : ref.kind === 'h'
      ? shelters[ref.i]
      : spots[ref.i];
