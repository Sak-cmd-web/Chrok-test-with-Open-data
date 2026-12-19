import { createContext, useContext } from 'react';
import type { Copy } from '../../i18n';
import type { Lang, PlaceRecord, Ref, RouteKind, RouteModel } from '../../types';

/** Stable language/formatting context that does not change when forecast step or travel mode changes. */
export interface LocaleContextValue {
  lang: Lang;
  copy: Copy;
  resolve: (ref: Ref) => PlaceRecord;
  nameOf: (record: PlaceRecord) => string;
  /** Distance from "home" to a record, formatted for the active language. */
  distance: (record: PlaceRecord) => string;
  formatMeters: (meters: number) => string;
  clock: (minutesFromNow: number) => string;
  homeRev: number;
  floodRev: number;
}

/** What every panel needs to know about the current language and forecast step. */
export interface ViewContextValue extends LocaleContextValue {
  step: number;
  mode: number;
  eta: (route: RouteModel, kind: RouteKind, mode?: number) => number;
  maxWater: (route: RouteModel, kind: RouteKind) => number;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);
const ViewContext = createContext<ViewContextValue | null>(null);

export const LocaleProvider = LocaleContext.Provider;
export const ViewProvider = ViewContext.Provider;

export function useLocale(): LocaleContextValue {
  const locale = useContext(LocaleContext);
  const view = useContext(ViewContext);
  const value = locale ?? view;
  if (!value) throw new Error('useLocale must be used inside <LocaleProvider> or <ViewProvider>');
  return value;
}

export function useView(): ViewContextValue {
  const value = useContext(ViewContext);
  if (!value) throw new Error('useView must be used inside <ViewProvider>');
  return value;
}
