import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { iconSvg } from '../../components/icons';
import { RAIN_CELLS } from '../../data/floodSpots';
import type { Copy } from '../../i18n';
import type { AppState, Layout, LatLng, NavRuntime, PlaceRecord, Ref, RouteKind, RouteModel } from '../../types';
import type { RouteService } from '../routeService';
import { ensureBuildings, setBuildingVisibility } from './buildings';
import { createCamera } from './camera';
import { HOME_CAMERA, MAP_BOUNDS, supportsWebGL, type ThemeName } from './constants';
import { getChrokMapStyle, getKhmerFontFaces, MAP_LIGHTS, type MapStyleId } from './customStyle';
import { ensureFloodLayers, stopRippleAnimation } from './floodLayer';
import { createMarkerManager } from './markers';
import { createNavigationSim, type Rider } from './navigationSim';
import { createRadar } from './radar';
import { cancelRouteAnimation, ensureRouteLayers } from './routeLayer';
import { createScene } from './scene';
import { ensureTrafficLayer, setTrafficVisibility, stopLiveTrafficPolling } from './traffic';

const STYLE_TIMEOUT_MS = 25000;

if (typeof window !== 'undefined') {
  try {
    setWorkerUrl(new URL(maplibreWorkerUrl, document.baseURI || window.location.href).href);
  } catch {
    setWorkerUrl(maplibreWorkerUrl);
  }
}

export interface MapEnv {
  getState: () => AppState;
  getNav: () => NavRuntime;
  getContainer: () => HTMLElement | null;
  getTheme: () => ThemeName;
  getMapStyle: () => MapStyleId;
  copy: () => Copy;
  nameOf: (record: PlaceRecord) => string;
  resolve: (ref: Ref) => PlaceRecord;
  routeService: RouteService;
  getLayout: () => Layout;
  onNavProgress: () => void;
  onFailed: () => void;
  callbacks: {
    openPlace: (ref: Ref) => void;
    selectRoute: (kind: RouteKind) => void;
    userPanned: () => void;
    mapClicked: (latLng?: LatLng) => void;
  };
}

/**
 * The only owner of the MapLibre instance. React talks to the map through this
 * facade and never touches MapLibre directly.
 */
export function createMapController(env: MapEnv) {
  let map: MapLibreMap | null = null;
  let ready = false;
  let failed = false;
  let baseTheme: ThemeName | null = null;
  let baseMapStyle: MapStyleId | null = null;
  let styleRequestId = 0;
  let watchdog = 0;
  let frameHandle = 0;
  let idleTimer = 0;
  let resizeObserver: ResizeObserver | null = null;
  let detachZoomListeners: (() => void) | null = null;
  let detachVisibilityListener: (() => void) | null = null;
  let compassNeedle: HTMLElement | null = null;
  let compassButton: HTMLElement | null = null;
  let lastCompassBearing = '';
  let lastCompassPressed: boolean | null = null;
  const rider: Rider = { marker: null, latLng: null };
  const getMap = () => map;

  const radar = createRadar(RAIN_CELLS);
  const markers = createMarkerManager(getMap);
  const camera = createCamera({ getMap, getLayout: env.getLayout });
  const sim = createNavigationSim({ getState: env.getState, getNav: env.getNav, getMap, rider, onProgress: env.onNavProgress });
  const scene = createScene({
    getState: env.getState,
    getNav: env.getNav,
    getMap,
    isReady: () => ready,
    markers,
    rider,
    radar,
    routeService: env.routeService,
    copy: env.copy,
    nameOf: env.nameOf,
    resolve: env.resolve,
    callbacks: env.callbacks,
  });

  const showFallback = () => {
    const element = env.getContainer();
    if (element) element.innerHTML = `<div class="map-fallback">${iconSvg('cube')}<b>${env.copy().mapUnavailable}</b></div>`;
  };

  function stopLoop(): void {
    if (frameHandle) {
      cancelAnimationFrame(frameHandle);
      frameHandle = 0;
    }
    if (idleTimer) {
      window.clearTimeout(idleTimer);
      idleTimer = 0;
    }
  }

  function prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  function runNavFrame(timestamp: number): void {
    frameHandle = 0;
    if (!map || (typeof document !== 'undefined' && document.hidden)) return;
    const state = env.getState();
    const nav = env.getNav();
    if (state.view === 'nav' && nav.path) {
      const active = sim.tick(timestamp);
      if (env.getState().view === 'nav' && env.getNav().path) {
        if (active) {
          frameHandle = requestAnimationFrame(runNavFrame);
        } else {
          idleTimer = window.setTimeout(() => {
            idleTimer = 0;
            scheduleLoop();
          }, 100);
        }
        return;
      }
    }
    scheduleLoop();
  }

  function runRadarFrame(timestamp: number): void {
    frameHandle = 0;
    if (!map || !ready || (typeof document !== 'undefined' && document.hidden)) return;
    if (!radar.isVisible()) return;
    radar.tick(map, timestamp);
    scheduleLoop();
  }

  function scheduleLoop(immediateNav = false): void {
    if (!map) return;
    if (typeof document !== 'undefined' && document.hidden) {
      stopLoop();
      return;
    }
    const state = env.getState();
    const nav = env.getNav();
    const inNav = state.view === 'nav' && Boolean(nav.path);
    const radarOn = ready && radar.isVisible() && !prefersReducedMotion();

    if (inNav) {
      if (immediateNav && idleTimer) {
        window.clearTimeout(idleTimer);
        idleTimer = 0;
      }
      if (!frameHandle && !idleTimer) {
        frameHandle = requestAnimationFrame(runNavFrame);
      }
      return;
    }

    if (radarOn) {
      if (!frameHandle && !idleTimer) {
        idleTimer = window.setTimeout(() => {
          idleTimer = 0;
          if (!map || (typeof document !== 'undefined' && document.hidden)) return;
          if (env.getState().view === 'nav' && env.getNav().path) {
            scheduleLoop(true);
          } else if (ready && radar.isVisible() && !prefersReducedMotion()) {
            frameHandle = requestAnimationFrame(runRadarFrame);
          }
        }, 100);
      }
      return;
    }

    stopLoop();
  }

  function wakeNav(): void {
    if (env.getState().view === 'nav' && env.getNav().path) {
      scheduleLoop(true);
    }
  }

  function fallback(): void {
    if (failed) return;
    failed = true;
    ready = false;
    clearTimeout(watchdog);
    stopLoop();
    stopLiveTrafficPolling();
    stopRippleAnimation();
    cancelRouteAnimation();
    detachVisibilityListener?.();
    detachVisibilityListener = null;
    detachZoomListeners?.();
    detachZoomListeners = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (map) {
      try {
        map.remove();
      } catch {
        /* ignore */
      }
      map = null;
    }
    markers.clear();
    rider.marker = null;
    showFallback();
    env.onFailed();
  }

  function updateCompass(): void {
    if (!map) return;
    if (!compassNeedle || !compassNeedle.isConnected) {
      compassNeedle = document.getElementById('cmpS');
      if (compassNeedle) compassNeedle.style.transformOrigin = '12px 12px';
      lastCompassBearing = '';
    }
    if (compassNeedle) {
      const bearing = (-map.getBearing()).toFixed(2);
      if (bearing !== lastCompassBearing) {
        compassNeedle.style.transform = `rotate(${bearing}deg)`;
        lastCompassBearing = bearing;
      }
    }
    if (!compassButton || !compassButton.isConnected) {
      compassButton = document.getElementById('compass');
      lastCompassPressed = null;
    }
    if (compassButton) {
      const pressed = map.getPitch() > 8;
      if (pressed !== lastCompassPressed) {
        compassButton.setAttribute('aria-pressed', String(pressed));
        lastCompassPressed = pressed;
      }
    }
  }

  function draw(): void {
    if (!map && !init()) return;
    scene.draw();
    scheduleLoop();
  }

  function onStyleLoad(): void {
    if (!map || !baseTheme || !baseMapStyle) return;
    if (!map.getSource('openmaptiles')) return;
    clearTimeout(watchdog);
    const { lay, T } = env.getState();
    try {
      if (typeof map.setFontFaces === 'function' && !map.getFontFaces()) {
        map.setFontFaces(getKhmerFontFaces());
      }
    } catch {
      /* ignore font-faces runtime fallback errors */
    }
    if (baseMapStyle !== 'osm') {
      try {
        map.setLight(MAP_LIGHTS[baseTheme]);
      } catch {
        /* ignore */
      }
    }
    radar.reset();
    ensureBuildings(map, baseTheme, lay.b3d);
    try {
      radar.ensureLayer(map, T);
    } catch {
      /* ignore radar init errors */
    }
    ensureFloodLayers(map);
    ensureTrafficLayer(map, T, lay.traffic);
    ensureRouteLayers(map);
    ready = true;
    setBuildingVisibility(map, lay.b3d);
    draw();
    updateCompass();
  }

  function applyThemeStyle(styleId: MapStyleId, theme: ThemeName): void {
    const reqId = ++styleRequestId;
    void getChrokMapStyle(styleId, theme).then((resolved) => {
      if (!map || reqId !== styleRequestId || baseMapStyle !== styleId || baseTheme !== theme) return;
      try {
        map.setStyle(resolved, { diff: false });
      } catch (error) {
        console.warn('[Chrok] style apply failed:', error instanceof Error ? error.message : error);
      }
    });
  }

  function init(): boolean {
    if (map) return true;
    if (failed) return false;
    const element = env.getContainer();
    if (!element) return false;
    if (!supportsWebGL()) {
      failed = true;
      showFallback();
      env.onFailed();
      return false;
    }
    baseTheme = env.getTheme();
    baseMapStyle = env.getMapStyle();
    try {
      map = new MapLibreMap({
        container: element,
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: 'background',
              type: 'background',
              paint: { 'background-color': baseTheme === 'dark' ? '#091220' : '#ECF1F7' },
            },
          ],
        },
        ...HOME_CAMERA,
        center: [...HOME_CAMERA.center] as [number, number],
        canvasContextAttributes: { antialias: true },
        minZoom: 10,
        maxZoom: 19,
        maxPitch: 80,
        maxBounds: MAP_BOUNDS,
        attributionControl: false,
        dragRotate: true,
        pitchWithRotate: true,
        renderWorldCopies: false,
        fadeDuration: 200,
      });
    } catch (error) {
      console.warn('[Chrok] MapLibre failed to start:', error instanceof Error ? error.message : error);
      fallback();
      return false;
    }
    const instance = map;
    instance.on('style.load', onStyleLoad);
    applyThemeStyle(baseMapStyle, baseTheme);
    instance.on('error', (event) => {
      if (event?.error) console.warn('[Chrok] MapLibre:', event.error.message || event.error);
    });
    /* OpenFreeMap Dark references a wood-pattern sprite that its sprite sheet
       omits. A transparent 1x1 fallback keeps the style warning-free. */
    instance.on('styleimagemissing', (event) => {
      if (!map || map.hasImage(event.id)) return;
      try {
        map.addImage(event.id, { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) }, { pixelRatio: 1 });
      } catch {
        /* ignore */
      }
    });
    instance.on('dragstart', () => {
      env.callbacks.userPanned();
      wakeNav();
    });
    const canvasContainer = instance.getCanvasContainer();
    const onWheel = () => {
      if (env.getState().view === 'nav') {
        sim.notifyUserZoom(450);
        wakeNav();
      }
    };
    const onDblClick = () => {
      if (env.getState().view === 'nav') {
        sim.notifyUserZoom(500);
        wakeNav();
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      if (env.getState().view === 'nav' && e.touches.length >= 2) {
        sim.setMultiTouch(true);
        wakeNav();
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) sim.setMultiTouch(false);
    };
    canvasContainer.addEventListener('wheel', onWheel, { passive: true });
    canvasContainer.addEventListener('dblclick', onDblClick, { passive: true });
    canvasContainer.addEventListener('touchstart', onTouchStart, { passive: true });
    canvasContainer.addEventListener('touchend', onTouchEnd, { passive: true });
    canvasContainer.addEventListener('touchcancel', onTouchEnd, { passive: true });
    detachZoomListeners = () => {
      canvasContainer.removeEventListener('wheel', onWheel);
      canvasContainer.removeEventListener('dblclick', onDblClick);
      canvasContainer.removeEventListener('touchstart', onTouchStart);
      canvasContainer.removeEventListener('touchend', onTouchEnd);
      canvasContainer.removeEventListener('touchcancel', onTouchEnd);
    };
    instance.on('zoomstart', (e) => {
      if (!e.originalEvent) return;
      if (env.getState().view === 'nav') {
        sim.notifyUserZoom(450);
        wakeNav();
      }
    });
    instance.on('zoomend', () => {
      if (env.getState().view === 'nav') sim.syncZoom();
    });
    instance.on('click', (event) => {
      const targetEl = event.originalEvent?.target as HTMLElement | null;
      if (targetEl && targetEl.closest('.maplibregl-marker')) return;
      env.callbacks.mapClicked([event.lngLat.lat, event.lngLat.lng]);
    });
    instance.on('rotate', () => {
      updateCompass();
      wakeNav();
    });
    instance.on('pitch', updateCompass);
    resizeObserver = new ResizeObserver(() => map?.resize());
    resizeObserver.observe(element);
    watchdog = window.setTimeout(() => {
      if (!ready && map && !failed) fallback();
    }, STYLE_TIMEOUT_MS);
    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        scheduleLoop(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    detachVisibilityListener = () => document.removeEventListener('visibilitychange', onVisibilityChange);
    scheduleLoop();
    return true;
  }

  /** Swap the basemap when the effective theme or map style changed. */
  function syncTheme(): void {
    if (!map) return;
    const wantedTheme = env.getTheme();
    const wantedStyle = env.getMapStyle();
    if (wantedTheme === baseTheme && wantedStyle === baseMapStyle) return;
    baseTheme = wantedTheme;
    baseMapStyle = wantedStyle;
    ready = false;
    radar.reset();
    scheduleLoop();
    applyThemeStyle(wantedStyle, wantedTheme);
  }

  function destroy(): void {
    clearTimeout(watchdog);
    stopLoop();
    stopLiveTrafficPolling();
    stopRippleAnimation();
    cancelRouteAnimation();
    detachVisibilityListener?.();
    detachVisibilityListener = null;
    detachZoomListeners?.();
    detachZoomListeners = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    markers.clear();
    if (map) {
      try {
        map.remove();
      } catch {
        /* ignore */
      }
    }
    map = null;
    ready = false;
  }

  return {
    applyBuildingVisibility: () => map && setBuildingVisibility(map, env.getState().lay.b3d),
    applyTrafficVisibility: () => map && setTrafficVisibility(map, env.getState().lay.traffic),
    beginNavigation(): boolean {
      if (!map && !init()) return false;
      sim.begin();
      scheduleLoop(true);
      return true;
    },
    destroy,
    draw,
    flyRoute: (route: RouteModel | null) => camera.flyRoute(route),
    flyTo: (latLng: LatLng, distance?: number) => camera.flyTo(latLng, distance),
    home: (instant?: boolean) => camera.home(instant),
    init,
    isFailed: () => failed,
    resetCompass(): void {
      map?.easeTo({ bearing: 0, pitch: map.getPitch() > 8 ? 0 : 52, duration: 650, essential: true });
    },
    enterCompass(bearing = 0): void {
      map?.easeTo({ bearing, pitch: 52, duration: 650, essential: true });
    },
    resetNorth(): void {
      map?.easeTo({ bearing: 0, pitch: 0, duration: 650, essential: true });
    },
    resize: () => map?.resize(),
    syncTheme,
    updateCompass,
  };
}

export type MapController = ReturnType<typeof createMapController>;
