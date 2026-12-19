import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import type { IconName } from '../../../components/icons';
import { HOME, shelters, spots } from '../../../services/floodData';
import { fetchFloodImpact, startVisibilityPolling, type RemoteFloodImpactZone } from '../../../services/apiClient';
import { distanceMeters } from '../../../lib/geometry';
import type { LatLng, Lang, Ref } from '../../../types';
import { useView } from '../ViewContext';
import { PlaceRow } from './PlaceRow';

const CHIP_ICONS: IconName[] = ['shelter', 'fuel', 'market', 'drop'];

interface ExplorePanelProps {
  category: number;
  onOpen: (ref: Ref) => void;
  onFocusLocation?: (latLng: LatLng) => void;
  onSelectCategory: (index: number) => void;
}

const HOME_REF: Ref = { kind: 'p', i: 0 };

const SEVERITY_COLOR: Record<string, string> = {
  Critical: '#EA4335',
  High: '#F97316',
  Moderate: '#F59E0B',
  Low: '#22C55E',
};

interface ImpactZoneRowProps {
  zone: RemoteFloodImpactZone;
  lang: Lang;
  distText: string;
  onSelect: (zone: RemoteFloodImpactZone) => void;
}

const ImpactZoneRow = memo(function ImpactZoneRow({ zone, lang, distText, onSelect }: ImpactZoneRowProps) {
  const color = SEVERITY_COLOR[zone.severity] ?? '#22C55E';
  const title = lang === 'km' && zone.name_km ? zone.name_km : zone.name;
  return (
    <button className="row" onClick={() => onSelect(zone)}>
      <span className="ic" style={{ background: `color-mix(in srgb,${color} 22%,transparent)`, color }}>
        <Icon name="drop" />
      </span>
      <span>
        <span className="t">{title}</span>
        <span className="m">
          {zone.predicted_depth_cm} cm · {zone.severity} ({zone.impact_pct}%) · {zone.khan}
        </span>
      </span>
      <span className="r">{distText}</span>
    </button>
  );
});

/** The Explore panel: rain summary, category chips, and category or default lists. */
export const ExplorePanel = memo(function ExplorePanel({ category, onOpen, onFocusLocation, onSelectCategory }: ExplorePanelProps) {
  const view = useView();
  const { copy, step, lang, homeRev, floodRev } = view;
  const [impactZones, setImpactZones] = useState<RemoteFloodImpactZone[] | null>(null);

  useEffect(() => {
    let active = true;
    const refreshImpact = () => {
      fetchFloodImpact(step).then((zones) => {
        if (active && zones?.length) setImpactZones(zones);
      });
    };
    const stopPolling = startVisibilityPolling(refreshImpact, 15_000);
    return () => {
      active = false;
      stopPolling();
    };
  }, [step]);

  const shelterRefs = useMemo<Ref[]>(() => shelters.map((_, i) => ({ kind: 'h', i })), [floodRev]);
  const fuelRefs = useMemo<Ref[]>(() => shelterRefs.filter((ref) => shelters[ref.i]?.ty === 'P'), [shelterRefs]);
  const marketRefs = useMemo<Ref[]>(() => shelterRefs.filter((ref) => shelters[ref.i]?.ty === 'K'), [shelterRefs]);

  const floodRefs = useMemo<Ref[]>(
    () => spots.map((_, i): Ref => ({ kind: 's', i })).sort((a, b) => spots[b.i].d[step] - spots[a.i].d[step]),
    [step, floodRev],
  );

  const handleOpenImpactZone = useCallback(
    (zone: RemoteFloodImpactZone) => {
      const target: LatLng = [zone.lat, zone.lng];
      const matchedIdx = spots.findIndex((s) => distanceMeters(s.p, target) < 350);
      if (matchedIdx >= 0) {
        onOpen({ kind: 's', i: matchedIdx });
      } else {
        onFocusLocation?.(target);
      }
    },
    [onOpen, onFocusLocation],
  );

  const list = useMemo(() => {
    if (category < 0) return null;
    if (category === 3) return floodRefs;
    if (category === 1) return fuelRefs;
    if (category === 2) return marketRefs;
    return shelterRefs;
  }, [category, floodRefs, fuelRefs, marketRefs, shelterRefs]);

  const alerts = useMemo(() => floodRefs.slice(0, 3), [floodRefs]);

  const nearby = useMemo(
    () =>
      [...shelterRefs]
        .sort((a, b) => distanceMeters(HOME, shelters[a.i].p) - distanceMeters(HOME, shelters[b.i].p))
        .slice(0, 4),
    [homeRev, shelterRefs],
  );

  const topImpactZones = useMemo(() => (impactZones?.length ? impactZones.slice(0, 5) : null), [impactZones]);

  const renderImpactRows = (zones: RemoteFloodImpactZone[]) =>
    zones.map((z) => (
      <ImpactZoneRow
        key={`imp-${z.id}`}
        zone={z}
        lang={lang}
        distText={view.formatMeters(distanceMeters(HOME, [z.lat, z.lng]))}
        onSelect={handleOpenImpactZone}
      />
    ));

  const rows = (refs: Ref[]) => refs.map((ref) => <PlaceRow key={ref.kind + ref.i} target={ref} onOpen={onOpen} />);

  return (
    <>
      <div className="chips sheet-chips" id="chips">
        {copy.chips.map((label, index) => (
          <button
            key={label}
            className="chip chip-labeled"
            aria-pressed={category === index}
            aria-label={label}
            title={label}
            onClick={() => onSelectCategory(index)}
          >
            <Icon name={CHIP_ICONS[index]} />
            <span className="chip-lbl">{label}</span>
          </button>
        ))}
      </div>
      {list ? (
        <>
          <div className="sec">{copy.chips[category]}</div>
          <div className="list">
            {category === 3 && impactZones?.length ? renderImpactRows(impactZones) : rows(list)}
          </div>
        </>
      ) : (
        <>
          <div className="sec">{copy.alerts}</div>
          <div className="list">
            {topImpactZones ? renderImpactRows(topImpactZones) : rows(alerts)}
          </div>
          <div className="sec">{copy.shelters}</div>
          <div className="list">{rows(nearby)}</div>
          <div className="list">
            <PlaceRow target={HOME_REF} onOpen={onOpen} />
          </div>
        </>
      )}
      <div className="note">{copy.demo}</div>
    </>
  );
});
