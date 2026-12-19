/** [latitude, longitude] — the order used by the app's own data. MapLibre wants [lng, lat]. */
export type LatLng = [number, number];

export type Lang = 'en' | 'km';
export type View = 'explore' | 'search' | 'place' | 'dir' | 'nav';
export type RouteKind = 'fast' | 'dry' | 'alt';
export type LayerName = 'flood' | 'radar' | 'places' | 'shelters' | 'b3d' | 'traffic';
export type ShelterType = 'M' | 'P' | 'K' | 'S';

/** Anything with an English and a Khmer name. */
export interface Named {
  n: string;
  k: string;
  p: LatLng;
}
export interface Place extends Named {
  sub?: string;
}
export interface Shelter extends Named {
  ty: ShelterType;
}
/** A flood hotspot with forecast depth in cm at +0, +15, +30 and +45 minutes. */
export interface FloodSpot extends Named {
  d: number[];
}
export type PlaceRecord = Place | Shelter | FloodSpot;

/** Points at a place ('p'), shelter ('h') or flood spot ('s'). */
export interface Ref {
  kind: 'p' | 'h' | 's';
  i: number;
}

export interface RainCell {
  lat: number;
  lon: number;
  r: number;
  ph: number;
}

export interface RouteSet {
  fast: LatLng[];
  dry: LatLng[];
}

/** Candidate routes (1, 2, or 3 genuinely distinct corridors) for a trip. */
export interface RouteModel extends RouteSet {
  alt: LatLng[];
  availableKinds: RouteKind[];
  fk: number;
  dk: number;
  ak: number;
  hitF: number[];
  hitD: number[];
  hitA: number[];
  /** Live per-segment traffic congestion (0..1) from the neural model. */
  congD?: number[];
  congF?: number[];
  congA?: number[];
  /** Live neural model ETAs (minutes) and max water depth (cm). */
  etaD?: number;
  etaF?: number;
  etaA?: number;
  /** Mode and forecast step for which the cached live ETAs were computed. */
  etaMode?: number;
  etaStep?: number;
  waterD?: number;
  waterF?: number;
  waterA?: number;
  /** True while the initial live road route is still being fetched (suppresses placeholder map line). */
  placeholder?: boolean;
}

export interface PathData {
  pts: { lat: number; lng: number }[];
  cum: number[];
  total: number;
}

export interface Position {
  lat: number;
  lng: number;
  bear: number;
}

/** Mutable navigation-simulation values that change every frame (kept out of React state). */
export interface NavRuntime {
  path: PathData | null;
  progress: number;
  arrived: boolean;
}

export interface Layout {
  wide: boolean;
  drawerOpen: boolean;
  drawerPx: number;
  sheetPx: number;
  appHeight: number;
  dirTopBottom: number;
}

/** Everything the dashboard UI needs to decide what to show. */
export interface AppState {
  lang: Lang;
  /** Forecast step: 0 now, 1 +15, 2 +30, 3 +45 minutes. */
  T: number;
  /** Travel mode index: motorbike, car, tuk-tuk, walk. */
  mode: number;
  view: View;
  /** Selected category chip, or -1. */
  cat: number;
  cur: Ref | null;
  sel: RouteKind;
  R: RouteModel | null;
  follow: boolean;
  saved: Record<string, boolean>;
  alertsOn: Record<number, boolean>;
  lay: Record<LayerName, boolean>;
  showLay: boolean;
  drawerOpen: boolean;
  query: string;
  /** Search either opens a place detail or chooses a route destination. */
  searchPurpose: 'place' | 'destination';
  /** Destination editing can return to an existing directions view on Back. */
  searchReturn: 'explore' | 'dir';
}
