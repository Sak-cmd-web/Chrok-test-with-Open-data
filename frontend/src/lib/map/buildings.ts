import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { labelAnchorId } from './anchor';
import type { ThemeName } from './constants';

const HEIGHT_EXPR: ExpressionSpecification = ['case', ['has', 'render_height'], ['get', 'render_height'], 8];
const BASE_EXPR: ExpressionSpecification = ['case', ['has', 'render_min_height'], ['get', 'render_min_height'], 0];

const DARK_COLOR_EXPR: ExpressionSpecification = [
  'interpolate', ['linear'], HEIGHT_EXPR,
  0, '#1A2638', 20, '#22344C', 60, '#2C4867', 120, '#3A6087',
];
const LIGHT_COLOR_EXPR: ExpressionSpecification = [
  'interpolate', ['linear'], HEIGHT_EXPR,
  0, '#DCE3EE', 40, '#C8D3E3', 120, '#B2C2D8',
];

const BUILDING_PAINT: Record<ThemeName, {
  'fill-extrusion-color': ExpressionSpecification;
  'fill-extrusion-height': ExpressionSpecification;
  'fill-extrusion-base': ExpressionSpecification;
  'fill-extrusion-opacity': number;
}> = {
  dark: {
    'fill-extrusion-color': DARK_COLOR_EXPR,
    'fill-extrusion-height': HEIGHT_EXPR,
    'fill-extrusion-base': BASE_EXPR,
    'fill-extrusion-opacity': 0.94,
  },
  light: {
    'fill-extrusion-color': LIGHT_COLOR_EXPR,
    'fill-extrusion-height': HEIGHT_EXPR,
    'fill-extrusion-base': BASE_EXPR,
    'fill-extrusion-opacity': 0.9,
  },
};

interface BuildingState {
  ids: string[];
  visible?: boolean;
}

const buildingStateByMap = new WeakMap<MapLibreMap, BuildingState>();

function findExtrusionLayerIds(map: MapLibreMap): { id: string; minzoom?: number; maxzoom?: number }[] {
  let layers: { id: string; type: string; source?: string; 'source-layer'?: string; minzoom?: number; maxzoom?: number }[] = [];
  try {
    layers = (map.getStyle().layers || []) as typeof layers;
  } catch {
    return [];
  }
  const matches: { id: string; minzoom?: number; maxzoom?: number }[] = [];
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    if (
      layer.type === 'fill-extrusion' &&
      (layer.id === 'chrok-3d-buildings' || (layer.source === 'openmaptiles' && layer['source-layer'] === 'building'))
    ) {
      matches.push(layer);
    }
  }
  return matches;
}

export function setBuildingVisibility(map: MapLibreMap, visible: boolean): void {
  let state = buildingStateByMap.get(map);
  if (state && state.visible === visible) {
    if (state.ids.length === 0 || map.getLayer(state.ids[0])) return;
  }

  if (!state || (state.ids.length > 0 && !map.getLayer(state.ids[0]))) {
    const ids = findExtrusionLayerIds(map).map((layer) => layer.id);
    state = { ids };
    buildingStateByMap.set(map, state);
  }

  const visibility = visible ? 'visible' : 'none';
  for (let i = 0; i < state.ids.length; i += 1) {
    try {
      map.setLayoutProperty(state.ids[i], 'visibility', visibility);
    } catch {
      /* layer vanished during a style swap */
    }
  }
  state.visible = visible;
}

/** Make sure 3D massing exists at every zoom Chrok uses and matches the theme. */
export function ensureBuildings(map: MapLibreMap, theme: ThemeName, visible: boolean): void {
  if (!map.getSource('openmaptiles')) return;
  let extrusions = findExtrusionLayerIds(map).filter((layer) => layer.id !== 'chrok-3d-buildings');
  /* Liberty ships building-3d at z14; bring every extrusion down to z13. */
  for (let i = 0; i < extrusions.length; i += 1) {
    const layer = extrusions[i];
    if ((layer.minzoom || 0) > 13) {
      try {
        map.setLayerZoomRange(layer.id, 13, layer.maxzoom || 24);
      } catch {
        /* ignore */
      }
    }
  }
  if (!extrusions.length) {
    if (map.getLayer('chrok-3d-buildings')) {
      extrusions = [{ id: 'chrok-3d-buildings' }];
    } else {
      try {
        map.addLayer(
          {
            id: 'chrok-3d-buildings',
            type: 'fill-extrusion',
            source: 'openmaptiles',
            'source-layer': 'building',
            minzoom: 13,
            paint: BUILDING_PAINT[theme],
          },
          labelAnchorId(map),
        );
        extrusions = [{ id: 'chrok-3d-buildings' }];
      } catch {
        return;
      }
    }
  }
  const paint = BUILDING_PAINT[theme];
  const ids: string[] = [];
  for (let i = 0; i < extrusions.length; i += 1) {
    const id = extrusions[i].id;
    ids.push(id);
    try {
      map.setPaintProperty(id, 'fill-extrusion-color', paint['fill-extrusion-color']);
      map.setPaintProperty(id, 'fill-extrusion-height', paint['fill-extrusion-height']);
      map.setPaintProperty(id, 'fill-extrusion-base', paint['fill-extrusion-base']);
      map.setPaintProperty(id, 'fill-extrusion-opacity', paint['fill-extrusion-opacity']);
    } catch {
      /* ignore */
    }
  }
  buildingStateByMap.set(map, { ids, visible: undefined });
  setBuildingVisibility(map, visible);
}
