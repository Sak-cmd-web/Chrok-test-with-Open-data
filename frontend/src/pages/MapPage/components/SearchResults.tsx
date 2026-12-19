import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { formatDistance } from '../../../i18n';
import { distanceMeters } from '../../../lib/geometry';
import { fetchNearbyPlaces, searchLivePlaces, type RemotePlace } from '../../../services/apiClient';
import { HOME, places, setCustomPin, shelters, spots } from '../../../services/floodData';
import type { AppState, Lang, Ref, Shelter } from '../../../types';
import { useLocale } from '../ViewContext';
import { PlaceRow } from './PlaceRow';

const QUICK_CATEGORIES: { id: string; en: string; km: string }[] = [
  { id: 'primary', en: 'Primary Roads', km: 'ផ្លូវមេ' },
  { id: 'secondary', en: 'Secondary Roads', km: 'ផ្លូវរង' },
  { id: 'tertiary', en: 'Tertiary Roads', km: 'ផ្លូវភ្ជាប់' },
  { id: 'residential', en: 'Residential', km: 'ផ្លូវលំនៅឋាន' },
  { id: 'waterway', en: 'Waterways', km: 'ប្រឡាយ និងទន្លេ' },
  { id: 'waterbody', en: 'Waterbodies', km: 'បឹង និងស្រះ' },
];

const CAT_BADGE: Record<string, string> = {
  motorway: 'Motorway',
  trunk: 'Trunk',
  primary: 'Primary',
  secondary: 'Secondary',
  tertiary: 'Tertiary',
  unclassified: 'Unclassified',
  residential: 'Residential',
  living_street: 'Living Street',
  waterway: 'Waterway',
  waterbody: 'Waterbody',
};

const POI_IC_STYLE = {
  background: 'color-mix(in srgb,var(--brand) 14%,var(--chip))',
  color: 'var(--brand)',
};

interface PoiRowProps {
  place: RemotePlace;
  lang: Lang;
  homeRev: number;
  onSelect: (place: RemotePlace) => void;
}

const PoiRow = memo(function PoiRow({ place, lang, homeRev: _homeRev, onSelect }: PoiRowProps) {
  const distM = distanceMeters(HOME, [place.lat, place.lng]);
  const catLabel = CAT_BADGE[place.category] ?? place.category;
  const displayName = lang === 'km' && place.name_km ? place.name_km : place.name;
  return (
    <button className="row" onClick={() => onSelect(place)}>
      <span className="ic" style={POI_IC_STYLE}>
        <Icon name={place.category === 'fuel' ? 'fuel' : place.category === 'market' ? 'market' : place.category === 'mall' ? 'mall' : 'pin'} />
      </span>
      <span>
        <span className="t">{displayName}</span>
        <span className="m">{catLabel}{place.address ? ` · ${place.address}` : ''}</span>
      </span>
      <span className="r">{formatDistance(lang, distM)}</span>
    </button>
  );
});

interface SearchResultsProps {
  open: boolean;
  query: string;
  purpose: AppState['searchPurpose'];
  onOpen: (ref: Ref) => void;
}

/** The full-screen search panel: quick category discovery, local matches, and live 7,500+ Phnom Penh POI search. */
export const SearchResults = memo(function SearchResults({ open, query, purpose, onOpen }: SearchResultsProps) {
  const view = useLocale();
  const { copy, lang, homeRev, floodRev } = view;
  const needle = query.trim().toLowerCase();
  const [selectedCat, setSelectedCat] = useState<string | null>(null);
  const [nearbyHits, setNearbyHits] = useState<RemotePlace[]>([]);
  const [loadingNearby, setLoadingNearby] = useState(false);
  const [remoteHits, setRemoteHits] = useState<RemotePlace[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);

  const { allPlaceAndShelterRefs, allSearchRefs, recentRefs } = useMemo(() => {
    const placeAndShelter: Ref[] = [
      ...places.map((_, i): Ref => ({ kind: 'p', i })).filter((ref) => ref.i > 0),
      ...shelters.map((_, i): Ref => ({ kind: 'h', i })),
    ];
    return {
      allPlaceAndShelterRefs: placeAndShelter,
      allSearchRefs: [...placeAndShelter, ...spots.map((_, i): Ref => ({ kind: 's', i }))],
      recentRefs: places.slice(1, 7).map((_, i): Ref => ({ kind: 'p', i: i + 1 })),
    };
  }, [floodRev]);

  const clock = useMemo(() => <Icon name="clock" style={{ width: 16, height: 16, color: 'var(--mute)' }} />, []);

  useEffect(() => {
    if (!open) {
      setSelectedCat(null);
      setNearbyHits([]);
    }
  }, [open]);

  useEffect(() => {
    if (!open || needle || !selectedCat) {
      setNearbyHits([]);
      setLoadingNearby(false);
      return;
    }
    let cancelled = false;
    setLoadingNearby(true);
    fetchNearbyPlaces(HOME[0], HOME[1], selectedCat, 25).then((rows) => {
      if (cancelled) return;
      setLoadingNearby(false);
      setNearbyHits(rows ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [open, needle, selectedCat]);

  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setRemoteHits([]);
      setSearchingRemote(false);
      return;
    }
    let cancelled = false;
    setSearchingRemote(true);
    const timer = window.setTimeout(() => {
      searchLivePlaces(q, 25).then((rows) => {
        if (cancelled) return;
        setSearchingRemote(false);
        setRemoteHits(rows ?? []);
      });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const handleSelectPoi = useCallback(
    (p: RemotePlace) => {
      const catLabel = CAT_BADGE[p.category] ?? p.category;
      const subLine = p.address || (p.subcategory && p.subcategory !== p.category ? `${catLabel} · ${p.subcategory}` : catLabel);
      const ref = setCustomPin([p.lat, p.lng], p.name, p.name_km || p.name, subLine);
      onOpen(ref);
    },
    [onOpen],
  );

  const localResults = useMemo(() => {
    if (!open || !needle) return [];
    const pool = purpose === 'place' ? allSearchRefs : allPlaceAndShelterRefs;
    return pool.filter((ref) => {
      const record = view.resolve(ref);
      const kind = ref.kind === 'h' ? copy.type[(record as Shelter).ty] : '';
      return `${record.n} ${record.k} ${'sub' in record ? record.sub || '' : ''} ${kind}`.toLowerCase().includes(needle);
    });
  }, [open, needle, purpose, view, copy, allSearchRefs, allPlaceAndShelterRefs]);

  const filteredRemote = useMemo(() => {
    if (!open || !needle || !remoteHits.length) return [];
    const localNames = new Set(localResults.map((ref) => view.resolve(ref).n.toLowerCase()));
    return remoteHits.filter((p) => !localNames.has(p.name.toLowerCase()));
  }, [open, needle, localResults, remoteHits, view]);

  let body = null;
  if (open && !needle) {
    const activeCatMeta = QUICK_CATEGORIES.find((c) => c.id === selectedCat);
    body = (
      <>
        <div className="spanel-cats" role="group" aria-label="Phnom Penh categories">
          {QUICK_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              className="spanel-cat"
              aria-pressed={selectedCat === c.id}
              onClick={() => setSelectedCat((cur) => (cur === c.id ? null : c.id))}
            >
              {lang === 'km' ? c.km : c.en}
            </button>
          ))}
        </div>
        {selectedCat ? (
          <>
            <div className="sec">{lang === 'km' ? activeCatMeta?.km : activeCatMeta?.en}</div>
            <div className="list">
              {nearbyHits.map((p) => (
                <PoiRow key={`poi-${p.id}`} place={p} lang={lang} homeRev={homeRev} onSelect={handleSelectPoi} />
              ))}
              {!nearbyHits.length && (
                <div className="sub" style={{ padding: '12px 0' }}>
                  {loadingNearby ? copy.calculating : copy.none}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="sec">{purpose === 'destination' ? copy.chooseDestination : copy.recents}</div>
            <div className="list">
              {recentRefs.map((ref) => (
                <PlaceRow key={ref.i} target={ref} right={clock} onOpen={onOpen} />
              ))}
            </div>
          </>
        )}
      </>
    );
  } else if (open) {
    body = (
      <>
        <div className="sec">{copy.results}</div>
        <div className="list">
          {localResults.map((ref) => (
            <PlaceRow key={ref.kind + ref.i} target={ref} onOpen={onOpen} />
          ))}
          {filteredRemote.map((p) => (
            <PoiRow key={`poi-${p.id}`} place={p} lang={lang} homeRev={homeRev} onSelect={handleSelectPoi} />
          ))}
          {!localResults.length && !filteredRemote.length && (
            <div className="sub" style={{ padding: '12px 0' }}>
              {searchingRemote ? copy.calculating : copy.none}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="spanel glass" id="spanel" hidden={!open}>
      {body}
    </div>
  );
});
