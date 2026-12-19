import type { LatLng, PathData, Position } from '../types';

/** Planar approximations good enough for city-scale distances in Phnom Penh. */
const M_PER_DEG_LNG = 109080;
const M_PER_DEG_LAT = 110600;

export const distanceMeters = ([latA, lngA]: LatLng, [latB, lngB]: LatLng): number =>
  Math.hypot((lngB - lngA) * M_PER_DEG_LNG, (latB - latA) * M_PER_DEG_LAT);

export function pathLengthKm(path: LatLng[]): number {
  let meters = 0;
  for (let i = 1; i < path.length; i += 1) meters += distanceMeters(path[i - 1], path[i]);
  return meters / 1000;
}

function segmentDistance(point: LatLng, a: LatLng, b: LatLng): number {
  const ax = a[1] * M_PER_DEG_LNG;
  const ay = a[0] * M_PER_DEG_LAT;
  const dx = b[1] * M_PER_DEG_LNG - ax;
  const dy = b[0] * M_PER_DEG_LAT - ay;
  const px = point[1] * M_PER_DEG_LNG;
  const py = point[0] * M_PER_DEG_LAT;
  const lengthSq = dx * dx + dy * dy;
  let ratio = lengthSq ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
  ratio = Math.max(0, Math.min(1, ratio));
  return Math.hypot(px - ax - ratio * dx, py - ay - ratio * dy);
}

export function distanceToPathMeters(point: LatLng, path: LatLng[]): number {
  let best = 1e9;
  for (let i = 1; i < path.length; i += 1) best = Math.min(best, segmentDistance(point, path[i - 1], path[i]));
  return best;
}

/** A path with cumulative distances, used to move the simulated rider along it. */
export function pathOf(coordinates: LatLng[]): PathData {
  const pts = coordinates.map(([lat, lng]) => ({ lat, lng }));
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) {
    cum.push(cum[i - 1] + distanceMeters([pts[i - 1].lat, pts[i - 1].lng], [pts[i].lat, pts[i].lng]));
  }
  return { pts, cum, total: cum[cum.length - 1] };
}

export function alongPath(path: PathData, progress: number): Position {
  if (!path.pts.length) return { lat: 0, lng: 0, bear: 0 };
  if (path.pts.length === 1) return { lat: path.pts[0].lat, lng: path.pts[0].lng, bear: 0 };
  const clamped = Math.max(0, Math.min(1, progress));
  const distance = (path.total || 0) * clamped;
  let i = 1;
  while (i < path.cum.length - 1 && path.cum[i] < distance) i += 1;
  const a = path.pts[i - 1];
  const b = path.pts[i] || a;
  const span = path.cum[i] - path.cum[i - 1] || 1;
  const k = Math.max(0, Math.min(1, (distance - path.cum[i - 1]) / span));
  const bearing = (Math.atan2((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 180) / Math.PI;
  return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k, bear: (bearing + 360) % 360 };
}

export function routeMidpoint(coordinates: LatLng[]): LatLng {
  if (!coordinates.length) return [0, 0];
  if (coordinates.length === 1) return [coordinates[0][0], coordinates[0][1]];
  const path = pathOf(coordinates);
  const half = path.total / 2;
  let i = 1;
  while (i < path.cum.length - 1 && path.cum[i] < half) i += 1;
  const span = path.cum[i] - path.cum[i - 1] || 1;
  const k = Math.max(0, Math.min(1, (half - path.cum[i - 1]) / span));
  const a = path.pts[i - 1];
  const b = path.pts[i] || a;
  return [a.lat + (b.lat - a.lat) * k, a.lng + (b.lng - a.lng) * k];
}

export type ManeuverKind = 'straight' | 'left' | 'right' | 'slleft' | 'slright' | 'uturn' | 'arrive';

export interface RouteManeuver {
  progress: number;
  distMeters: number;
  kind: ManeuverKind;
}

function bearingDeg(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.atan2((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat);
  return ((rad * 180) / Math.PI + 360) % 360;
}

/**
 * Extracts real turn-by-turn maneuvers directly from route polyline geometry
 * so navigation instructions match the actual road path instead of static text.
 */
export function extractManeuvers(path: PathData): RouteManeuver[] {
  const { pts, cum, total } = path;
  if (pts.length < 2 || total <= 0) {
    return [{ progress: 1, distMeters: Math.max(0, total), kind: 'arrive' }];
  }

  const maneuvers: RouteManeuver[] = [];
  let lastDist = -1e9;
  const MIN_GAP_M = 45;
  const EDGE_MARGIN_M = 35;

  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = cum[i];
    if (d < EDGE_MARGIN_M || total - d < EDGE_MARGIN_M) continue;
    if (d - lastDist < MIN_GAP_M) continue;

    /* Look ~25m behind and ~25m ahead to smooth tiny polyline jitters. */
    let prev = i - 1;
    while (prev > 0 && d - cum[prev] < 25) prev -= 1;
    let next = i + 1;
    while (next < pts.length - 1 && cum[next] - d < 25) next += 1;

    const inBear = bearingDeg(pts[prev], pts[i]);
    const outBear = bearingDeg(pts[i], pts[next]);
    const turn = ((outBear - inBear + 540) % 360) - 180;
    const absTurn = Math.abs(turn);

    if (absTurn < 32) continue;

    let kind: ManeuverKind;
    if (absTurn >= 140) kind = 'uturn';
    else if (absTurn >= 58) kind = turn > 0 ? 'right' : 'left';
    else kind = turn > 0 ? 'slright' : 'slleft';

    maneuvers.push({ progress: d / total, distMeters: d, kind });
    lastDist = d;
  }

  maneuvers.push({ progress: 1, distMeters: total, kind: 'arrive' });
  return maneuvers;
}
