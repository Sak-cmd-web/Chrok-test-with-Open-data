import type { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { HOME, LIVE_HEADING } from '../../data/places';
import type { AppState, LatLng, NavRuntime, PathData, Position } from '../../types';
import { alongPath, distanceMeters } from '../geometry';
import { NAVIGATION_ZOOM } from './constants';

const INITIAL_CAMERA_MS = 900;
const RECENTER_CAMERA_MS = 500;
const HEADING_LOOKAHEAD_METERS = 18;
const ARRIVAL_RADIUS_METERS = 35;

export interface Rider {
  marker: Marker | null;
  latLng: LatLng | null;
}

interface SimOptions {
  getState: () => AppState;
  getNav: () => NavRuntime;
  getMap: () => MapLibreMap | null;
  rider: Rider;
  onProgress: () => void;
}

/** Projects a real GPS coordinate continuously onto route segments, returning progress + closest road point. */
function projectPointOnPath(
  path: PathData,
  pos: LatLng,
): { progress: number; lat: number; lng: number; distM: number } {
  const { pts, cum, total } = path;
  if (pts.length < 2 || total <= 0) {
    return { progress: 0, lat: pos[0], lng: pos[1], distM: Infinity };
  }
  const cosLat = Math.cos((pos[0] * Math.PI) / 180);
  const px = pos[1] * cosLat;
  const py = pos[0];
  let bestDistSq = Infinity;
  let bestMeters = 0;
  let bestLat = pos[0];
  let bestLng = pos[1];

  for (let i = 1; i < pts.length; i += 1) {
    const ax = pts[i - 1].lng * cosLat;
    const ay = pts[i - 1].lat;
    const bx = pts[i].lng * cosLat;
    const by = pts[i].lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const projX = ax + dx * t;
    const projY = ay + dy * t;
    const distSq = (px - projX) * (px - projX) + (py - projY) * (py - projY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestMeters = cum[i - 1] + (cum[i] - cum[i - 1]) * t;
      bestLat = pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t;
      bestLng = pts[i - 1].lng + (pts[i].lng - pts[i - 1].lng) * t;
    }
  }
  const distM = Math.sqrt(bestDistSq) * 111_132;
  return {
    progress: Math.max(0, Math.min(1, bestMeters / total)),
    lat: bestLat,
    lng: bestLng,
    distM,
  };
}

/**
 * Tracks the user's real live GPS location during navigation with motorcycle-grade
 * stabilization: route map-matching, speed-gated GPS course vs damped compass heading,
 * angular rate limiting (zero camera shaking), and stationary jitter suppression.
 */
export function createNavigationSim({ getState, getNav, getMap, rider, onProgress }: SimOptions) {
  let lastFrame = 0;
  let lastReport = 0;
  let cameraLockUntil = 0;
  let following = false;
  let cameraHeading: number | null = null;
  let arrowHeading: number | null = null;
  let arrowDeg: number | null = null;
  let smoothLat: number | null = null;
  let smoothLng: number | null = null;
  let navZoom = NAVIGATION_ZOOM;
  let userZoomUntil = 0;
  let multiTouchActive = false;

  // Cached per-GPS-fix route projection & heading to skip path scans when stationary.
  let cachedPath: PathData | null = null;
  let cachedRawLat = NaN;
  let cachedRawLng = NaN;
  let cachedProj = { progress: 0, lat: 0, lng: 0, distM: Infinity };
  let cachedRoadBear = 0;
  let cachedDistToDest = Infinity;

  // Cached DOM references & last applied values to avoid redundant DOM / MapLibre writes.
  let cachedArrowMarker: Marker | null = null;
  let cachedArrowEl: HTMLElement | null = null;
  let lastMarkerLat = NaN;
  let lastMarkerLng = NaN;
  let lastArrowTransform = '';

  // Previous tick inputs for stationary convergence detection.
  let prevGpsDeg: number | null = null;
  let prevCompassDeg: number | null = null;
  let prevSpeedMps = NaN;
  let prevFollow: boolean | null = null;
  let prevMapBearing = NaN;
  let prevGpsFresh: boolean | null = null;

  function dampAngle(
    current: number | null,
    target: number,
    delta: number,
    deadbandDeg: number,
    rate: number,
    maxDegPerSec: number,
  ): number {
    if (current === null) return target;
    const turn = ((target - current + 540) % 360) - 180;
    if (Math.abs(turn) < deadbandDeg) return current;
    const maxStep = maxDegPerSec * delta;
    const step = Math.max(-maxStep, Math.min(maxStep, turn * (1 - Math.exp(-delta * rate))));
    return (current + step + 360) % 360;
  }

  function headingAhead(progress: number): number {
    const nav = getNav();
    if (!nav.path) return cameraHeading ?? 0;
    const current = alongPath(nav.path, progress);
    const lookahead = Math.min(1, progress + HEADING_LOOKAHEAD_METERS / Math.max(nav.path.total, 1));
    const ahead = alongPath(nav.path, lookahead);
    if (ahead.lat === current.lat && ahead.lng === current.lng) return current.bear;
    const bearing =
      (Math.atan2(
        (ahead.lng - current.lng) * Math.cos((current.lat * Math.PI) / 180),
        ahead.lat - current.lat,
      ) *
        180) /
      Math.PI;
    return (bearing + 360) % 360;
  }

  function setRiderPosition(position: Position, worldBearing: number, mapBearing: number): void {
    rider.latLng = [position.lat, position.lng];
    const marker = rider.marker;
    if (!marker) return;
    if (position.lat !== lastMarkerLat || position.lng !== lastMarkerLng) {
      marker.setLngLat([position.lng, position.lat]);
      lastMarkerLat = position.lat;
      lastMarkerLng = position.lng;
    }
    const targetScreen = ((worldBearing - mapBearing) % 360 + 360) % 360;
    if (arrowDeg === null) {
      arrowDeg = targetScreen;
    } else {
      const shortest = ((((targetScreen - arrowDeg) % 360) + 540) % 360) - 180;
      arrowDeg += shortest;
    }
    if (marker !== cachedArrowMarker || !cachedArrowEl?.isConnected) {
      cachedArrowMarker = marker;
      cachedArrowEl = marker.getElement()?.querySelector<HTMLElement>('.me-arrow-wrap') ?? null;
      lastArrowTransform = '';
    }
    if (cachedArrowEl) {
      const nextTransform = `rotate(${arrowDeg.toFixed(2)}deg)`;
      if (nextTransform !== lastArrowTransform) {
        cachedArrowEl.style.transform = nextTransform;
        lastArrowTransform = nextTransform;
      }
    }
  }

  function tick(timestamp: number): boolean {
    const delta = Math.min(0.05, (timestamp - lastFrame) / 1000 || 0.016);
    lastFrame = timestamp;
    const state = getState();
    const nav = getNav();
    const map = getMap();
    if (state.view !== 'nav' || !nav.path || !map) return false;

    const rawLat = HOME[0];
    const rawLng = HOME[1];
    const posChanged = nav.path !== cachedPath || rawLat !== cachedRawLat || rawLng !== cachedRawLng;
    if (posChanged) {
      cachedPath = nav.path;
      cachedRawLat = rawLat;
      cachedRawLng = rawLng;
      cachedProj = projectPointOnPath(nav.path, [rawLat, rawLng]);
      cachedRoadBear = headingAhead(cachedProj.progress);
      const destPt = nav.path.pts[nav.path.pts.length - 1];
      cachedDistToDest = destPt ? distanceMeters([rawLat, rawLng], [destPt.lat, destPt.lng]) : Infinity;
    }

    const proj = cachedProj;
    if (!nav.arrived) nav.progress = proj.progress;

    // Map-match rider position softly onto the road when within 28m of the active route
    const targetLat = proj.distM <= 28 ? rawLat * 0.4 + proj.lat * 0.6 : rawLat;
    const targetLng = proj.distM <= 28 ? rawLng * 0.4 + proj.lng * 0.6 : rawLng;

    if (smoothLat === null || smoothLng === null) {
      smoothLat = targetLat;
      smoothLng = targetLng;
    } else {
      const alpha = 1 - Math.exp(-delta * 6.5);
      smoothLat += (targetLat - smoothLat) * alpha;
      smoothLng += (targetLng - smoothLng) * alpha;
    }

    const roadBear = cachedRoadBear;
    const gpsFresh = LIVE_HEADING.gpsDeg !== null && timestamp - LIVE_HEADING.gpsUpdatedAt < 5500;
    const moving = LIVE_HEADING.speedMps >= 1.5 || gpsFresh;

    let targetCameraBear: number;
    let targetArrowBear: number;

    if (moving && LIVE_HEADING.gpsDeg !== null) {
      // Blend GPS course gently with road direction when aligned within 35° for silky cornering
      const roadDiff = ((roadBear - LIVE_HEADING.gpsDeg + 540) % 360) - 180;
      const blended =
        proj.distM <= 25 && Math.abs(roadDiff) < 35
          ? (LIVE_HEADING.gpsDeg + roadDiff * 0.35 + 360) % 360
          : LIVE_HEADING.gpsDeg;
      targetCameraBear = blended;
      targetArrowBear = blended;
    } else if (LIVE_HEADING.compassDeg !== null) {
      // Stopped at a red light or walking: arrow tracks compass smoothly, camera stays calm unless > 22° turn
      targetArrowBear = LIVE_HEADING.compassDeg;
      if (cameraHeading === null) {
        targetCameraBear = LIVE_HEADING.compassDeg;
      } else {
        const turnDelta = Math.abs(((LIVE_HEADING.compassDeg - cameraHeading + 540) % 360) - 180);
        targetCameraBear = turnDelta > 22 ? LIVE_HEADING.compassDeg : cameraHeading;
      }
    } else {
      targetCameraBear = roadBear;
      targetArrowBear = roadBear;
    }

    cameraHeading = dampAngle(cameraHeading, targetCameraBear, delta, 2.0, 3.2, 65);
    arrowHeading = dampAngle(arrowHeading, targetArrowBear, delta, 2.0, 4.0, 90);

    const mapBearing = map.getBearing();
    const position: Position = { lat: smoothLat, lng: smoothLng, bear: arrowHeading };
    setRiderPosition(position, arrowHeading, mapBearing);

    const zooming = multiTouchActive || timestamp < userZoomUntil || map.isZooming();
    let movedCamera = false;
    if (zooming) {
      navZoom = map.getZoom();
    } else if (state.follow && !following) {
      following = true;
      cameraLockUntil = timestamp + RECENTER_CAMERA_MS;
      movedCamera = true;
      map.easeTo({
        center: [position.lng, position.lat],
        zoom: navZoom,
        pitch: 60,
        bearing: cameraHeading,
        duration: RECENTER_CAMERA_MS,
        essential: true,
      });
    } else if (!state.follow) {
      following = false;
      navZoom = map.getZoom();
    } else if (timestamp >= cameraLockUntil) {
      const curCenter = map.getCenter();
      const bearingDiff = Math.abs((((cameraHeading - mapBearing) + 540) % 360) - 180);
      const needsMove =
        Math.abs(curCenter.lat - position.lat) > 2e-6 ||
        Math.abs(curCenter.lng - position.lng) > 2e-6 ||
        bearingDiff > 0.45 ||
        Math.abs(map.getPitch() - 60) > 0.6 ||
        Math.abs(map.getZoom() - navZoom) > 0.02;
      if (needsMove) {
        movedCamera = true;
        map.jumpTo({
          center: [position.lng, position.lat],
          zoom: navZoom,
          pitch: 60,
          bearing: cameraHeading,
        });
      }
    }

    if (timestamp - lastReport > 250) {
      onProgress();
      lastReport = timestamp;
    }

    if (cachedDistToDest <= ARRIVAL_RADIUS_METERS && !nav.arrived) {
      nav.progress = 1;
      nav.arrived = true;
      onProgress();
    }

    const inputsChanged =
      posChanged ||
      LIVE_HEADING.gpsDeg !== prevGpsDeg ||
      LIVE_HEADING.compassDeg !== prevCompassDeg ||
      LIVE_HEADING.speedMps !== prevSpeedMps ||
      state.follow !== prevFollow ||
      mapBearing !== prevMapBearing ||
      gpsFresh !== prevGpsFresh;

    prevGpsDeg = LIVE_HEADING.gpsDeg;
    prevCompassDeg = LIVE_HEADING.compassDeg;
    prevSpeedMps = LIVE_HEADING.speedMps;
    prevFollow = state.follow;
    prevMapBearing = mapBearing;
    prevGpsFresh = gpsFresh;

    const camTurn = Math.abs((((targetCameraBear - cameraHeading) + 540) % 360) - 180);
    const arrowTurn = Math.abs((((targetArrowBear - arrowHeading) + 540) % 360) - 180);
    const converging =
      Math.abs(targetLat - smoothLat) > 1e-6 ||
      Math.abs(targetLng - smoothLng) > 1e-6 ||
      camTurn > 2.0 ||
      arrowTurn > 2.0;

    return inputsChanged || converging || zooming || movedCamera || timestamp < cameraLockUntil;
  }

  /** 3D rider view centered on the user's real live GPS location. */
  function begin(): void {
    const map = getMap();
    const nav = getNav();
    if (!map || !nav.path) return;
    smoothLat = HOME[0];
    smoothLng = HOME[1];
    cachedPath = null;
    cachedRawLat = NaN;
    cachedRawLng = NaN;
    lastMarkerLat = NaN;
    lastMarkerLng = NaN;
    lastArrowTransform = '';
    cachedArrowMarker = null;
    cachedArrowEl = null;
    const proj = projectPointOnPath(nav.path, HOME);
    nav.progress = proj.progress;
    nav.arrived = false;
    lastFrame = 0;
    arrowDeg = null;
    userZoomUntil = 0;
    multiTouchActive = false;
    navZoom = Math.max(map.getZoom(), NAVIGATION_ZOOM);
    const initialBear = LIVE_HEADING.gpsDeg ?? LIVE_HEADING.compassDeg ?? headingAhead(nav.progress);
    cameraHeading = initialBear;
    arrowHeading = initialBear;
    following = true;
    cameraLockUntil = performance.now() + INITIAL_CAMERA_MS;
    const start: Position = { lat: HOME[0], lng: HOME[1], bear: initialBear };
    setRiderPosition(start, initialBear, map.getBearing());
    map.easeTo({
      center: [start.lng, start.lat],
      zoom: navZoom,
      pitch: 60,
      bearing: initialBear,
      duration: INITIAL_CAMERA_MS,
      essential: true,
    });
  }

  function notifyUserZoom(durationMs = 450): void {
    userZoomUntil = Math.max(userZoomUntil, performance.now() + durationMs);
    const map = getMap();
    if (map) navZoom = map.getZoom();
  }

  function setMultiTouch(active: boolean): void {
    multiTouchActive = active;
    if (!active) userZoomUntil = Math.max(userZoomUntil, performance.now() + 250);
    const map = getMap();
    if (map) navZoom = map.getZoom();
  }

  function syncZoom(): void {
    const map = getMap();
    if (map) navZoom = map.getZoom();
  }

  return { begin, tick, notifyUserZoom, setMultiTouch, syncZoom };
}
