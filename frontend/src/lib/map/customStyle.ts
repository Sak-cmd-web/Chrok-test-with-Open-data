import type { FontFacesSpecification, LayerSpecification, LightSpecification, StyleSpecification } from 'maplibre-gl';
import { MAP_STYLES, type ThemeName } from './constants';

export type MapStyleId = 'monsoon' | 'osm';

interface Palette {
  background: string;
  residential: string;
  park: string;
  parkOutline: string;
  wood: string;
  wetland: string;
  sand: string;
  civic: string;
  track: string;
  aerowayFill: string;
  aerowayLine: string;
  water: string;
  waterEdge: string;
  waterway: string;
  buildingFill: string;
  buildingOutline: string;
  roadMotorway: string;
  roadMotorwayCasing: string;
  roadPrimary: string;
  roadPrimaryCasing: string;
  roadSecondary: string;
  roadSecondaryCasing: string;
  roadMinor: string;
  roadMinorCasing: string;
  roadService: string;
  roadServiceCasing: string;
  roadPath: string;
  tunnelFill: string;
  tunnelCasing: string;
  bridgeMajor: string;
  bridgeMinor: string;
  bridgeCasing: string;
  rail: string;
  railDash: string;
  boundary: string;
  labelCity: string;
  labelPlace: string;
  labelRoadMajor: string;
  labelRoadMinor: string;
  labelWater: string;
  labelHalo: string;
  labelWaterHalo: string;
}

const PALETTES: Record<ThemeName, Palette> = {
  light: {
    background: '#ECF1F7',
    residential: '#E5ECF4',
    park: '#D7E9E2',
    parkOutline: '#C1DDD3',
    wood: '#CBE2DA',
    wetland: '#D5E0E8',
    sand: '#E4E9E7',
    civic: '#E2E9F4',
    track: '#DCE4EE',
    aerowayFill: '#DFE7F1',
    aerowayLine: '#C9D5E4',
    water: '#8CC9DB',
    waterEdge: 'rgba(56, 132, 156, 0.34)',
    waterway: '#84C3D6',
    buildingFill: '#DAE2EC',
    buildingOutline: '#C8D4E3',
    roadMotorway: '#FFFFFF',
    roadMotorwayCasing: '#AEC1DA',
    roadPrimary: '#FFFFFF',
    roadPrimaryCasing: '#BFCEE1',
    roadSecondary: '#FAFCFF',
    roadSecondaryCasing: '#CCD8E7',
    roadMinor: '#F5F8FC',
    roadMinorCasing: '#D5DFEC',
    roadService: '#EFF4FA',
    roadServiceCasing: '#DCE4EF',
    roadPath: '#CFD9E6',
    tunnelFill: '#E8EEF6',
    tunnelCasing: '#C5D2E2',
    bridgeMajor: '#FFFFFF',
    bridgeMinor: '#F8FBFF',
    bridgeCasing: '#A8BBD4',
    rail: '#C2CFDF',
    railDash: '#E8EEF5',
    boundary: '#AFC0D7',
    labelCity: '#10203B',
    labelPlace: '#2D405E',
    labelRoadMajor: '#2A4064',
    labelRoadMinor: '#536786',
    labelWater: '#226175',
    labelHalo: 'rgba(246, 248, 251, 0.92)',
    labelWaterHalo: 'rgba(235, 247, 250, 0.82)',
  },
  dark: {
    background: '#091220',
    residential: '#0C1728',
    park: '#0D212D',
    parkOutline: '#153142',
    wood: '#0B1D28',
    wetland: '#122030',
    sand: '#111E30',
    civic: '#0F1C31',
    track: '#122036',
    aerowayFill: '#0F1D32',
    aerowayLine: '#1F324F',
    water: '#0F2A4A',
    waterEdge: 'rgba(77, 141, 255, 0.24)',
    waterway: '#14365D',
    buildingFill: '#132136',
    buildingOutline: '#1C2F4B',
    roadMotorway: '#314B73',
    roadMotorwayCasing: '#060D18',
    roadPrimary: '#283E61',
    roadPrimaryCasing: '#070F1C',
    roadSecondary: '#203351',
    roadSecondaryCasing: '#08111F',
    roadMinor: '#192942',
    roadMinorCasing: '#0A1424',
    roadService: '#142238',
    roadServiceCasing: '#0B1526',
    roadPath: '#1D304D',
    tunnelFill: '#142238',
    tunnelCasing: '#070E1A',
    bridgeMajor: '#35527D',
    bridgeMinor: '#233858',
    bridgeCasing: '#050B14',
    rail: '#1F3352',
    railDash: '#0D192B',
    boundary: '#2B4366',
    labelCity: '#E4ECF9',
    labelPlace: '#A7BCD9',
    labelRoadMajor: '#B8CBE6',
    labelRoadMinor: '#7D93B5',
    labelWater: '#6DA7D9',
    labelHalo: 'rgba(8, 16, 30, 0.92)',
    labelWaterHalo: 'rgba(11, 28, 49, 0.85)',
  },
};

export const MAP_LIGHTS: Record<ThemeName, LightSpecification> = {
  light: { anchor: 'viewport', color: '#F4F8FF', intensity: 0.35, position: [1.3, 210, 38] },
  dark: { anchor: 'viewport', color: '#8BB8FF', intensity: 0.42, position: [1.3, 210, 32] },
};

/** Clutter layers removed so Chrok's own shelters, landmarks, routes, and flood markers lead. */
const HIDDEN_LAYER_IDS = new Set([
  'natural_earth',
  'poi_r20',
  'poi_r7',
  'poi_r1',
  'poi_transit',
  'highway-shield-non-us',
  'highway-shield-us-interstate',
  'road_shield_us',
]);

const STYLE_CACHE_KEY = 'chrok-ofm-liberty-v1';
const STYLE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const KHMER_UNICODE_RANGE = ['U+1780-17FF', 'U+19E0-19FF'];

function fontUrl(file: string): string {
  if (typeof window === 'undefined') return `./fonts/${file}`;
  try {
    return new URL(`./fonts/${file}`, document.baseURI || window.location.href).href;
  } catch {
    return `./fonts/${file}`;
  }
}

/** Complex-script OpenType font faces so MapLibre v6 shapes Khmer subscripts and vowels via the browser engine. */
export function getKhmerFontFaces(): FontFacesSpecification {
  const regular = fontUrl('NotoSansKhmer-Regular.ttf');
  const bold = fontUrl('NotoSansKhmer-Bold.ttf');
  return {
    'Noto Sans Regular': [{ url: regular, 'unicode-range': KHMER_UNICODE_RANGE }],
    'Noto Sans Italic': [{ url: regular, 'unicode-range': KHMER_UNICODE_RANGE }],
    'Noto Sans Bold': [{ url: bold, 'unicode-range': KHMER_UNICODE_RANGE }],
  };
}

let baseStylePromise: Promise<StyleSpecification> | null = null;
const styledCache: Partial<Record<ThemeName, StyleSpecification>> = {};
const osmStylePromise: Partial<Record<ThemeName, Promise<StyleSpecification>>> = {};

function readCachedLibertyStyle(): { style: StyleSpecification; fresh: boolean } | null {
  try {
    const raw = localStorage.getItem(STYLE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; style?: StyleSpecification };
    if (!parsed?.style || !Array.isArray(parsed.style.layers)) return null;
    const fresh = typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt < STYLE_CACHE_TTL_MS;
    return { style: parsed.style, fresh };
  } catch {
    return null;
  }
}

function writeCachedLibertyStyle(style: StyleSpecification): void {
  try {
    localStorage.setItem(STYLE_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), style }));
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

function fetchFreshLibertyStyle(): Promise<StyleSpecification> {
  return fetch(MAP_STYLES.light)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<StyleSpecification>;
    })
    .then((style) => {
      writeCachedLibertyStyle(style);
      return style;
    });
}

function fetchBaseLibertyStyle(): Promise<StyleSpecification> {
  if (!baseStylePromise) {
    const cached = readCachedLibertyStyle();
    if (cached) {
      if (!cached.fresh) {
        void fetchFreshLibertyStyle().catch(() => {});
      }
      baseStylePromise = Promise.resolve(cached.style);
      return baseStylePromise;
    }
    baseStylePromise = fetchFreshLibertyStyle().catch((error) => {
      baseStylePromise = null;
      throw error;
    });
  }
  return baseStylePromise;
}

function setPaint(layer: Record<string, unknown>, key: string, value: unknown): void {
  const paint = ((layer.paint as Record<string, unknown> | undefined) ?? {});
  paint[key] = value;
  layer.paint = paint;
}

function cloneStyleShallow(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    sources: style.sources ? { ...style.sources } : style.sources,
    layers: style.layers.map((layer) => {
      const copy = { ...layer } as Record<string, unknown>;
      if (copy.paint && typeof copy.paint === 'object') copy.paint = { ...(copy.paint as Record<string, unknown>) };
      if (copy.layout && typeof copy.layout === 'object') copy.layout = { ...(copy.layout as Record<string, unknown>) };
      return copy as unknown as LayerSpecification;
    }),
  };
}

function restyleLayer(raw: LayerSpecification, p: Palette, theme: ThemeName): LayerSpecification | null {
  if (HIDDEN_LAYER_IDS.has(raw.id)) return null;
  const layer = {
    ...raw,
    paint: raw.paint ? { ...(raw.paint as Record<string, unknown>) } : {},
  } as unknown as Record<string, unknown>;
  const id = raw.id;
  const type = raw.type;

  if (type === 'background') {
    setPaint(layer, 'background-color', p.background);
    return layer as unknown as LayerSpecification;
  }

  if (type === 'fill') {
    const paint = (layer.paint as Record<string, unknown> | undefined) ?? {};
    delete paint['fill-pattern'];
    layer.paint = paint;

    if (id === 'water') {
      setPaint(layer, 'fill-color', p.water);
    } else if (id === 'park' || id === 'landcover_grass' || id === 'landuse_pitch' || id === 'landuse_cemetery') {
      setPaint(layer, 'fill-color', p.park);
      setPaint(layer, 'fill-opacity', theme === 'dark' ? 0.88 : 0.9);
    } else if (id === 'landcover_wood') {
      setPaint(layer, 'fill-color', p.wood);
      setPaint(layer, 'fill-opacity', theme === 'dark' ? 0.72 : 0.78);
    } else if (id === 'landcover_wetland' || id === 'landcover_ice') {
      setPaint(layer, 'fill-color', p.wetland);
      setPaint(layer, 'fill-opacity', theme === 'dark' ? 0.85 : 0.85);
    } else if (id === 'landcover_sand') {
      setPaint(layer, 'fill-color', p.sand);
    } else if (id === 'landuse_residential') {
      setPaint(layer, 'fill-color', p.residential);
    } else if (id === 'landuse_hospital' || id === 'landuse_school') {
      setPaint(layer, 'fill-color', p.civic);
    } else if (id === 'landuse_track') {
      setPaint(layer, 'fill-color', p.track);
    } else if (id === 'aeroway_fill') {
      setPaint(layer, 'fill-color', p.aerowayFill);
    } else if (id === 'building') {
      setPaint(layer, 'fill-color', p.buildingFill);
      setPaint(layer, 'fill-outline-color', p.buildingOutline);
    } else if (id === 'road_area_pattern') {
      setPaint(layer, 'fill-color', p.roadService);
    }
    return layer as unknown as LayerSpecification;
  }

  if (type === 'line') {
    if (id === 'park_outline') {
      setPaint(layer, 'line-color', p.parkOutline);
    } else if (id.startsWith('waterway_')) {
      setPaint(layer, 'line-color', p.waterway);
    } else if (id.startsWith('aeroway_')) {
      setPaint(layer, 'line-color', p.aerowayLine);
    } else if (id.startsWith('boundary_')) {
      setPaint(layer, 'line-color', p.boundary);
    } else if (id.includes('rail_hatching')) {
      setPaint(layer, 'line-color', p.railDash);
    } else if (id.includes('rail')) {
      setPaint(layer, 'line-color', p.rail);
    } else if (id.startsWith('tunnel_')) {
      setPaint(layer, 'line-color', id.endsWith('_casing') ? p.tunnelCasing : p.tunnelFill);
    } else if (id.startsWith('bridge_')) {
      if (id.endsWith('_casing')) {
        setPaint(layer, 'line-color', p.bridgeCasing);
      } else if (id.includes('motorway') || id.includes('trunk_primary')) {
        setPaint(layer, 'line-color', p.bridgeMajor);
      } else {
        setPaint(layer, 'line-color', p.bridgeMinor);
      }
    } else if (id.startsWith('road_')) {
      const casing = id.endsWith('_casing');
      if (id.includes('motorway_link')) {
        setPaint(layer, 'line-color', casing ? p.roadPrimaryCasing : p.roadPrimary);
      } else if (id.includes('motorway')) {
        setPaint(layer, 'line-color', casing ? p.roadMotorwayCasing : p.roadMotorway);
      } else if (id.includes('trunk_primary')) {
        setPaint(layer, 'line-color', casing ? p.roadPrimaryCasing : p.roadPrimary);
      } else if (id.includes('secondary_tertiary')) {
        setPaint(layer, 'line-color', casing ? p.roadSecondaryCasing : p.roadSecondary);
      } else if (id.includes('service_track')) {
        setPaint(layer, 'line-color', casing ? p.roadServiceCasing : p.roadService);
      } else if (id.includes('path_pedestrian')) {
        setPaint(layer, 'line-color', p.roadPath);
      } else {
        setPaint(layer, 'line-color', casing ? p.roadMinorCasing : p.roadMinor);
      }
    }
    return layer as unknown as LayerSpecification;
  }

  if (type === 'symbol') {
    if (id.includes('water')) {
      setPaint(layer, 'text-color', p.labelWater);
      setPaint(layer, 'text-halo-color', p.labelWaterHalo);
      setPaint(layer, 'text-halo-width', 1.2);
    } else if (id === 'label_city_capital' || id === 'label_city') {
      setPaint(layer, 'text-color', p.labelCity);
      setPaint(layer, 'text-halo-color', p.labelHalo);
      setPaint(layer, 'text-halo-width', 1.4);
    } else if (id.startsWith('label_') || id === 'airport') {
      setPaint(layer, 'text-color', p.labelPlace);
      setPaint(layer, 'text-halo-color', p.labelHalo);
      setPaint(layer, 'text-halo-width', 1.2);
    } else if (id === 'highway-name-major') {
      setPaint(layer, 'text-color', p.labelRoadMajor);
      setPaint(layer, 'text-halo-color', p.labelHalo);
      setPaint(layer, 'text-halo-width', 1.4);
    } else if (id.startsWith('highway-name-')) {
      setPaint(layer, 'text-color', p.labelRoadMinor);
      setPaint(layer, 'text-halo-color', p.labelHalo);
      setPaint(layer, 'text-halo-width', 1.2);
    } else if (id.startsWith('road_one_way')) {
      setPaint(layer, 'icon-opacity', theme === 'dark' ? 0.32 : 0.45);
    }
    return layer as unknown as LayerSpecification;
  }

  return layer as unknown as LayerSpecification;
}

function buildChrokStyle(base: StyleSpecification, theme: ThemeName): StyleSpecification {
  const palette = PALETTES[theme];
  const layers: LayerSpecification[] = [];

  for (const raw of base.layers) {
    const styled = restyleLayer(raw, palette, theme);
    if (!styled) continue;
    layers.push(styled);
    if (styled.id === 'water') {
      layers.push({
        id: 'chrok-water-edge',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: {
          'line-color': palette.waterEdge,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 15, 1.8],
        },
      });
    }
  }

  return {
    ...base,
    name: theme === 'dark' ? 'Chrok Midnight Monsoon' : 'Chrok Monsoon Mist',
    'font-faces': {
      ...(base['font-faces'] ?? {}),
      ...getKhmerFontFaces(),
    },
    light: MAP_LIGHTS[theme],
    layers,
  };
}

async function fetchOsmWithKhmerFonts(theme: ThemeName): Promise<StyleSpecification> {
  if (!osmStylePromise[theme]) {
    osmStylePromise[theme] = fetch(MAP_STYLES[theme])
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<StyleSpecification>;
      })
      .then((style) => ({
        ...style,
        'font-faces': {
          ...(style['font-faces'] ?? {}),
          ...getKhmerFontFaces(),
        },
      }))
      .catch((error) => {
        delete osmStylePromise[theme];
        throw error;
      });
  }
  return cloneStyleShallow(await osmStylePromise[theme]!);
}

/**
 * Returns the requested MapLibre style:
 * - 'monsoon' -> Chrok Monsoon custom style (adapts automatically to Day/Night theme)
 * - 'osm'     -> Default OpenFreeMap / OpenStreetMap style matching the app theme
 */
export async function getChrokMapStyle(styleId: MapStyleId, theme: ThemeName): Promise<StyleSpecification | string> {
  if (styleId === 'osm') {
    try {
      return await fetchOsmWithKhmerFonts(theme);
    } catch {
      return MAP_STYLES[theme];
    }
  }
  const cached = styledCache[theme];
  if (cached) return cloneStyleShallow(cached);
  try {
    const base = await fetchBaseLibertyStyle();
    const built = buildChrokStyle(base, theme);
    styledCache[theme] = built;
    return cloneStyleShallow(built);
  } catch (error) {
    console.warn('[Chrok] custom style unavailable, falling back to OpenFreeMap:', error);
    return MAP_STYLES[theme];
  }
}
