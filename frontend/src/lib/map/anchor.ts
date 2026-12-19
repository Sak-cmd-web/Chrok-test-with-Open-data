import type { Map as MapLibreMap } from 'maplibre-gl';

/**
 * Overlay anchor: above the basemap's 3D massing and road network but below the
 * label symbols, so flood/rain paint streets without covering place names.
 */
export function labelAnchorId(map: MapLibreMap): string | undefined {
  try {
    const layers = map.getStyle().layers || [];
    let lastLine = -1;
    let firstSymbol: string | undefined;
    for (let i = 0; i < layers.length; i += 1) {
      const layer = layers[i];
      if (layer.type === 'symbol' && firstSymbol === undefined) {
        firstSymbol = layer.id;
      } else if (layer.type === 'line') {
        lastLine = i;
      }
    }
    if (lastLine >= 0) {
      for (let i = lastLine + 1; i < layers.length; i += 1) {
        if (layers[i].type === 'symbol') return layers[i].id;
      }
    }
    return firstSymbol;
  } catch {
    return undefined;
  }
}
