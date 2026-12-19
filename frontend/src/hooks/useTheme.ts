import { useCallback, useSyncExternalStore } from 'react';
import type { ThemeName } from '../lib/map/constants';
import { getPreference, setPreference } from '../lib/platform/preferences';

export type ThemePref = 'system' | 'light' | 'dark';

const query = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

export function savedThemePref(): ThemePref {
  const pref = document.documentElement.dataset.themePref;
  if (pref === 'system' || pref === 'light' || pref === 'dark') return pref;
  const saved = getPreference('theme', '');
  if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  return 'system';
}

/** Resolves the effective map/UI theme ('light' | 'dark') from 'system' | 'light' | 'dark'. */
export function effectiveTheme(): ThemeName {
  const pref = savedThemePref();
  if (pref === 'light' || pref === 'dark') return pref;
  return query?.matches ? 'dark' : 'light';
}

function applyTheme(pref: ThemePref): void {
  const resolved: ThemeName = pref === 'system' ? (query?.matches ? 'dark' : 'light') : pref;
  document.documentElement.dataset.themePref = pref;
  document.documentElement.dataset.theme = resolved;
}

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-pref'] });
  const onOsChange = () => {
    if (savedThemePref() === 'system') applyTheme('system');
    listener();
  };
  query?.addEventListener('change', onOsChange);
  return () => {
    observer.disconnect();
    query?.removeEventListener('change', onOsChange);
  };
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, effectiveTheme);
  const pref = useSyncExternalStore(subscribe, savedThemePref);

  const setMode = useCallback((next: ThemePref) => {
    setPreference('theme', next);
    applyTheme(next);
  }, []);

  const toggle = useCallback(() => {
    const next: ThemePref = effectiveTheme() === 'dark' ? 'light' : 'dark';
    setPreference('theme', next);
    applyTheme(next);
  }, []);

  return { theme, pref, isDark: theme === 'dark', setMode, toggle };
}
