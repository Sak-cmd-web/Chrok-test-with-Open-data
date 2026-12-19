import type { AppState, Lang, LayerName, Ref, RouteKind, RouteModel } from '../../types';

export function createInitialState(lang: Lang): AppState {
  return {
    lang,
    T: 0,
    mode: 0,
    view: 'explore',
    cat: -1,
    cur: null,
    sel: 'dry',
    R: null,
    follow: true,
    saved: {},
    alertsOn: {},
    lay: { flood: true, radar: true, places: true, shelters: true, b3d: true, traffic: false },
    showLay: false,
    drawerOpen: false,
    query: '',
    searchPurpose: 'place',
    searchReturn: 'explore',
  };
}

export type Action =
  | { type: 'toggleLanguage' }
  | { type: 'setStep'; step: number }
  | { type: 'selectCategory'; index: number; wide: boolean }
  | { type: 'setRoute'; kind: RouteKind }
  | { type: 'setMode'; mode: number }
  | { type: 'toggleLayer'; name: LayerName }
  | { type: 'toggleLayerPanel' }
  | { type: 'closeLayerPanel' }
  | { type: 'setDrawer'; open: boolean }
  | { type: 'openPlace'; ref: Ref; wide: boolean }
  | { type: 'openDirections'; ref: Ref; route: RouteModel; sel?: RouteKind; wide: boolean }
  | { type: 'updateRoute'; route: RouteModel }
  | { type: 'updateNavRoute'; route: RouteModel }
  | { type: 'startNavigation' }
  | { type: 'exitNavigation'; wide: boolean }
  | { type: 'back'; wide: boolean }
  | { type: 'goHome' }
  | { type: 'enterSearch'; purpose: AppState['searchPurpose']; returnTo: AppState['searchReturn'] }
  | { type: 'setQuery'; query: string }
  | { type: 'toggleSaved' }
  | { type: 'toggleAlert' }
  | { type: 'setFollow'; follow: boolean };

const openDrawerIfWide = (state: AppState, wide: boolean): boolean => (wide ? true : state.drawerOpen);

function apply(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'toggleLanguage':
      return { ...state, lang: state.lang === 'en' ? 'km' : 'en' };
    case 'setStep':
      return { ...state, T: action.step };
    case 'selectCategory':
      return {
        ...state,
        cat: state.cat === action.index ? -1 : action.index,
        drawerOpen: openDrawerIfWide(state, action.wide),
      };
    case 'setRoute':
      return { ...state, sel: action.kind };
    case 'setMode':
      return { ...state, mode: action.mode };
    case 'toggleLayer':
      return { ...state, lay: { ...state.lay, [action.name]: !state.lay[action.name] } };
    case 'toggleLayerPanel':
      return { ...state, showLay: !state.showLay };
    case 'closeLayerPanel':
      return { ...state, showLay: false };
    case 'setDrawer':
      return { ...state, drawerOpen: action.open };
    case 'openPlace':
      return {
        ...state,
        cur: action.ref,
        view: 'place',
        searchPurpose: 'place',
        searchReturn: 'explore',
        showLay: false,
        drawerOpen: openDrawerIfWide(state, action.wide),
      };
    case 'openDirections': {
      const kinds = action.route.availableKinds;
      const sel = action.sel ?? (kinds.includes('dry') ? 'dry' : (kinds[0] ?? 'dry'));
      return {
        ...state,
        cur: action.ref,
        R: action.route,
        sel,
        view: 'dir',
        searchPurpose: 'place',
        searchReturn: 'explore',
        showLay: false,
        drawerOpen: openDrawerIfWide(state, action.wide),
      };
    }
    case 'updateRoute': {
      if (state.view !== 'dir') return state;
      const kinds = action.route.availableKinds;
      const sel = kinds.includes(state.sel) ? state.sel : (kinds[0] ?? 'dry');
      return { ...state, R: action.route, sel };
    }
    case 'updateNavRoute':
      return state.view === 'nav' ? { ...state, R: action.route } : state;
    case 'startNavigation':
      return { ...state, view: 'nav', follow: true };
    case 'exitNavigation':
      return { ...state, view: 'dir', follow: true, drawerOpen: openDrawerIfWide(state, action.wide) };
    case 'back': {
      const drawerOpen = openDrawerIfWide(state, action.wide);
      if (state.view === 'nav') return { ...state, view: 'dir', follow: true, drawerOpen };
      if (state.view === 'search' && state.searchPurpose === 'destination' && state.searchReturn === 'dir' && state.cur && state.R) {
        return { ...state, view: 'dir', query: '', searchPurpose: 'place', searchReturn: 'explore', drawerOpen };
      }
      if (state.view === 'dir' && state.cur && state.cur.kind !== 'p') return { ...state, view: 'place', drawerOpen };
      return {
        ...state,
        view: 'explore',
        cur: null,
        R: null,
        query: '',
        searchPurpose: 'place',
        searchReturn: 'explore',
        drawerOpen,
      };
    }
    case 'goHome':
      return {
        ...state,
        view: 'explore',
        cat: -1,
        cur: null,
        R: null,
        query: '',
        searchPurpose: 'place',
        searchReturn: 'explore',
        showLay: false,
      };
    case 'enterSearch':
      return state.view === 'nav'
        ? state
        : { ...state, view: 'search', query: '', searchPurpose: action.purpose, searchReturn: action.returnTo };
    case 'setQuery':
      return { ...state, view: 'search', query: action.query };
    case 'toggleSaved': {
      if (!state.cur) return state;
      const key = state.cur.kind + state.cur.i;
      return { ...state, saved: { ...state.saved, [key]: !state.saved[key] } };
    }
    case 'toggleAlert': {
      if (!state.cur) return state;
      return { ...state, alertsOn: { ...state.alertsOn, [state.cur.i]: !state.alertsOn[state.cur.i] } };
    }
    case 'setFollow':
      return { ...state, follow: action.follow };
    default:
      return state;
  }
}

/** Search and navigation hide the layer button, so an open panel would have no way to close. */
export function reducer(state: AppState, action: Action): AppState {
  const next = apply(state, action);
  return (next.view === 'search' || next.view === 'nav') && next.showLay ? { ...next, showLay: false } : next;
}
