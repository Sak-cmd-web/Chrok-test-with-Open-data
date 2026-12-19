import { CONFIG } from '../config';
import { readSession } from './session';

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = readSession()?.accessToken;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function cacheScope(): string {
  const token = readSession()?.accessToken;
  return token ? token.slice(-10) : 'anon';
}

const MAX_CACHE_ENTRIES = 120;
const inFlight = new Map<string, Promise<unknown>>();
const ttlCache = new Map<string, { expiresAt: number; value: unknown }>();

function getCached<T>(key: string): T | undefined {
  const entry = ttlCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    ttlCache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

function setCached(key: string, value: unknown, ttlMs: number): void {
  if (ttlMs <= 0 || value === null || value === undefined) return;
  if (ttlCache.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of ttlCache) {
      if (now > v.expiresAt) ttlCache.delete(k);
    }
    if (ttlCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = ttlCache.keys().next().value;
      if (oldest !== undefined) ttlCache.delete(oldest);
    }
  }
  ttlCache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

export function clearApiCache(): void {
  ttlCache.clear();
}

/**
 * Runs a polling task on `intervalMs` while the page is visible, pausing
 * background network timers whenever `document.hidden` becomes true and
 * refreshing immediately upon return if `intervalMs` has elapsed.
 */
export function startVisibilityPolling(
  task: () => void,
  intervalMs: number,
  options: { runImmediately?: boolean } = {},
): () => void {
  const { runImmediately = true } = options;
  let timer: number | null = null;
  let lastRunAt = 0;
  let stopped = false;

  const invoke = () => {
    if (stopped) return;
    lastRunAt = Date.now();
    task();
  };

  const stopTimer = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  const startTimer = () => {
    stopTimer();
    if (stopped) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    timer = window.setInterval(invoke, intervalMs);
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (document.hidden) {
      stopTimer();
      return;
    }
    if (Date.now() - lastRunAt >= intervalMs) {
      invoke();
    }
    startTimer();
  };

  if (typeof document === 'undefined' || !document.hidden) {
    if (runImmediately) invoke();
    startTimer();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return () => {
    stopped = true;
    stopTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

export interface RainNowcastResponse {
  mm_per_hr: number;
  steps_mm_per_hr: number[];
  model_next_hour_mm_hr: number;
  source: string;
  wind_speed_kmh?: number;
  wind_direction_deg?: number;
  cloud_cover_pct?: number;
  temp_c?: number;
  humidity_pct?: number;
  weather_code?: number;
  observed_at?: string;
}

export interface RemoteFloodSpot {
  id: number;
  name: string;
  name_km: string;
  lat: number;
  lng: number;
  depths_cm: number[];
  elevation_m: number;
  wetland_dist_m: number;
}

export interface RemoteFloodImpactZone {
  id: number;
  name: string;
  name_km: string;
  khan: string;
  lat: number;
  lng: number;
  elevation_m: number;
  local_dep_m: number;
  impact_prob: number;
  impact_pct: number;
  severity: 'Low' | 'Moderate' | 'High' | 'Critical' | string;
  predicted_depth_cm: number;
}

export interface RemoteTrafficSegment {
  name: string;
  highway: string;
  start: [number, number];
  end: [number, number];
  elevation_m: number;
  flood_cm: number;
  congestion: number;
  level: string;
  color: string;
  est_speed_kmh: number;
  moto_share: number;
  tuk_share: number;
  car_share: number;
}

export interface RemoteRouteOption {
  kind: 'dry' | 'fast' | 'alt';
  eta_min: number;
  distance_km: number;
  max_water_cm: number;
  flooded_segments: number;
  avg_congestion: number;
  coordinates: [number, number][];
  segment_congestion: number[];
}

export interface SeedPlace {
  kind: 'p' | 'h';
  id: number;
  name: string;
  name_km: string;
  sub?: string;
  ty?: 'M' | 'P' | 'K' | 'S';
  lat: number;
  lng: number;
  elevation_m: number;
}

export interface RemotePlace {
  id: number;
  name: string;
  name_km: string;
  category: string;
  subcategory: string;
  sub: string;
  address: string;
  lat: number;
  lng: number;
  elevation_m: number;
}

export interface OpenDataRoadContext {
  road_segment_id: string;
  osm_id: string;
  road_name: string;
  road_class: string;
  lat: number;
  lng: number;
  distance_from_query_m: number;
  fabdem_elevation_m: number;
  copernicus_elevation_m: number;
  fabdem_slope_deg: number;
  distance_to_river_m: number;
  distance_to_canal_m: number;
  distance_to_any_waterway_m: number;
  distance_to_waterbody_m: number;
  builtup_percentage: number;
  water_percentage: number;
  vegetation_percentage: number;
  flow_accumulation_mean: number;
  flow_accumulation_max: number;
  basin_factor: number;
}

export interface OpenDataSummary {
  project: string;
  metric_crs: string;
  indexed_road_segments: number;
  graph_nodes: number;
  graph_edges: number;
  sources: string[];
  boundary_area_km2: number;
  dem_datasets: string[];
  landcover_dataset: string;
  hydrology_dataset: string;
  rainfall_dataset: string;
}

async function getJson<T>(path: string, ttlMs = 0): Promise<T | null> {
  if (!CONFIG.apiBaseUrl) return null;
  const key = `GET:${cacheScope()}:${path}`;
  if (ttlMs > 0) {
    const cached = getCached<T>(key);
    if (cached !== undefined) return cached;
  }
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T | null>;

  const req = (async (): Promise<T | null> => {
    try {
      const res = await fetch(`${CONFIG.apiBaseUrl}${path}`, { headers: authHeaders() });
      if (!res.ok) return null;
      const data = (await res.json()) as T;
      if (ttlMs > 0 && data !== null) setCached(key, data, ttlMs);
      return data;
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, req);
  return req;
}

export const fetchRainNowcast = () => getJson<RainNowcastResponse>('/flood/rain', 10_000);
export const fetchFloodSpots = () => getJson<RemoteFloodSpot[]>('/flood/spots', 10_000);
export const fetchFloodImpact = (step = 0) => getJson<RemoteFloodImpactZone[]>(`/flood/impact?step=${step}`, 12_000);
export const fetchTrafficSegments = (step = 0) => getJson<RemoteTrafficSegment[]>(`/traffic/segments?step=${step}`, 12_000);
export const fetchSeedPlaces = () => getJson<SeedPlace[]>('/places/all', 300_000);
export const searchLivePlaces = (query: string, limit = 25) =>
  getJson<RemotePlace[]>(`/places/search?q=${encodeURIComponent(query.trim())}&limit=${limit}`, 30_000);
export const fetchNearbyPlaces = (lat: number, lng: number, category?: string, limit = 25) =>
  getJson<RemotePlace[]>(
    `/places/nearby?lat=${lat}&lng=${lng}&limit=${limit}${category ? `&category=${encodeURIComponent(category)}` : ''}`,
    30_000,
  );
export const fetchOpenDataNearest = (lat: number, lng: number) =>
  getJson<OpenDataRoadContext>(`/opendata/nearest?lat=${lat}&lng=${lng}`, 60_000);
export const fetchOpenDataSummary = () =>
  getJson<OpenDataSummary>('/opendata/summary', 300_000);

export async function planLiveRoute(body: {
  origin_lat: number;
  origin_lng: number;
  dest_lat: number;
  dest_lng: number;
  vehicle: string;
  step: number;
}): Promise<RemoteRouteOption[] | null> {
  if (!CONFIG.apiBaseUrl) return null;
  const key = `POST:${cacheScope()}:/routes/plan:${body.origin_lat.toFixed(5)},${body.origin_lng.toFixed(5)}->${body.dest_lat.toFixed(5)},${body.dest_lng.toFixed(5)}:${body.vehicle}:${body.step}`;
  const cached = getCached<RemoteRouteOption[]>(key);
  if (cached !== undefined) return cached;
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<RemoteRouteOption[] | null>;

  const req = (async (): Promise<RemoteRouteOption[] | null> => {
    try {
      const res = await fetch(`${CONFIG.apiBaseUrl}/routes/plan`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as RemoteRouteOption[];
      if (data?.length) setCached(key, data, 8_000);
      return data;
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, req);
  return req;
}

function getTelemetrySessionId(): string {
  try {
    const existing = sessionStorage.getItem('chrok-sid');
    if (existing) return existing;
    const id = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem('chrok-sid', id);
    return id;
  } catch {
    return 's-anon';
  }
}

/** Non-blocking real user action tracking stored in PostgreSQL + Redis on Railway. */
export function trackUserAction(
  action: string,
  payload: Record<string, unknown> = {},
  coords?: [number, number] | null,
): void {
  if (!CONFIG.apiBaseUrl) return;
  try {
    void fetch(`${CONFIG.apiBaseUrl}/events/track`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      keepalive: true,
      body: JSON.stringify({
        session_id: getTelemetrySessionId(),
        action,
        lat: coords ? coords[0] : null,
        lng: coords ? coords[1] : null,
        payload,
      }),
    }).catch(() => {});
  } catch {
    /* Never block UI on telemetry errors. */
  }
}
