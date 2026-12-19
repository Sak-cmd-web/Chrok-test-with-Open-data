import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { FloodSpot, LatLng } from '../../types';
import { type Level } from '../floodRisk';
import { labelAnchorId } from './anchor';
import { emptyFeatureCollection } from './constants';

/**
 * Street-corridor orientations (in degrees clockwise from north) for Phnom Penh's
 * known flood hotspots, so floodwater pools along the actual avenues & cross-streets
 * rather than as artificial circles.
 */
const STREET_CORRIDORS: { lat: number; lng: number; mainBear: number; crossBear: number }[] = [
  { lat: 11.5665, lng: 104.9055, mainBear: 88, crossBear: 178 },  // Phsar Depo (St. 182 x Kampuchea Krom)
  { lat: 11.5600, lng: 104.9120, mainBear: 92, crossBear: 2 },    // Olympic Stadium St.
  { lat: 11.5560, lng: 104.9200, mainBear: 176, crossBear: 86 },  // St. 63 x Sihanouk Blvd
  { lat: 11.5680, lng: 104.9120, mainBear: 90, crossBear: 178 },  // St. 182 (Depo market)
  { lat: 11.5490, lng: 104.9120, mainBear: 96, crossBear: 6 },    // Mao Tse Toung x St. 155
  { lat: 11.5425, lng: 104.9150, mainBear: 175, crossBear: 85 },  // Tuol Tompoung
];

const EARTH_R = 6378137;

function offsetPoint([lat, lng]: LatLng, northM: number, eastM: number): [number, number] {
  const latRad = (lat * Math.PI) / 180;
  const dLat = (northM / EARTH_R) * (180 / Math.PI);
  const dLng = (eastM / (EARTH_R * Math.cos(latRad))) * (180 / Math.PI);
  return [lng + dLng, lat + dLat];
}

/**
 * Builds an elongated, street-following water corridor polygon along a given bearing,
 * with subtle organic shoreline undulation so it reads as pooled street water.
 */
function corridorPolygon(
  center: LatLng,
  bearingDeg: number,
  halfLenM: number,
  halfWidthM: number,
  seed: number,
): [number, number][] {
  const rad = (bearingDeg * Math.PI) / 180;
  const sinB = Math.sin(rad);
  const cosB = Math.cos(rad);
  const steps = 28;
  const coords: [number, number][] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = (2 * Math.PI * i) / steps;
    // Superellipse (stadium/street-channel shape) + gentle organic shoreline ripple
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    const ripple = 1 + 0.08 * Math.sin(3 * t + seed) + 0.05 * Math.cos(5 * t - seed * 0.7);
    const along = Math.sign(cosT) * Math.pow(Math.abs(cosT), 0.65) * halfLenM * ripple;
    const across = Math.sign(sinT) * Math.pow(Math.abs(sinT), 0.78) * halfWidthM * ripple;

    const north = along * cosB - across * sinB;
    const east = along * sinB + across * cosB;
    coords.push(offsetPoint(center, north, east));
  }
  return coords;
}

/** Flood colour shifts green (safe) -> yellow/amber (watch) -> red (avoid/exhaust danger) as depth rises. */
function waterColorForDepth(depth: number): { outer: string; core: string; crest: string } {
  if (depth >= 35) {
    return { outer: '#EF4444', core: '#B91C1C', crest: '#FCA5A5' };
  }
  if (depth >= 25) {
    return { outer: '#F87171', core: '#DC2626', crest: '#FECACA' };
  }
  if (depth >= 10) {
    return { outer: '#FBBF24', core: '#D97706', crest: '#FDE68A' };
  }
  return { outer: '#34D399', core: '#16A34A', crest: '#A7F3D0' };
}

function bearingsForSpot(spot: FloodSpot, index: number): { mainBear: number; crossBear: number } {
  for (const c of STREET_CORRIDORS) {
    if (Math.hypot(spot.p[0] - c.lat, spot.p[1] - c.lng) < 0.0025) {
      return { mainBear: c.mainBear, crossBear: c.crossBear };
    }
  }
  // Default to Phnom Penh's street grid with slight per-spot variation
  const mainBear = (index % 2 === 0 ? 88 : 176) + ((index * 7) % 9) - 4;
  return { mainBear, crossBear: (mainBear + 90) % 180 };
}

const EMPTY_FC: GeoJSON.FeatureCollection = emptyFeatureCollection();
const RIPPLE_STEPS = 24;
const RIPPLE_OPACITIES = Array.from({ length: RIPPLE_STEPS }, (_, i) => 0.24 + 0.16 * Math.sin((i / RIPPLE_STEPS) * Math.PI * 2));

interface FloodMapState {
  visible?: boolean;
  dataKey?: string;
  hasRipples: boolean;
  polygonCache: Map<string, [number, number][]>;
}

const floodStateByMap = new WeakMap<MapLibreMap, FloodMapState>();

let rippleTimer: number | null = null;
let rippleMap: MapLibreMap | null = null;
let rippleWantedMap: MapLibreMap | null = null;
let ripplePhase = 0;
let visibilityBound = false;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function clearRippleTimer(): void {
  if (rippleTimer !== null) {
    window.clearInterval(rippleTimer);
    rippleTimer = null;
  }
  rippleMap = null;
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    clearRippleTimer();
  } else if (rippleWantedMap) {
    startRippleTimer(rippleWantedMap);
  }
}

function bindVisibilityListener(): void {
  if (visibilityBound || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', onVisibilityChange);
  visibilityBound = true;
}

function unbindVisibilityListener(): void {
  if (!visibilityBound || typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', onVisibilityChange);
  visibilityBound = false;
}

function startRippleTimer(map: MapLibreMap): void {
  if (rippleTimer !== null && rippleMap === map) return;
  clearRippleTimer();
  if (prefersReducedMotion()) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  rippleMap = map;
  rippleTimer = window.setInterval(() => {
    if (rippleMap !== map || (typeof document !== 'undefined' && document.hidden)) return;
    try {
      if (!map.getLayer('chrok-flood-ripple')) return;
      ripplePhase = (ripplePhase + 1) % RIPPLE_STEPS;
      map.setPaintProperty('chrok-flood-ripple', 'line-opacity', RIPPLE_OPACITIES[ripplePhase]);
    } catch {
      /* map may be destroyed or mid-style swap */
    }
  }, 160);
}

export function stopRippleAnimation(): void {
  rippleWantedMap = null;
  clearRippleTimer();
  unbindVisibilityListener();
}

function startRippleAnimation(map: MapLibreMap): void {
  if (prefersReducedMotion()) return;
  rippleWantedMap = map;
  bindVisibilityListener();
  startRippleTimer(map);
}

export function ensureFloodLayers(map: MapLibreMap): void {
  const hadFlood = Boolean(map.getSource('chrok-flood'));
  const hadRipples = Boolean(map.getSource('chrok-flood-ripples'));
  if (!hadFlood) map.addSource('chrok-flood', { type: 'geojson', data: EMPTY_FC });
  if (!hadRipples) map.addSource('chrok-flood-ripples', { type: 'geojson', data: EMPTY_FC });
  if (!hadFlood || !hadRipples) {
    const existing = floodStateByMap.get(map);
    if (existing) {
      existing.dataKey = undefined;
      existing.visible = undefined;
      existing.hasRipples = false;
    }
  }

  const needFill = !map.getLayer('chrok-flood-fill');
  const needLine = !map.getLayer('chrok-flood-line');
  const needRipple = !map.getLayer('chrok-flood-ripple');
  if (!needFill && !needLine && !needRipple) return;

  const before = labelAnchorId(map);

  if (needFill) {
    map.addLayer(
      {
        id: 'chrok-flood-fill',
        type: 'fill',
        source: 'chrok-flood',
        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': ['get', 'fillOpacity'],
          'fill-antialias': true,
        },
      },
      before,
    );
  }
  if (needLine) {
    map.addLayer(
      {
        id: 'chrok-flood-line',
        type: 'line',
        source: 'chrok-flood',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'edgeColor'],
          'line-width': ['get', 'lineWidth'],
          'line-opacity': ['get', 'lineOpacity'],
        },
      },
      before,
    );
  }
  if (needRipple) {
    map.addLayer(
      {
        id: 'chrok-flood-ripple',
        type: 'line',
        source: 'chrok-flood-ripples',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'crest'],
          'line-width': 1.4,
          'line-dasharray': [2.5, 4.5],
          'line-opacity': 0.34,
        },
      },
      before,
    );
  }
}

interface FloodUpdate {
  show: boolean;
  colors: Record<Level, string>;
  spots: FloodSpot[];
  step: number;
  selectedIndex: number;
}

const FLOOD_LAYER_IDS = ['chrok-flood-fill', 'chrok-flood-line', 'chrok-flood-ripple'] as const;

function getOrCreateFloodState(map: MapLibreMap): FloodMapState {
  let state = floodStateByMap.get(map);
  if (!state) {
    state = { hasRipples: false, polygonCache: new Map() };
    floodStateByMap.set(map, state);
  }
  return state;
}

function cachedCorridor(
  cache: Map<string, [number, number][]>,
  center: LatLng,
  bearingDeg: number,
  halfLenM: number,
  halfWidthM: number,
  seed: number,
): [number, number][] {
  const key = `${center[0]},${center[1]},${bearingDeg},${halfLenM},${halfWidthM},${seed}`;
  let ring = cache.get(key);
  if (!ring) {
    if (cache.size > 200) cache.clear();
    ring = corridorPolygon(center, bearingDeg, halfLenM, halfWidthM, seed);
    cache.set(key, ring);
  }
  return ring;
}

function setFloodLayerVisibility(map: MapLibreMap, visible: boolean): void {
  const visibility = visible ? 'visible' : 'none';
  for (let i = 0; i < FLOOD_LAYER_IDS.length; i += 1) {
    const id = FLOOD_LAYER_IDS[i];
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility);
  }
}

export function updateFlood(map: MapLibreMap, { show, spots, step, selectedIndex }: FloodUpdate): void {
  const source = map.getSource('chrok-flood') as GeoJSONSource | undefined;
  const rippleSource = map.getSource('chrok-flood-ripples') as GeoJSONSource | undefined;
  if (!source) return;

  const state = getOrCreateFloodState(map);

  if (!show) {
    if (rippleWantedMap === map) stopRippleAnimation();
    if (state.visible === false && map.getLayer('chrok-flood-fill')) return;
    setFloodLayerVisibility(map, false);
    state.visible = false;
    return;
  }

  let spotsKey = `${step}:`;
  for (let i = 0; i < spots.length; i += 1) {
    const spot = spots[i];
    spotsKey += `${spot.p[0]},${spot.p[1]},${spot.d[step] ?? 0};`;
  }
  const dataKey = `${spotsKey}|${selectedIndex}`;

  if (state.dataKey !== dataKey) {
    const features: GeoJSON.Feature[] = [];
    const ripples: GeoJSON.Feature[] = [];

    for (let index = 0; index < spots.length; index += 1) {
      const spot = spots[index];
      const depth = spot.d[step] ?? 0;
      const selected = selectedIndex === index;
      const { mainBear, crossBear } = bearingsForSpot(spot, index);
      const { outer, core, crest } = waterColorForDepth(depth);

      // Street-corridor footprint expands dramatically from Now (0 cm, compact green)
      // through +15m (green) -> +30m (yellow) -> +45m (red) -> +60m (largest deep red).
      const effectiveDepth = Math.max(depth, step === 0 ? 0 : step * 8);
      const mainLen = 50 + effectiveDepth * 9.5;
      const mainWid = 16 + effectiveDepth * 2.2;
      const crossLen = 36 + effectiveDepth * 6.2;
      const crossWid = 14 + effectiveDepth * 1.6;

      const baseOpacity = depth <= 0 ? 0.18 : Math.min(0.48, 0.22 + depth * 0.006);
      const coreOpacity = depth <= 0 ? 0.24 : Math.min(0.72, 0.34 + depth * 0.009);

      // Outer street-following flood pool (main boulevard + cross street)
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [cachedCorridor(state.polygonCache, spot.p, mainBear, mainLen, mainWid, index * 1.7)],
        },
        properties: {
          color: outer,
          edgeColor: selected ? crest : outer,
          fillOpacity: selected ? Math.min(0.58, baseOpacity + 0.14) : baseOpacity,
          lineWidth: selected ? 2.6 : 1.2,
          lineOpacity: selected ? 0.95 : 0.55,
        },
      });
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [cachedCorridor(state.polygonCache, spot.p, crossBear, crossLen, crossWid, index * 2.3 + 1)],
        },
        properties: {
          color: outer,
          edgeColor: outer,
          fillOpacity: selected ? Math.min(0.54, baseOpacity + 0.12) : baseOpacity * 0.92,
          lineWidth: 1,
          lineOpacity: 0.45,
        },
      });

      // Deeper central road channel (darker water = deeper water)
      if (depth >= 6) {
        features.push({
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [cachedCorridor(state.polygonCache, spot.p, mainBear, mainLen * 0.66, mainWid * 0.54, index * 3.1)],
          },
          properties: {
            color: core,
            edgeColor: crest,
            fillOpacity: selected ? Math.min(0.78, coreOpacity + 0.1) : coreOpacity,
            lineWidth: 0.8,
            lineOpacity: 0.42,
          },
        });

        // Subtle animated surface shimmer line along the center of the flooded street
        const rad = (mainBear * Math.PI) / 180;
        const dx = Math.sin(rad) * (mainLen * 0.6);
        const dy = Math.cos(rad) * (mainLen * 0.6);
        ripples.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              offsetPoint(spot.p, -dy, -dx),
              offsetPoint(spot.p, 0, 0),
              offsetPoint(spot.p, dy, dx),
            ],
          },
          properties: { crest },
        });
      }
    }

    source.setData({ type: 'FeatureCollection', features });
    rippleSource?.setData({ type: 'FeatureCollection', features: ripples });
    state.dataKey = dataKey;
    state.hasRipples = ripples.length > 0;
  }

  if (state.visible !== true) {
    setFloodLayerVisibility(map, true);
    state.visible = true;
  }

  if (state.hasRipples) {
    startRippleAnimation(map);
  } else if (rippleWantedMap === map) {
    stopRippleAnimation();
  }
}
