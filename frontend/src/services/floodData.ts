import { RAIN_CELLS, setOpenDataSpots, spots } from '../data/floodSpots';
import {
  HOME,
  LIVE_HEADING,
  SHICON,
  cardinalOf,
  isInPhnomPenh,
  places,
  setHomeLocation,
  setLiveHeading,
  setLiveMotion,
  setOpenDataPlacesAndShelters,
  shelters,
} from '../data/places';
import type { LatLng, Place, PlaceRecord, Ref } from '../types';

/**
 * The dashboard's live OpenData source of places, high-ground corridors, and flood forecasts.
 */
export {
  HOME,
  LIVE_HEADING,
  RAIN_CELLS,
  SHICON,
  cardinalOf,
  isInPhnomPenh,
  places,
  setHomeLocation,
  setLiveHeading,
  setLiveMotion,
  setOpenDataPlacesAndShelters,
  setOpenDataSpots,
  shelters,
  spots,
};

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

/** Resolves a { kind, i } reference safely to its place, shelter, or flood spot. */
export const resolveRecord = (ref: Ref): PlaceRecord =>
  ref.kind === 'p'
    ? ref.i < 0
      ? customPin
      : (places[ref.i] ?? places[0])
    : ref.kind === 'h'
      ? (shelters[ref.i] ?? places[0])
      : (spots[ref.i] ?? { n: 'Phnom Penh', k: 'ភ្នំពេញ', p: HOME, d: [0, 0, 0, 0, 0] });
