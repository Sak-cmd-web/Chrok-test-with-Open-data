import type { LatLng, Place, Shelter, ShelterType } from '../types';

/** Study area center from OpenData Phnom Penh administrative boundary. */
export const HOME: LatLng = [11.5564, 104.9282];

export const LIVE_HEADING: {
  deg: number | null;
  gpsDeg: number | null;
  compassDeg: number | null;
  speedMps: number;
  accuracyM: number;
  gpsUpdatedAt: number;
  source: 'compass' | 'gps' | 'none';
} = {
  deg: null,
  gpsDeg: null,
  compassDeg: null,
  speedMps: 0,
  accuracyM: 25,
  gpsUpdatedAt: 0,
  source: 'none',
};

export function setLiveHeading(deg: number, source: 'compass' | 'gps'): void {
  if (!Number.isFinite(deg)) return;
  const norm = ((deg % 360) + 360) % 360;
  if (source === 'gps') {
    LIVE_HEADING.gpsDeg = norm;
    LIVE_HEADING.gpsUpdatedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  } else {
    LIVE_HEADING.compassDeg = norm;
  }
  LIVE_HEADING.deg = norm;
  LIVE_HEADING.source = source;
}

export function setLiveMotion(speedMps: number, accuracyM: number): void {
  LIVE_HEADING.speedMps = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  LIVE_HEADING.accuracyM = Number.isFinite(accuracyM) ? Math.max(1, accuracyM) : 25;
}

export function cardinalOf(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

export function isInPhnomPenh(lat: number, lng: number): boolean {
  return lat >= 9.8 && lat <= 14.8 && lng >= 102.2 && lng <= 107.7;
}

/** Updates HOME (and places[0]) in place when real browser GPS acquires a Phnom Penh fix. */
export function setHomeLocation(latLng: LatLng): void {
  HOME[0] = latLng[0];
  HOME[1] = latLng[1];
  places[0].n = 'Your Live Location';
  places[0].k = 'ទីតាំងផ្ទាល់របស់អ្នក';
}

/** Index 0 is the current origin; hubs & high-ground corridors are populated live from `/places/all` (OpenData). */
export const places: Place[] = [
  { n: 'Phnom Penh Center', k: 'កណ្តាលរាជធានីភ្នំពេញ', p: HOME, sub: 'OpenData Study Center' },
];

export const shelters: Shelter[] = [];

export function setOpenDataPlacesAndShelters(nextPlaces: Place[], nextShelters: Shelter[]): void {
  const homePlace = places[0];
  const remoteOther = nextPlaces.slice(1);
  if (nextPlaces[0] && homePlace.sub === 'OpenData Study Center') {
    homePlace.sub = nextPlaces[0].sub ?? homePlace.sub;
  }
  places.splice(0, places.length, homePlace, ...remoteOther);
  shelters.splice(0, shelters.length, ...nextShelters);
}

export const SHICON: Record<ShelterType, string> = { M: 'mall', P: 'fuel', K: 'market', S: 'pin' };
