import { useCallback, useSyncExternalStore } from 'react';
import { getPreference, setPreference } from '../lib/platform/preferences';

export type GlassMode = 'on' | 'off';

/** Default Liquid Glass 0% (OFF) on Android phones/tablets, and 50% for iOS, iPadOS, macOS, and Windows. */
export function defaultGlassLevelForPlatform(): number {
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) {
    return 0;
  }
  return 50;
}

export function defaultGlassForPlatform(): GlassMode {
  return defaultGlassLevelForPlatform() > 0 ? 'on' : 'off';
}

function clampLevel(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Explicit data-glass-level or saved user preference wins; migrates legacy 'on'/'off' values. */
export function effectiveGlassLevel(): number {
  const attr = document.documentElement.dataset.glassLevel;
  if (attr !== undefined && attr !== '') {
    const parsed = Number(attr);
    if (Number.isFinite(parsed)) return clampLevel(parsed);
  }
  const saved = getPreference('glass', '');
  if (saved === 'on') return 100;
  if (saved === 'off') return 0;
  if (saved !== '') {
    const parsed = Number(saved);
    if (Number.isFinite(parsed)) return clampLevel(parsed);
  }
  return defaultGlassLevelForPlatform();
}

export function applyGlassLevel(level: number): void {
  const clamped = clampLevel(level);
  const root = document.documentElement;
  root.dataset.glassLevel = String(clamped);
  root.dataset.glass = clamped === 0 ? 'off' : 'on';
  root.style.setProperty('--glass-level', String(clamped / 100));
}

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-glass', 'data-glass-level'],
  });
  return () => observer.disconnect();
}

export function useLiquidGlass() {
  const level = useSyncExternalStore(subscribe, effectiveGlassLevel);
  const setLevel = useCallback((next: number) => {
    const clamped = clampLevel(next);
    setPreference('glass', String(clamped));
    applyGlassLevel(clamped);
  }, []);
  const toggle = useCallback(() => {
    setLevel(effectiveGlassLevel() === 0 ? 100 : 0);
  }, [setLevel]);
  return { level, enabled: level > 0, setLevel, toggle };
}
