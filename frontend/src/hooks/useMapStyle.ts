import { useCallback, useSyncExternalStore } from 'react';
import type { MapStyleId } from '../lib/map/customStyle';
import { getPreference, setPreference } from '../lib/platform/preferences';

const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

function readSavedStyle(): MapStyleId {
  const saved = getPreference('map-style', '');
  if (saved === 'osm') return 'osm';
  return 'monsoon';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMapStyle() {
  const style = useSyncExternalStore(subscribe, readSavedStyle);

  const setStyle = useCallback((next: MapStyleId) => {
    setPreference('map-style', next);
    notify();
  }, []);

  return { style, setStyle };
}
