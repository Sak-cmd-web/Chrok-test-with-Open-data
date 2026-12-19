import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { RainCell } from '../../types';
import { labelAnchorId } from './anchor';
import { emptyFeatureCollection, LIVE_WEATHER, RADAR_BOUNDS, RADAR_OPACITY } from './constants';

/**
 * Animated rotating & drifting storm cloud radar built on a native MapLibre GeoJSON circle layer.
 * Uses real Open-Meteo wind speed, wind direction, cloud cover, and forecast step intensity
 * to rotate cloud lobes around storm cores and drift smoothly across Greater Phnom Penh.
 */
interface RadarProps {
  r: number;
  color: string;
  opacity: number;
}

const EMPTY_FC = emptyFeatureCollection();

export function createRadar(cells: RainCell[]) {
  let activeStep = 0;
  let visible = false;
  let appliedVisible: boolean | null = null;
  let lastDrawTs = 0;
  let startTs = 0;

  const [[south, west], [north, east]] = RADAR_BOUNDS;
  const spanLat = north - south;
  const spanLon = east - west;

  const wrap = (val: number, min: number, span: number) => min + ((((val - min) % span) + span) % span);

  const preallocatedFeatures: GeoJSON.Feature<GeoJSON.Point, RadarProps>[] = [];
  const featureCoords: [number, number][] = [];
  const featureProps: RadarProps[] = [];
  const featureCollection: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: preallocatedFeatures,
  };

  function syncBuffer(): void {
    const needed = cells.length * 4;
    while (preallocatedFeatures.length < needed) {
      const coords: [number, number] = [0, 0];
      const props: RadarProps = { r: 0, color: '#38BDF8', opacity: 0 };
      featureCoords.push(coords);
      featureProps.push(props);
      preallocatedFeatures.push({
        type: 'Feature',
        properties: props,
        geometry: { type: 'Point', coordinates: coords },
      });
    }
    if (preallocatedFeatures.length > needed) {
      preallocatedFeatures.length = needed;
      featureCoords.length = needed;
      featureProps.length = needed;
    }
  }
  syncBuffer();

  function buildFeatures(timestamp: number): GeoJSON.FeatureCollection {
    syncBuffer();
    if (!startTs) startTs = timestamp;
    const elapsedSec = (timestamp - startTs) / 1000;

    // Wind blows *from* windDirDeg toward (windDirDeg + 180)
    const blowRad = ((LIVE_WEATHER.windDirDeg + 180) * Math.PI) / 180;
    const dirX = Math.sin(blowRad);
    const dirY = Math.cos(blowRad);
    const windFactor = 0.6 + Math.min(2.4, LIVE_WEATHER.windSpeedKmh / 10);
    const degPerSec = 0.00005 * windFactor;
    const vx = dirX * degPerSec;
    const vy = dirY * degPerSec;

    // Shift storm field forward along real wind vector per forecast step (+0..+60m)
    const stepDeg = 0.012 * windFactor;
    const stepShiftLon = dirX * stepDeg * activeStep;
    const stepShiftLat = dirY * stepDeg * activeStep;

    const rainMm = LIVE_WEATHER.stepsMmPerHr[activeStep] ?? 0;
    const baseOpacity = RADAR_OPACITY[activeStep] ?? RADAR_OPACITY[0];
    const coverMult = Math.max(0.65, Math.min(1.25, LIVE_WEATHER.cloudCoverPct / 70 + rainMm * 0.06));
    const heavyRain = rainMm >= 4;
    const lobeOpacity = baseOpacity * 0.58;
    const coreOpacity = baseOpacity * 0.78;
    const coreColor = heavyRain ? '#2563EB' : '#2DD4BF';

    let fi = 0;
    for (let idx = 0; idx < cells.length; idx += 1) {
      const cell = cells[idx];
      const cx = wrap(
        cell.lon + vx * elapsedSec + stepShiftLon + Math.sin(elapsedSec * 0.045 + cell.ph) * 0.0012,
        west,
        spanLon,
      );
      const cy = wrap(
        cell.lat + vy * elapsedSec + stepShiftLat + Math.cos(elapsedSec * 0.036 + idx) * 0.001,
        south,
        spanLat,
      );
      const spin = (idx % 2 === 0 ? 1 : -1) * (elapsedSec * (0.045 + (idx % 3) * 0.012) + cell.ph + activeStep * 0.55);
      const rScale = cell.r * coverMult;

      // 3 rotating wispy cloud lobes orbiting the storm cell center
      for (let lobe = 0; lobe < 3; lobe += 1) {
        const ang = spin + (lobe * Math.PI * 2) / 3;
        const orbitLon = Math.cos(ang) * 0.009 * cell.r;
        const orbitLat = Math.sin(ang) * 0.007 * cell.r;
        const coords = featureCoords[fi];
        const props = featureProps[fi];
        coords[0] = cx + orbitLon;
        coords[1] = cy + orbitLat;
        props.r = rScale * (0.95 + lobe * 0.08);
        props.color = heavyRain ? '#3B82F6' : lobe === 1 ? '#38BDF8' : '#7DD3FC';
        props.opacity = lobeOpacity;
        fi += 1;
      }

      // Inner convective rain core
      const coords = featureCoords[fi];
      const props = featureProps[fi];
      coords[0] = cx;
      coords[1] = cy;
      props.r = rScale * 0.62;
      props.color = coreColor;
      props.opacity = coreOpacity;
      fi += 1;
    }

    return featureCollection;
  }

  function ensureLayer(map: MapLibreMap, step: number): void {
    activeStep = Math.max(0, Math.min(4, step));
    try {
      if (!map.getSource('chrok-radar')) {
        map.addSource('chrok-radar', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('chrok-radar')) {
        map.addLayer(
          {
            id: 'chrok-radar',
            type: 'circle',
            source: 'chrok-radar',
            layout: { visibility: visible ? 'visible' : 'none' },
            paint: {
              'circle-blur': 1,
              'circle-pitch-alignment': 'map',
              'circle-color': ['get', 'color'],
              'circle-opacity': ['get', 'opacity'],
              'circle-radius': [
                'interpolate',
                ['exponential', 2],
                ['zoom'],
                10,
                ['*', ['get', 'r'], 12],
                14,
                ['*', ['get', 'r'], 110],
                17,
                ['*', ['get', 'r'], 420],
              ],
            },
          },
          labelAnchorId(map),
        );
        appliedVisible = visible;
      }
      if (visible) {
        const src = map.getSource('chrok-radar') as GeoJSONSource | undefined;
        src?.setData(buildFeatures(performance.now()));
      }
    } catch {
      /* keep map rendering healthy */
    }
  }

  function setVisible(map: MapLibreMap, show: boolean, step: number): void {
    const nextStep = Math.max(0, Math.min(4, step));
    try {
      const hasSource = Boolean(map.getSource('chrok-radar'));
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
      if (visible && activeStep === nextStep && appliedVisible === true && hasSource && hasLayer) {
        return;
      }
      visible = true;
      activeStep = nextStep;
      if (!hasSource || !hasLayer) {
        ensureLayer(map, activeStep);
      }
      const src = map.getSource('chrok-radar') as GeoJSONSource | undefined;
      const now = performance.now();
      src?.setData(buildFeatures(now));
      lastDrawTs = now;
      if (appliedVisible !== true && map.getLayer('chrok-radar')) {
        map.setLayoutProperty('chrok-radar', 'visibility', 'visible');
        appliedVisible = true;
      }
    } catch {
      /* ignore */
    }
  }

  function tick(map: MapLibreMap | null, timestamp: number): void {
    if (!visible || !map) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    if (timestamp - lastDrawTs < 100) return;
    lastDrawTs = timestamp;
    try {
      const src = map.getSource('chrok-radar') as GeoJSONSource | undefined;
      src?.setData(buildFeatures(timestamp));
    } catch {
      /* ignore */
    }
  }

  const reset = (): void => {
    lastDrawTs = 0;
    appliedVisible = null;
  };

  const isVisible = (): boolean => visible;

  return { ensureLayer, isVisible, reset, setVisible, tick };
}
