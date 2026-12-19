import type { Map as MapLibreMap } from 'maplibre-gl';
import { iconSvg } from '../../components/icons';
import { HOME, SHICON, places, shelters } from '../../data/places';
import { spots } from '../../data/floodSpots';
import type { Copy } from '../../i18n';
import type { AppState, NavRuntime, PlaceRecord, Ref, RouteKind, ShelterType } from '../../types';
import { levelOf } from '../floodRisk';
import { alongPath, routeMidpoint } from '../geometry';
import type { RouteService } from '../routeService';
import { setBuildingVisibility } from './buildings';
import { updateFlood } from './floodLayer';
import type { MarkerManager } from './markers';
import type { createRadar } from './radar';
import type { Rider } from './navigationSim';
import { routeTrafficTone, updateRoutes } from './routeLayer';
import { ensureTrafficLayer } from './traffic';

import type { LatLng } from '../../types';

const SHELTER_COLORS: Record<ShelterType, string> = { P: '#1A73E8', K: '#E37400', M: '#9334E6' };

interface ScenePalette {
  brand: string;
  halo: string;
  alt: string;
  safe: string;
  watch: string;
  avoid: string;
}

let cachedThemeAttr = '';
let cachedPalette: ScenePalette | null = null;
const midpointCache = new WeakMap<LatLng[], LatLng>();

function getPalette(): ScenePalette {
  const themeAttr = document.documentElement.dataset.theme || 'default';
  if (cachedPalette && cachedThemeAttr === themeAttr) return cachedPalette;
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback = '#888') => styles.getPropertyValue(name).trim() || fallback;
  cachedThemeAttr = themeAttr;
  cachedPalette = {
    brand: read('--brand'),
    halo: read('--route-halo'),
    alt: read('--mute'),
    safe: read('--flood-safe', '') || read('--dry'),
    watch: read('--flood-watch', '') || read('--amber'),
    avoid: read('--flood-avoid', '') || read('--crimson'),
  };
  return cachedPalette;
}

function cachedMidpoint(pts: LatLng[]): LatLng {
  let mid = midpointCache.get(pts);
  if (!mid) {
    mid = routeMidpoint(pts);
    midpointCache.set(pts, mid);
  }
  return mid;
}

export interface SceneEnv {
  getState: () => AppState;
  getNav: () => NavRuntime;
  getMap: () => MapLibreMap | null;
  isReady: () => boolean;
  markers: MarkerManager;
  rider: Rider;
  radar: ReturnType<typeof createRadar>;
  routeService: RouteService;
  copy: () => Copy;
  nameOf: (record: PlaceRecord) => string;
  resolve: (ref: Ref) => PlaceRecord;
  callbacks: { openPlace: (ref: Ref) => void; selectRoute: (kind: RouteKind) => void };
}

/**
 * Draws everything the dashboard state implies on the map: overlay layers,
 * flood labels, landmark and shelter pins, route bubbles, and the rider.
 */
export function createScene(env: SceneEnv) {
  const { markers, rider, radar, routeService } = env;
  let wasRiding = false;

  function draw(): void {
    const map = env.getMap();
    if (!map) return;
    const state = env.getState();
    const nav = env.getNav();
    const copy = env.copy();
    const { view, cat, cur, R: route, sel, T: step } = state;
    const palette = getPalette();
    const { brand, alt, safe, watch, avoid } = palette;
    const colors = { safe, watch, avoid };

    const showFlood = state.lay.flood && !(view === 'explore' && cat >= 0 && cat !== 3);
    const routesOn = Boolean(route && (view === 'dir' || view === 'nav'));

    if (env.isReady()) {
      radar.setVisible(map, state.lay.radar && view !== 'nav' && view !== 'place', step);
      ensureTrafficLayer(map, step, state.lay.traffic);
      updateFlood(map, { show: showFlood, colors, spots, step, selectedIndex: cur && cur.kind === 's' ? cur.i : -1 });
      setBuildingVisibility(map, state.lay.b3d);
      updateRoutes(map, { routesOn, route, view, selected: sel, step, colors: palette, maxWater: routeService.maxWater });
    }

    markers.beginSync();

    if (showFlood && view !== 'nav' && view !== 'dir') {
      spots.forEach((spot, index) => {
        const depth = spot.d[step];
        const color = colors[levelOf(depth)];
        const selected = cur && cur.kind === 's' && cur.i === index;
        const ring = selected ? `box-shadow:0 0 0 4px color-mix(in srgb,${color} 30%,transparent)` : '';
        markers.sync(`flood:${index}`, spot.p, `<span class="flood-lbl" style="--c:${color};${ring}">${depth} cm</span>`, {
          click: () => env.callbacks.openPlace({ kind: 's', i: index }),
          title: `${env.nameOf(spot)} · ${depth} cm`,
          z: 200 + index,
        });
      });
    }

    if (state.lay.places && (view === 'explore' || view === 'search')) {
      places.forEach((place, index) => {
        if (index === 0 || (view === 'explore' && cat >= 0)) return;
        const selected = cur && cur.kind === 'p' && cur.i === index;
        markers.sync(`place:${index}`, place.p, `<span class="map-pin place${selected ? ' on' : ''}">${iconSvg('pin')}</span>`, {
          click: () => env.callbacks.openPlace({ kind: 'p', i: index }),
          title: env.nameOf(place),
          z: 320 + index,
        });
      });
    }

    if (state.lay.shelters) {
      shelters.forEach((shelter, index) => {
        const visible = view === 'explore' && (cat < 0 || cat === 0 || (cat === 1 && shelter.ty === 'P') || (cat === 2 && shelter.ty === 'K'));
        if (!visible) return;
        const selected = cur && cur.kind === 'h' && cur.i === index;
        markers.sync(
          `shelter:${index}`,
          shelter.p,
          `<span class="map-pin${selected ? ' on' : ''}" style="--c:${SHELTER_COLORS[shelter.ty]}">${iconSvg(SHICON[shelter.ty] as 'mall' | 'fuel' | 'market')}</span>`,
          { click: () => env.callbacks.openPlace({ kind: 'h', i: index }), title: env.nameOf(shelter), z: 340 + index },
        );
      });
    }

    if (routesOn && route) {
      const available = route.availableKinds?.length ? route.availableKinds : (['dry', 'fast'] as RouteKind[]);
      if (view === 'dir' && !route.placeholder) {
        available.forEach((kind, idx) => {
          const pts = route[kind];
          if (!pts || pts.length < 2) return;
          const water = routeService.maxWater(route, kind, step);
          const congs = kind === 'dry' ? route.congD : kind === 'fast' ? route.congF : route.congA;
          const fallbackTone = kind === 'dry' ? brand : water >= 25 ? avoid : water >= 10 ? watch : alt;
          const tone = routeTrafficTone(congs, fallbackTone);
          const minutes = routeService.eta(route, kind, step, state.mode);
          const label = kind === 'dry' ? copy.best : kind === 'fast' ? copy.fastest : copy.altRoute;
          markers.sync(
            `route:${kind}`,
            cachedMidpoint(pts),
            `<button class="route-bub${kind === sel ? ' on' : ''}" style="--c:${tone}" aria-pressed="${kind === sel}" aria-label="${label}, ${minutes} ${copy.min}"><b>${minutes} ${copy.min}</b><small>${copy[levelOf(water)]}</small></button>`,
            { click: () => env.callbacks.selectRoute(kind), title: label, offset: [0, -12 - idx * 4], z: kind === sel ? 560 : 520 + idx },
          );
        });
      }
      const selCongs = sel === 'dry' ? route.congD : sel === 'fast' ? route.congF : route.congA;
      const destTone = routeTrafficTone(selCongs, '#EA4335');
      const destination = cur ? env.resolve(cur).p : route[sel][route[sel].length - 1];
      markers.sync('dest', destination, `<span class="dest-pin" style="--c:${destTone}">${iconSvg('flag')}</span>`, {
        title: cur ? env.nameOf(env.resolve(cur)) : '',
        z: 1200,
      });
    } else if (cur && view === 'place' && cur.kind !== 's') {
      const target = env.resolve(cur);
      markers.sync('dest', target.p, `<span class="dest-pin">${iconSvg(cur.kind === 'p' ? 'pin' : 'shelter')}</span>`, {
        title: env.nameOf(target),
        z: 1200,
      });
    }

    const riding = Boolean(view === 'nav' && nav.path);
    const hadRider = Boolean(rider.marker);
    /* Always anchor the blue dot to the user's real live GPS position (HOME); during active riding, navigationSim drives smooth rider.latLng. */
    const riderPos: LatLng = riding && hadRider && rider.latLng ? rider.latLng : [HOME[0], HOME[1]];
    rider.latLng = riderPos;
    rider.marker = markers.sync(
      'rider',
      riderPos,
      `<div class="me-mark"><span class="me-halo"></span>${riding ? '<span class="me-arrow-wrap"><i class="me-arrow"></i></span>' : ''}<span class="me-dot"></span></div>`,
      { title: copy.yourLoc, z: 1000 },
    );
    if (riding && nav.path && rider.marker && (!hadRider || !wasRiding)) {
      const position = alongPath(nav.path, nav.progress);
      const arrow = rider.marker.getElement()?.querySelector<HTMLElement>('.me-arrow-wrap');
      if (arrow) arrow.style.transform = `rotate(${position.bear}deg)`;
    }
    wasRiding = riding;

    markers.endSync();
  }

  return { draw };
}
