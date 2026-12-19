import type { Map as MapLibreMap, LngLatBoundsLike } from 'maplibre-gl';
import type { Layout, LatLng, RouteModel } from '../../types';
import { HOME_CAMERA } from './constants';

interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Camera framing. `getLayout()` reports the current drawer/sheet geometry. */
export function createCamera({ getMap, getLayout }: { getMap: () => MapLibreMap | null; getLayout: () => Layout }) {
  /* MapLibre applies padding after the target zoom, so the same left/bottom
     padding keeps pins centered in the visible area at every zoom level. */
  function framePadding(): Padding {
    const layout = getLayout();
    if (layout.wide) return { top: 0, right: 0, bottom: 0, left: layout.drawerOpen ? layout.drawerPx + 28 : 0 };
    return { top: 0, right: 0, bottom: Math.round(layout.sheetPx || 0), left: 0 };
  }

  function home(instant = false): void {
    const map = getMap();
    if (!map) return;
    const camera = { ...HOME_CAMERA, center: [...HOME_CAMERA.center] as [number, number], padding: framePadding() };
    if (instant) map.jumpTo(camera);
    else map.flyTo({ ...camera, duration: 900, essential: true });
  }

  function flyTo(latLng: LatLng, distance = 1): void {
    const map = getMap();
    if (!map) return;
    map.flyTo({
      center: [latLng[1], latLng[0]],
      zoom: distance < 1 ? 15.8 : 15.2,
      padding: framePadding(),
      duration: 750,
      essential: true,
    });
  }

  /* cameraForBounds with large asymmetric padding is unreliable (it can pick a
     wildly zoomed-out camera on tall tablets). Fit the route at padding 0, measure
     its projected box, scale that to the visible map rectangle, then let flyTo's
     padding move the route's centre into the strip right of the drawer. */
  function fitCamera(bounds: [[number, number], [number, number]], insets: Padding, pitch: number, bearing: number) {
    const map = getMap();
    if (!map) return null;
    let camera: ReturnType<MapLibreMap['cameraForBounds']>;
    try {
      camera = map.cameraForBounds(bounds as LngLatBoundsLike, { padding: 0, maxZoom: 15 });
    } catch {
      return null;
    }
    if (!camera || !camera.center || camera.zoom === undefined) return null;
    const original = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    let zoom = camera.zoom;
    try {
      map.jumpTo({ center: camera.center, zoom: camera.zoom, pitch, bearing });
      const [[west, south], [east, north]] = bounds;
      const points = [[west, south], [west, north], [east, south], [east, north]].map((corner) => map.project(corner as [number, number]));
      const width = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
      const height = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y));
      const mapWidth = map.getContainer().clientWidth || innerWidth;
      const mapHeight = map.getContainer().clientHeight || innerHeight;
      const availableW = Math.max(140, mapWidth - insets.left - insets.right);
      const availableH = Math.max(140, mapHeight - insets.top - insets.bottom);
      const scale = Math.max(0.3, Math.min(1, availableW / Math.max(1, width), availableH / Math.max(1, height)) * 0.92);
      zoom = Math.min(15, camera.zoom + Math.log2(scale));
    } catch {
      /* keep the unscaled zoom */
    }
    try {
      map.jumpTo(original);
    } catch {
      /* ignore */
    }
    return { center: camera.center, zoom };
  }

  function flyRoute(route: RouteModel | null): void {
    const map = getMap();
    if (!map || !route) return;
    const layout = getLayout();
    const kinds = route.availableKinds?.length ? route.availableKinds : (['dry', 'fast'] as const);
    const coordinates = kinds.flatMap((k) => route[k]).map(([lat, lng]) => [lng, lat] as [number, number]);
    const appHeight = layout.appHeight || innerHeight;
    /* Wide layouts frame the route in the strip right of the drawer. */
    const left = layout.wide ? Math.max(24, (layout.drawerOpen ? layout.drawerPx : 0) + 28) : 34;
    const right = layout.wide ? 100 : 34;
    const top = layout.wide ? 32 : Math.max(150, (layout.dirTopBottom || 160) + 20);
    const bottom = layout.wide ? 72 : Math.min(appHeight * 0.56, Math.max(180, (layout.sheetPx || appHeight * 0.4) + 30));
    const bounds = coordinates.reduce<[[number, number], [number, number]]>(
      (box, [lng, lat]) => [
        [Math.min(box[0][0], lng), Math.min(box[0][1], lat)],
        [Math.max(box[1][0], lng), Math.max(box[1][1], lat)],
      ],
      [[Infinity, Infinity], [-Infinity, -Infinity]],
    );
    const pitch = map.getPitch();
    const bearing = map.getBearing();
    const fit = fitCamera(bounds, { top, left, right, bottom }, pitch, bearing);
    if (!fit) return;
    map.flyTo({ center: fit.center, zoom: fit.zoom, padding: { top, left, right, bottom }, pitch, bearing, duration: 850, essential: true });
  }

  return { flyRoute, flyTo, home };
}
