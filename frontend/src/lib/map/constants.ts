import type { LatLng } from '../../types';

export type ThemeName = 'light' | 'dark';

/* OpenFreeMap is keyless: Liberty (light, 3D buildings included) and Dark. */
export const MAP_STYLES: Record<ThemeName, string> = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

export const MAP_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>';

/* MapLibre order: [lng, lat] — covers Cambodia so real GPS outside central Phnom Penh still pans smoothly */
const MAP_CENTER: [number, number] = [104.92, 11.5564];
export const MAP_BOUNDS: [[number, number], [number, number]] = [[102.2, 9.8], [107.7, 14.8]];
export const HOME_CAMERA = { center: MAP_CENTER, zoom: 14.2, pitch: 0, bearing: 0 };
export const NAVIGATION_ZOOM = 16.2;

/* Radar uses [lat, lng] bounds and [lng, lat] image corners covering Greater Phnom Penh. */
export const RADAR_BOUNDS: [LatLng, LatLng] = [[11.44, 104.80], [11.68, 105.00]];
export const RADAR_COORDS: [[number, number], [number, number], [number, number], [number, number]] = [
  [104.80, 11.68],
  [105.00, 11.68],
  [105.00, 11.44],
  [104.80, 11.44],
];
export const RADAR_OPACITY = [0.34, 0.42, 0.50, 0.58, 0.66];

export const LIVE_WEATHER: {
  windSpeedKmh: number;
  windDirDeg: number;
  cloudCoverPct: number;
  stepsMmPerHr: number[];
} = {
  windSpeedKmh: 9,
  windDirDeg: 210,
  cloudCoverPct: 45,
  stepsMmPerHr: [0, 0, 0, 0, 0],
};

export function setLiveWeather(next: {
  windSpeedKmh?: number;
  windDirDeg?: number;
  cloudCoverPct?: number;
  stepsMmPerHr?: number[];
}): void {
  if (typeof next.windSpeedKmh === 'number' && Number.isFinite(next.windSpeedKmh)) {
    LIVE_WEATHER.windSpeedKmh = next.windSpeedKmh;
  }
  if (typeof next.windDirDeg === 'number' && Number.isFinite(next.windDirDeg)) {
    LIVE_WEATHER.windDirDeg = next.windDirDeg;
  }
  if (typeof next.cloudCoverPct === 'number' && Number.isFinite(next.cloudCoverPct)) {
    LIVE_WEATHER.cloudCoverPct = next.cloudCoverPct;
  }
  if (Array.isArray(next.stepsMmPerHr) && next.stepsMmPerHr.length) {
    LIVE_WEATHER.stepsMmPerHr = next.stepsMmPerHr;
  }
}

export const emptyFeatureCollection = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

export function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2'));
  } catch {
    return false;
  }
}
