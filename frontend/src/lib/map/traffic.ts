import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { fetchTrafficSegments, type RemoteTrafficSegment } from '../../services/apiClient';
import { labelAnchorId } from './anchor';

const LIVE_SOURCE = 'chrok-live-traffic';
const LIVE_LAYER = 'chrok-live-traffic-flow';
const LIVE_REFRESH_MS = 15_000;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const liveCache = new Map<number, { ts: number; sig: string; data: GeoJSON.FeatureCollection }>();

interface TrafficMapState {
  visible?: boolean;
  step?: number;
  liveData?: GeoJSON.FeatureCollection;
}

const trafficStateByMap = new WeakMap<MapLibreMap, TrafficMapState>();

let liveTrafficTimer: number | null = null;
let liveTrafficCtx: { map: MapLibreMap; step: number } | null = null;
let liveTrafficSeq = 0;
let trafficVisBound = false;

function getTrafficState(map: MapLibreMap): TrafficMapState {
  let state = trafficStateByMap.get(map);
  if (!state) {
    state = {};
    trafficStateByMap.set(map, state);
  }
  return state;
}

function segmentsSignature(segs: RemoteTrafficSegment[]): string {
  let sig = `${segs.length}:`;
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    sig += `${s.congestion},${s.est_speed_kmh};`;
  }
  return sig;
}

function segmentsToGeoJson(segs: RemoteTrafficSegment[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: segs.map((s) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [s.start, s.end] },
      properties: { color: s.color || '#22C55E', congestion: s.congestion, name: s.name, speed: s.est_speed_kmh },
    })),
  };
}

function syncLiveTraffic(map: MapLibreMap, step: number, force = false): void {
  const seq = ++liveTrafficSeq;
  const cached = liveCache.get(step);
  const now = Date.now();
  const state = getTrafficState(map);
  const apply = (fc: GeoJSON.FeatureCollection) => {
    if (state.liveData === fc) return;
    try {
      const src = map.getSource(LIVE_SOURCE) as GeoJSONSource | undefined;
      if (src) {
        src.setData(fc);
        state.liveData = fc;
      }
    } catch {
      /* map may have been destroyed */
    }
  };
  if (!force && cached && now - cached.ts < LIVE_REFRESH_MS) {
    apply(cached.data);
    return;
  }
  fetchTrafficSegments(step).then((segs) => {
    if (seq !== liveTrafficSeq || !liveTrafficCtx || liveTrafficCtx.map !== map) return;
    if (!segs?.length) return;
    const sig = segmentsSignature(segs);
    const prev = liveCache.get(step);
    if (prev && prev.sig === sig) {
      prev.ts = Date.now();
      apply(prev.data);
      return;
    }
    const fc = segmentsToGeoJson(segs);
    liveCache.set(step, { ts: Date.now(), sig, data: fc });
    apply(fc);
  });
}

function onTrafficVisibilityChange(): void {
  if (typeof document === 'undefined' || document.hidden || !liveTrafficCtx) return;
  syncLiveTraffic(liveTrafficCtx.map, liveTrafficCtx.step, false);
}

export function stopLiveTrafficPolling(): void {
  liveTrafficSeq += 1;
  liveTrafficCtx = null;
  if (liveTrafficTimer !== null) {
    window.clearInterval(liveTrafficTimer);
    liveTrafficTimer = null;
  }
  if (trafficVisBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onTrafficVisibilityChange);
    trafficVisBound = false;
  }
}

function setLiveTrafficPolling(map: MapLibreMap, step: number, active: boolean): void {
  if (!active) {
    stopLiveTrafficPolling();
    return;
  }
  liveTrafficCtx = { map, step };
  if (!trafficVisBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onTrafficVisibilityChange);
    trafficVisBound = true;
  }
  if (liveTrafficTimer === null) {
    liveTrafficTimer = window.setInterval(() => {
      if (!liveTrafficCtx) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      syncLiveTraffic(liveTrafficCtx.map, liveTrafficCtx.step, true);
    }, LIVE_REFRESH_MS);
  }
}

/*
 * Traffic is painted from OpenFreeMap's own OpenMapTiles transportation layer,
 * not from hand-drawn polylines. That keeps the overlay exactly on every mapped
 * road, including minor/service roads that only appear at neighborhood zooms.
 *
 * This is still a demo prediction, not live vehicle telemetry: road hierarchy
 * provides baseline demand, a stable OSM feature-id variation prevents every
 * segment of a class looking identical, and the forecast step models the storm
 * adding congestion over time.
 */
const BASE_SOURCE = 'openmaptiles';
const SOURCE_LAYER = 'transportation';
const CASING_LAYER = 'chrok-traffic-casing';
const FLOW_LAYER = 'chrok-traffic-flow';
const LEGACY_LAYER = 'chrok-traffic-line';
const LEGACY_SOURCE = 'chrok-traffic';

const ROAD_CLASSES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'minor',
  'service',
  'track',
  'street',
  'street_limited',
];

const VEHICLE_ROADS: FilterSpecification = [
  'all',
  ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
  ['match', ['get', 'class'], ROAD_CLASSES, true, false],
];

const STEP_BOOST = [0, 0.06, 0.12, 0.18, 0.25];

/** Estimated vehicle load in the 0–1 range. */
function loadExpression(stepValue: number): ExpressionSpecification {
  const step = Math.max(0, Math.min(4, Math.round(stepValue || 0)));
  return [
    'min',
    1,
    [
      '+',
      [
        'match',
        ['get', 'class'],
        'motorway',
        0.75,
        'trunk',
        0.82,
        'primary',
        0.7,
        'secondary',
        0.57,
        'tertiary',
        0.43,
        'minor',
        0.27,
        'street',
        0.27,
        'street_limited',
        0.23,
        'service',
        0.15,
        'track',
        0.08,
        0.2,
      ],
      /* OpenMapTiles keeps an OSM feature id where available. The modulo adds
         subtle, stable variation between corridors without shifting geometry. */
      ['*', 0.12, ['/', ['%', ['to-number', ['id'], 0], 11], 10]],
      STEP_BOOST[step],
    ],
  ];
}

function colorExpression(step: number): ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    loadExpression(step),
    0,
    '#86EFAC',
    0.44,
    '#86EFAC',
    0.58,
    '#FCD34D',
    0.72,
    '#FDBA74',
    0.85,
    '#F87171',
  ];
}

const COLOR_EXPRESSIONS: ExpressionSpecification[] = [0, 1, 2, 3, 4].map((s) => colorExpression(s));

const LIVE_COLOR: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'congestion'], 0.3],
  0.0,
  '#86EFAC',
  0.44,
  '#86EFAC',
  0.58,
  '#FCD34D',
  0.72,
  '#FDBA74',
  0.86,
  '#F87171',
];

/** Major corridors stay legible city-wide; local streets appear as users zoom in. */
const WIDTH: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    1.4,
    'primary',
    1.1,
    ['secondary', 'tertiary'],
    0.7,
    0,
  ],
  14,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    3.2,
    'primary',
    2.6,
    'secondary',
    2.0,
    'tertiary',
    1.6,
    ['minor', 'street', 'street_limited'],
    0.9,
    ['service', 'track'],
    0.5,
    0.7,
  ],
  18,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    5.6,
    'primary',
    4.6,
    'secondary',
    3.8,
    'tertiary',
    3.0,
    ['minor', 'street', 'street_limited'],
    2.0,
    ['service', 'track'],
    1.2,
    1.5,
  ],
];

const CASING_WIDTH: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    1.9,
    'primary',
    1.6,
    ['secondary', 'tertiary'],
    1.1,
    0,
  ],
  14,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    4.0,
    'primary',
    3.4,
    'secondary',
    2.8,
    'tertiary',
    2.3,
    ['minor', 'street', 'street_limited'],
    1.5,
    ['service', 'track'],
    1.0,
    1.2,
  ],
  18,
  [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk'],
    6.8,
    'primary',
    5.8,
    'secondary',
    4.8,
    'tertiary',
    4.0,
    ['minor', 'street', 'street_limited'],
    2.8,
    ['service', 'track'],
    2.0,
    2.3,
  ],
];

function removeLegacyLayer(map: MapLibreMap): void {
  try {
    if (map.getLayer(LEGACY_LAYER)) map.removeLayer(LEGACY_LAYER);
    if (map.getSource(LEGACY_SOURCE)) map.removeSource(LEGACY_SOURCE);
  } catch {
    /* A style swap may already have removed it. */
  }
}

export function setTrafficVisibility(map: MapLibreMap, visible: boolean): void {
  if (!visible) setLiveTrafficPolling(map, 0, false);
  const state = getTrafficState(map);
  if (state.visible === visible && map.getLayer(FLOW_LAYER)) return;
  const visibility = visible ? 'visible' : 'none';
  [CASING_LAYER, FLOW_LAYER, LIVE_LAYER].forEach((id) => {
    if (!map.getLayer(id)) return;
    try {
      map.setLayoutProperty(id, 'visibility', visibility);
    } catch {
      /* A style swap can remove the layer between the check and update. */
    }
  });
  state.visible = visible;
}

function updateTraffic(map: MapLibreMap, step: number, visible: boolean): void {
  const normStep = Math.max(0, Math.min(4, Math.round(step || 0)));
  const state = getTrafficState(map);
  if (visible && state.step !== normStep && map.getLayer(FLOW_LAYER)) {
    try {
      map.setPaintProperty(FLOW_LAYER, 'line-color', COLOR_EXPRESSIONS[normStep]);
      state.step = normStep;
    } catch {
      /* Style is changing; style.load will rebuild the layer. */
    }
  }
  setTrafficVisibility(map, visible);
}

export function ensureTrafficLayer(map: MapLibreMap, step: number, visible: boolean): void {
  if (!map.getSource(BASE_SOURCE)) return;
  const normStep = Math.max(0, Math.min(4, Math.round(step || 0)));
  const state = getTrafficState(map);

  const needCasing = !map.getLayer(CASING_LAYER);
  const needFlow = !map.getLayer(FLOW_LAYER);
  const needLiveSource = !map.getSource(LIVE_SOURCE);
  const needLiveLayer = !map.getLayer(LIVE_LAYER);

  if (needCasing || needFlow || needLiveSource || needLiveLayer) {
    removeLegacyLayer(map);
    const before = map.getLayer('chrok-route-alt-halo')
      ? 'chrok-route-alt-halo'
      : map.getLayer('chrok-route-halo')
        ? 'chrok-route-halo'
        : labelAnchorId(map);
    const visibility = visible ? 'visible' : 'none';

    if (needCasing) {
      map.addLayer(
        {
          id: CASING_LAYER,
          type: 'line',
          source: BASE_SOURCE,
          'source-layer': SOURCE_LAYER,
          minzoom: 10,
          filter: VEHICLE_ROADS,
          layout: { 'line-cap': 'round', 'line-join': 'round', visibility },
          paint: {
            'line-color': 'rgba(255,255,255,.32)',
            'line-width': CASING_WIDTH,
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.16, 14, 0.24, 18, 0.3],
          },
        },
        before,
      );
    }

    if (needFlow) {
      map.addLayer(
        {
          id: FLOW_LAYER,
          type: 'line',
          source: BASE_SOURCE,
          'source-layer': SOURCE_LAYER,
          minzoom: 10,
          filter: VEHICLE_ROADS,
          layout: { 'line-cap': 'round', 'line-join': 'round', visibility },
          paint: {
            'line-color': COLOR_EXPRESSIONS[normStep],
            'line-width': WIDTH,
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.36, 14, 0.48, 18, 0.56],
          },
        },
        before,
      );
      state.step = normStep;
    }

    if (needLiveSource) {
      map.addSource(LIVE_SOURCE, { type: 'geojson', data: EMPTY_FC });
      state.liveData = EMPTY_FC;
    }
    if (needLiveLayer) {
      map.addLayer(
        {
          id: LIVE_LAYER,
          type: 'line',
          source: LIVE_SOURCE,
          minzoom: 10,
          layout: { 'line-cap': 'round', 'line-join': 'round', visibility },
          paint: {
            'line-color': LIVE_COLOR,
            'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.6, 14, 3.0, 18, 5.2],
            'line-opacity': 0.56,
          },
        },
        before,
      );
    }
    state.visible = visible;
  }

  updateTraffic(map, normStep, visible);
  setLiveTrafficPolling(map, normStep, visible);
  if (visible) syncLiveTraffic(map, normStep);
}
