import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Icon } from '../../../components/Icon';
import type { IconName } from '../../../components/icons';
import type { ThemePref } from '../../../hooks/useTheme';
import { MAP_ATTRIBUTION } from '../../../lib/map/constants';
import type { MapStyleId } from '../../../lib/map/customStyle';
import type { Session } from '../../../services/session';
import type { AppState, Lang, Ref, RouteModel, View } from '../../../types';
import { useLocale, useView } from '../ViewContext';

const ATTRIBUTION_HTML = { __html: MAP_ATTRIBUTION };
const MODE_ICONS: IconName[] = ['moto', 'car', 'tuk', 'walk'];
const THEME_MODES: { id: ThemePref; key: 'themeSystem' | 'themeDay' | 'themeNight' }[] = [
  { id: 'system', key: 'themeSystem' },
  { id: 'light', key: 'themeDay' },
  { id: 'dark', key: 'themeNight' },
];
const MAP_STYLES_SEG: { id: MapStyleId; label: 'styleMonsoon' | 'styleOsm'; full: 'styleMonsoon' | 'styleOsmFull' }[] = [
  { id: 'monsoon', label: 'styleMonsoon', full: 'styleMonsoon' },
  { id: 'osm', label: 'styleOsm', full: 'styleOsmFull' },
];

interface TopBarProps {
  view: View;
  lang: Lang;
  query: string;
  searchPurpose: AppState['searchPurpose'];
  cur: Ref | null;
  route: RouteModel | null;
  dirMode: number;
  topRef: RefObject<HTMLDivElement | null>;
  dirTopRef: RefObject<HTMLDivElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  profileButtonRef: RefObject<HTMLButtonElement | null>;
  accountOpen: boolean;
  session: Session | null;
  themePref: ThemePref;
  mapStyle: MapStyleId;
  liquidGlassLevel: number;
  onBack: () => void;
  onGoHome: () => void;
  onSearchFocus: () => void;
  onQueryChange: (query: string) => void;
  onToggleLanguage: () => void;
  onSelectThemeMode: (mode: ThemePref) => void;
  onSelectMapStyle: (style: MapStyleId) => void;
  onChangeLiquidGlassLevel: (level: number) => void;
  onToggleAccount: () => void;
  onCloseAccount: () => void;
  onOpenLogin: () => void;
  onLogout: () => void;
  onSelectMode: (mode: number) => void;
  onEditDestination: () => void;
}

/** Floating search bar, profile menu, category chips, and the directions header. */
export const TopBar = memo(function TopBar(props: TopBarProps) {
  const { view, lang, query, searchPurpose, cur, route, dirMode, accountOpen, profileButtonRef, session } = props;
  const locale = useLocale();
  const { copy } = locale;
  const searching = view === 'search';
  const place = view === 'place' && cur;
  const logoutRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [profileDetailOpen, setProfileDetailOpen] = useState(false);

  /* Focus the first safe control when the menu opens; reset inline profile detail when closed. */
  useEffect(() => {
    if (accountOpen) {
      menuRef.current?.querySelector<HTMLButtonElement>('#profileRowBtn')?.focus();
    } else {
      setProfileDetailOpen(false);
    }
  }, [accountOpen]);

  /* Close on an outside press. The latest callback is read through a ref so the
     listener is not re-added (and focus not stolen) on every render. */
  const closeRef = useRef(props.onCloseAccount);
  closeRef.current = props.onCloseAccount;
  useEffect(() => {
    if (!accountOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !profileButtonRef.current?.contains(target)) closeRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [accountOpen, profileButtonRef]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    /* First Escape only leaves the field; the window handler then stages
       close-layers and back. */
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Enter') {
      document.getElementById('spanel')?.querySelector<HTMLButtonElement>('.row')?.click();
    }
  }, []);

  const openSearch = useCallback(() => {
    props.onSearchFocus();
    props.searchRef.current?.focus();
  }, [props.onSearchFocus, props.searchRef]);

  const searchActive = searching || Boolean(place);

  return (
    <div className="top" id="top" ref={props.topRef}>
      <div className={`search glass${searchActive ? ' searching' : ''}`} id="searchBar" hidden={view === 'dir' || view === 'nav'}>
        <button
          type="button"
          className={`nav-logo${searchActive ? ' collapsed' : ''}`}
          id="sMark"
          aria-label="Chrok"
          title="Chrok"
          aria-hidden={searchActive}
          tabIndex={searchActive ? -1 : 0}
          onClick={props.onGoHome}
        >
          <img src={`${import.meta.env.BASE_URL}chrok-logo.png`} alt="CHROK" height={32} />
        </button>

        <div className={`srch-box${searchActive ? ' open' : ''}`}>
          <button
            className="search-fab"
            type="button"
            aria-label={searchActive ? copy.back : copy.search}
            title={searchActive ? copy.back : copy.search}
            onClick={searchActive ? props.onBack : openSearch}
          >
            {searchActive ? (
              <Icon name="back" />
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
              </svg>
            )}
          </button>
          <input
            id="q"
            ref={props.searchRef}
            type="search"
            autoComplete="off"
            aria-label={searchPurpose === 'destination' ? copy.whereTo : copy.search}
            placeholder={searchPurpose === 'destination' ? copy.whereTo : copy.search}
            value={place ? locale.nameOf(locale.resolve(cur as Ref)) : query}
            onFocus={props.onSearchFocus}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>

        <div className="nav-actions">
          <button
            className="profile-btn"
            id="profileBtn"
            ref={props.profileButtonRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={accountOpen}
            aria-label={copy.menu}
            title={copy.menu}
            onClick={props.onToggleAccount}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <line x1="4" y1="6.5" x2="20" y2="6.5" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17.5" x2="20" y2="17.5" />
            </svg>
          </button>
        </div>
      </div>

      <div className="profile-menu glass" id="profileMenu" role="menu" ref={menuRef} hidden={!accountOpen}>
        <button
          type="button"
          className="profile-lang profile-switch"
          id="profileRowBtn"
          role="menuitem"
          {...(session ? { 'aria-expanded': profileDetailOpen } : {})}
          onClick={() => {
            if (!session) {
              props.onCloseAccount();
              props.onOpenLogin();
            } else {
              setProfileDetailOpen((v) => !v);
            }
          }}
        >
          <span className="profile-switch-label">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="8.5" r="3.5" />
              <path d="M5 20c1.2-3.5 4-5 7-5s5.8 1.5 7 5" />
            </svg>
            {copy.profile}
          </span>
          <span className="profile-sub-tag">
            {!session ? copy.login : session.mode === 'user' ? copy.signedIn : copy.demoAccess}
          </span>
        </button>
        {session && profileDetailOpen && (
          <div className="profile-menu-head">
            <span className="profile-avatar">C</span>
            <span>
              <b id="profileLabel">{session.mode === 'user' ? copy.signedIn : copy.demoAccess}</b>
              <small id="profileStatus">{session.mode === 'user' ? copy.accountSession : copy.demoSession}</small>
            </span>
          </div>
        )}
        <div className="glass-slider-card" id="glassBtn">
          <div className="glass-slider-head">
            <span className="profile-switch-label">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
                <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
              </svg>
              {copy.liquidGlass}
            </span>
            <span className={`glass-pill${props.liquidGlassLevel > 0 ? ' on' : ''}`}>
              {props.liquidGlassLevel}%
            </span>
          </div>
          <input
            type="range"
            className="glass-range"
            aria-label={copy.liquidGlass}
            min={0}
            max={100}
            step={1}
            value={props.liquidGlassLevel}
            onChange={(e) => props.onChangeLiquidGlassLevel(Number(e.target.value))}
          />
        </div>
        <div className="theme-seg lang-seg" id="lang" role="group" aria-label={copy.language} data-lang={lang}>
          <span
            className="theme-seg-thumb"
            aria-hidden="true"
            style={{
              transform: `translateX(${lang === 'km' ? 100 : 0}%)`,
            }}
          />
          <button
            type="button"
            role="menuitemradio"
            aria-checked={lang === 'en'}
            onClick={() => {
              if (lang !== 'en') props.onToggleLanguage();
            }}
          >
            English
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={lang === 'km'}
            onClick={() => {
              if (lang !== 'km') props.onToggleLanguage();
            }}
          >
            ភាសាខ្មែរ
          </button>
        </div>
        <div className="theme-seg" role="group" aria-label={copy.mapTheme} data-mode={props.themePref}>
          <span
            className="theme-seg-thumb"
            aria-hidden="true"
            style={{
              transform: `translateX(${THEME_MODES.findIndex((m) => m.id === props.themePref) * 100}%)`,
            }}
          />
          {THEME_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={props.themePref === m.id}
              onClick={() => props.onSelectThemeMode(m.id)}
            >
              {m.id === 'light' && <Icon name="sun" />}
              {m.id === 'dark' && <Icon name="moon" />}
              {copy[m.key]}
            </button>
          ))}
        </div>
        <div className="glass-slider-card style-seg-card" id="mapStyleMenu">
          <div className="glass-slider-head">
            <span className="profile-switch-label">
              <Icon name="layers" />
              {copy.mapStyle}
            </span>
            <span className="profile-sub-tag">
              {copy[MAP_STYLES_SEG.find((s) => s.id === props.mapStyle)?.full ?? 'styleMonsoon']}
            </span>
          </div>
          <div className="theme-seg lang-seg style-seg" role="group" aria-label={copy.mapStyle} data-style={props.mapStyle}>
            <span
              className="theme-seg-thumb"
              aria-hidden="true"
              style={{
                transform: `translateX(${props.mapStyle === 'osm' ? 100 : 0}%)`,
              }}
            />
            {MAP_STYLES_SEG.map((s) => (
              <button
                key={s.id}
                type="button"
                role="menuitemradio"
                aria-checked={props.mapStyle === s.id}
                title={copy[s.full]}
                onClick={() => props.onSelectMapStyle(s.id)}
              >
                {copy[s.label]}
              </button>
            ))}
          </div>
        </div>
        {session && (
          <button type="button" id="profileLogout" role="menuitem" ref={logoutRef} onClick={props.onLogout}>
            {copy.logout}
          </button>
        )}
        <div className="menu-credits" dangerouslySetInnerHTML={ATTRIBUTION_HTML} />
      </div>

      <div className="dir-top glass" id="dirTop" ref={props.dirTopRef} hidden={view !== 'dir'}>
        {view === 'dir' && route && cur && (
          <DirectionsHeader
            route={route}
            destination={cur}
            mode={dirMode}
            onBack={props.onBack}
            onSelectMode={props.onSelectMode}
            onEditDestination={props.onEditDestination}
          />
        )}
      </div>
    </div>
  );
});

interface DirectionsHeaderProps {
  route: RouteModel;
  destination: Ref;
  mode: number;
  onBack: () => void;
  onSelectMode: (mode: number) => void;
  onEditDestination: () => void;
}

const DirectionsHeader = memo(function DirectionsHeader({ route, destination, mode, onBack, onSelectMode, onEditDestination }: DirectionsHeaderProps) {
  const view = useView();
  const { copy } = view;
  return (
    <>
      <div className="dir-row">
        <button className="ibtn" id="dBack" aria-label={copy.back} onClick={onBack}>
          <Icon name="back" />
        </button>
        <div className="fields">
          <div className="field">
            <span
              className="d"
              style={{ background: 'var(--brand)', boxShadow: '0 0 0 3px color-mix(in srgb,var(--brand) 30%,transparent)' }}
            />
            {copy.yourLoc}
          </div>
          <button className="field" id="dTo" onClick={onEditDestination}>
            <span className="d" style={{ background: '#EA4335', borderRadius: '50% 50% 50% 0', transform: 'rotate(-45deg)' }} />
            {view.nameOf(view.resolve(destination))}
          </button>
        </div>
        <button className="ibtn" id="dSwap" aria-label={copy.swap} disabled>
          <Icon name="swap" />
        </button>
      </div>
      <div className="modes">
        {MODE_ICONS.map((icon, index) => {
          const minutes = route.placeholder ? null : view.eta(route, 'dry', index);
          return (
            <button
              key={icon}
              className="mode"
              aria-pressed={mode === index}
              aria-label={minutes !== null ? `${copy.modes[index]}, ${minutes} ${copy.min}` : copy.modes[index]}
              onClick={() => onSelectMode(index)}
            >
              <Icon name={icon} />
              {minutes !== null ? `${minutes} ${copy.min}` : '—'}
            </button>
          );
        })}
      </div>
    </>
  );
});
