import { Marker, type Map as MapLibreMap } from 'maplibre-gl';
import type { LatLng } from '../../types';

export interface MarkerOptions {
  title?: string;
  click?: () => void;
  z?: number;
  offset?: [number, number];
}

interface KeyedEntry {
  marker: Marker;
  element: HTMLDivElement;
  lat: number;
  lng: number;
  html: string;
  title: string;
  z: number;
  offsetX: number;
  offsetY: number;
  clickable: boolean;
  onClick?: () => void;
  seen: boolean;
}

function buildMarkerElement(
  html: string,
  options: MarkerOptions,
  onClickRef: () => (() => void) | undefined,
): HTMLDivElement {
  const element = document.createElement('div');
  element.className = 'chk-marker';
  element.innerHTML = html;
  if (options.title) {
    element.title = options.title;
    element.setAttribute('aria-label', options.title);
  }
  if (options.click) {
    element.tabIndex = 0;
    element.setAttribute('role', 'button');
  }
  element.addEventListener('click', (event) => {
    const fn = onClickRef();
    if (!fn) return;
    event.stopPropagation();
    fn();
  });
  element.addEventListener('keydown', (event) => {
    const fn = onClickRef();
    if (!fn) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      fn();
    }
  });
  element.style.zIndex = String(options.z || 0);
  return element;
}

/** DOM markers (flood labels, pins, route bubbles, the rider). */
export function createMarkerManager(getMap: () => MapLibreMap | null) {
  let markers: Marker[] = [];
  const keyed = new Map<string, KeyedEntry>();

  function add(latLng: LatLng, html: string, options: MarkerOptions = {}): Marker | null {
    const map = getMap();
    if (!map) return null;
    const click = options.click;
    const element = buildMarkerElement(html, options, () => click);
    const marker = new Marker({
      element,
      anchor: 'center',
      offset: options.offset || [0, 0],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })
      .setLngLat([latLng[1], latLng[0]])
      .addTo(map);
    markers.push(marker);
    return marker;
  }

  function beginSync(): void {
    keyed.forEach((entry) => {
      entry.seen = false;
    });
  }

  function sync(key: string, latLng: LatLng, html: string, options: MarkerOptions = {}): Marker | null {
    const map = getMap();
    if (!map) return null;
    const title = options.title || '';
    const z = options.z || 0;
    const offsetX = options.offset?.[0] ?? 0;
    const offsetY = options.offset?.[1] ?? 0;
    const clickable = Boolean(options.click);
    const existing = keyed.get(key);

    if (existing) {
      existing.seen = true;
      existing.onClick = options.click;
      if (existing.lat !== latLng[0] || existing.lng !== latLng[1]) {
        existing.marker.setLngLat([latLng[1], latLng[0]]);
        existing.lat = latLng[0];
        existing.lng = latLng[1];
      }
      if (existing.html !== html) {
        existing.element.innerHTML = html;
        existing.html = html;
      }
      if (existing.title !== title) {
        if (title) {
          existing.element.title = title;
          existing.element.setAttribute('aria-label', title);
        } else {
          existing.element.removeAttribute('title');
          existing.element.removeAttribute('aria-label');
        }
        existing.title = title;
      }
      if (existing.z !== z) {
        existing.element.style.zIndex = String(z);
        existing.z = z;
      }
      if (existing.offsetX !== offsetX || existing.offsetY !== offsetY) {
        existing.marker.setOffset([offsetX, offsetY]);
        existing.offsetX = offsetX;
        existing.offsetY = offsetY;
      }
      if (existing.clickable !== clickable) {
        if (clickable) {
          existing.element.tabIndex = 0;
          existing.element.setAttribute('role', 'button');
        } else {
          existing.element.removeAttribute('tabindex');
          existing.element.removeAttribute('role');
        }
        existing.clickable = clickable;
      }
      return existing.marker;
    }

    const entry: KeyedEntry = {
      marker: null as unknown as Marker,
      element: null as unknown as HTMLDivElement,
      lat: latLng[0],
      lng: latLng[1],
      html,
      title,
      z,
      offsetX,
      offsetY,
      clickable,
      onClick: options.click,
      seen: true,
    };
    const element = buildMarkerElement(html, options, () => entry.onClick);
    const marker = new Marker({
      element,
      anchor: 'center',
      offset: [offsetX, offsetY],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })
      .setLngLat([latLng[1], latLng[0]])
      .addTo(map);
    entry.element = element;
    entry.marker = marker;
    keyed.set(key, entry);
    return marker;
  }

  function endSync(): void {
    keyed.forEach((entry, key) => {
      if (entry.seen) return;
      try {
        entry.marker.remove();
      } catch {
        /* ignore */
      }
      keyed.delete(key);
    });
  }

  function clear(): void {
    markers.forEach((marker) => {
      try {
        marker.remove();
      } catch {
        /* ignore */
      }
    });
    markers = [];
    keyed.forEach((entry) => {
      try {
        entry.marker.remove();
      } catch {
        /* ignore */
      }
    });
    keyed.clear();
  }

  return { add, beginSync, clear, endSync, sync };
}

export type MarkerManager = ReturnType<typeof createMarkerManager>;
