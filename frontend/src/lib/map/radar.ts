import type { Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import { labelAnchorId } from './anchor';

/**
 * Live precipitation radar overlay backed by RainViewer's public Weather Maps API
 * (`https://api.rainviewer.com/public/weather-maps.json`).
 *
 * Uses native 512px PNG radar tiles capped at RainViewer's max public zoom (`z=7`)
 * so MapLibre smoothly overzooms across Phnom Penh without hitting placeholder tiles.
 */

const RAINVIEWER_INDEX_URL = 'https://api.rainviewer.com/public/weather-maps.json';
const REFRESH_TTL_MS = 120_000;
const CAMBODIA_BOUNDS: [number, number, number, number] = [102.0, 9.5, 108.0, 15.0];

interface RainViewerFrame {
  time: number;
  path: string;
}

interface RainViewerApiResponse {
  host?: string;
  radar?: {
    past?: RainViewerFrame[];
    nowcast?: RainViewerFrame[];
  };
}

interface RadarSnapshot {
  host: string;
  past: RainViewerFrame[];
  nowcast: RainViewerFrame[];
  fetchedAt: number;
}

let cachedSnapshot: RadarSnapshot | null = null;
let inFlightFetch: Promise<RadarSnapshot | null> | null = null;

async function fetchRainViewerSnapshot(force = false): Promise<RadarSnapshot | null> {
  if (!force && cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < REFRESH_TTL_MS) {
    return cachedSnapshot;
  }
  if (inFlightFetch) return inFlightFetch;

  inFlightFetch = (async (): Promise<RadarSnapshot | null> => {
    try {
      const res = await fetch(RAINVIEWER_INDEX_URL, { cache: 'no-store' });
      if (!res.ok) return cachedSnapshot;
      const data = (await res.json()) as RainViewerApiResponse;
      const host = (data.host || 'https://tilecache.rainviewer.com').replace(/\/+$/, '');
      const past = Array.isArray(data.radar?.past) ? data.radar.past.filter((f) => Boolean(f?.path)) : [];
      const nowcast = Array.isArray(data.radar?.nowcast) ? data.radar.nowcast.filter((f) => Boolean(f?.path)) : [];
      if (!past.length && !nowcast.length) return cachedSnapshot;
      cachedSnapshot = { host, past, nowcast, fetchedAt: Date.now() };
      return cachedSnapshot;
    } catch {
      return cachedSnapshot;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}

function selectTileUrl(snap: RadarSnapshot | null, step: number): string | null {
  if (!snap) return null;
  let frame: RainViewerFrame | undefined;
  if (step > 0 && snap.nowcast.length > 0) {
    const idx = Math.min(snap.nowcast.length - 1, step - 1);
    frame = snap.nowcast[idx];
  }
  if (!frame && snap.past.length > 0) {
    frame = snap.past[snap.past.length - 1];
  }
  if (!frame?.path) return null;
  return `${snap.host}${frame.path}/512/{z}/{x}/{y}/6/1_1.png`;
}

export function createRadar() {
  let activeStep = 0;
  let visible = false;
  let appliedVisible: boolean | null = null;
  let activeTileUrl: string | null = null;

  function applyTileUrl(map: MapLibreMap, tileUrl: string | null): void {
    if (!tileUrl) return;
    try {
      const src = map.getSource('chrok-radar') as RasterTileSource | undefined;
      if (!src) {
        map.addSource('chrok-radar', {
          type: 'raster',
          tiles: [tileUrl],
          tileSize: 512,
          minzoom: 0,
          maxzoom: 7,
          bounds: CAMBODIA_BOUNDS,
          attribution: '<a href="https://www.rainviewer.com/api.html" target="_blank" rel="noopener">RainViewer</a>',
        });
        activeTileUrl = tileUrl;
      } else if (activeTileUrl !== tileUrl) {
        src.setTiles([tileUrl]);
        activeTileUrl = tileUrl;
      }

      if (!map.getLayer('chrok-radar')) {
        map.addLayer(
          {
            id: 'chrok-radar',
            type: 'raster',
            source: 'chrok-radar',
            layout: { visibility: visible ? 'visible' : 'none' },
            paint: {
              'raster-opacity': 0.68,
              'raster-fade-duration': 250,
              'raster-resampling': 'linear',
            },
          },
          labelAnchorId(map),
        );
        appliedVisible = visible;
      }
    } catch {
      /* keep map rendering healthy across style swaps */
    }
  }

  function refreshFromNetwork(map: MapLibreMap): void {
    void fetchRainViewerSnapshot().then((snap) => {
      if (!snap || !visible) return;
      const url = selectTileUrl(snap, activeStep);
      applyTileUrl(map, url);
      try {
        if (map.getLayer('chrok-radar') && appliedVisible !== true) {
          map.setLayoutProperty('chrok-radar', 'visibility', 'visible');
          appliedVisible = true;
        }
      } catch {
        /* map may be destroyed or mid-style swap */
      }
    });
  }

  function ensureLayer(map: MapLibreMap, step: number): void {
    activeStep = Math.max(0, Math.min(4, step));
    const url = selectTileUrl(cachedSnapshot, activeStep);
    if (url) {
      applyTileUrl(map, url);
    }
    if (visible) {
      refreshFromNetwork(map);
    }
  }

  function setVisible(map: MapLibreMap, show: boolean, step: number): void {
    const nextStep = Math.max(0, Math.min(4, step));
    try {
      const hasLayer = Boolean(map.getLayer('chrok-radar'));
      if (!show) {
        if (!visible && appliedVisible === false && (!hasLayer || map.getLayoutProperty('chrok-radar', 'visibility') === 'none')) {
          activeStep = nextStep;
          return;
        }
        visible = false;
        activeStep = nextStep;
        appliedVisible = false;
        if (hasLayer) map.setLayoutProperty('chrok-radar', 'visibility', 'none');
        return;
      }

      const stepChanged = activeStep !== nextStep;
      visible = true;
      activeStep = nextStep;

      if (!hasLayer || !map.getSource('chrok-radar')) {
        ensureLayer(map, activeStep);
      } else if (stepChanged) {
        const url = selectTileUrl(cachedSnapshot, activeStep);
        applyTileUrl(map, url);
      }

      refreshFromNetwork(map);

      if (appliedVisible !== true && map.getLayer('chrok-radar')) {
        map.setLayoutProperty('chrok-radar', 'visibility', 'visible');
        appliedVisible = true;
      }
    } catch {
      /* ignore */
    }
  }

  function tick(map: MapLibreMap | null, _timestamp: number): void {
    if (!visible || !map) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!cachedSnapshot || Date.now() - cachedSnapshot.fetchedAt >= REFRESH_TTL_MS) {
      refreshFromNetwork(map);
    }
  }

  const reset = (): void => {
    appliedVisible = null;
    activeTileUrl = null;
  };

  const isVisible = (): boolean => visible;

  return { ensureLayer, isVisible, reset, setVisible, tick };
}
