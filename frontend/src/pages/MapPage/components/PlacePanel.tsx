import { memo, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { LEVEL_COLOR, levelOf } from '../../../lib/floodRisk';
import { distanceMeters } from '../../../lib/geometry';
import { fetchOpenDataNearest, type OpenDataRoadContext } from '../../../services/apiClient';
import { spots } from '../../../services/floodData';
import type { FloodSpot, Place, PlaceRecord, Ref, Shelter } from '../../../types';
import { useView } from '../ViewContext';
import { ForecastSegment } from './ForecastSegment';
import { VehicleWaterGauge } from './VehicleWaterGauge';

interface PlacePanelProps {
  target: Ref;
  saved: Record<string, boolean>;
  alertsOn: Record<number, boolean>;
  starting?: boolean;
  onDirections: () => void;
  onStart: () => void;
  onSave: () => void;
  onAlert: () => void;
  onShare: () => void;
  onSelectStep: (step: number) => void;
  onSelectMode: (mode: number) => void;
}

function nearestSpot(record: PlaceRecord): FloodSpot | null {
  if (!spots.length) return null;
  let best = spots[0];
  let bestDistance = Infinity;
  spots.forEach((spot) => {
    const distance = distanceMeters(spot.p, record.p);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = spot;
    }
  });
  return best;
}

/** Place detail: title, flood status, actions, and the 4-step depth forecast. */
export const PlacePanel = memo(function PlacePanel({ target, saved, alertsOn, starting, onDirections, onStart, onSave, onAlert, onShare, onSelectStep, onSelectMode }: PlacePanelProps) {
  const view = useView();
  const { copy, step } = view;
  const record = view.resolve(target);
  const kind = target.kind;
  const spot = useMemo(() => (kind === 's' ? (record as FloodSpot) : nearestSpot(record)), [kind, record]);
  const currentDepth = spot ? (spot.d[step] ?? 0) : 0;
  const level = levelOf(currentDepth);
  const subtitle =
    kind === 'h' ? `${copy.type[(record as Shelter).ty]} · ${copy.open}` : kind === 's' ? copy.type.s : (record as Place).sub || copy.type.p;
  const isSaved = Boolean(saved[kind + target.i]);
  const alertOn = Boolean(alertsOn[target.i]);
  const [roadContext, setRoadContext] = useState<OpenDataRoadContext | null>(null);
  const lat = record.p[0];
  const lng = record.p[1];

  useEffect(() => {
    let cancelled = false;
    setRoadContext(null);
    void fetchOpenDataNearest(lat, lng).then((ctx) => {
      if (!cancelled && ctx) setRoadContext(ctx);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  return (
    <>
      <div>
        <h1 className="h1">{view.nameOf(record)}</h1>
        <div className="sub">
          {subtitle} · {view.distance(record)} {copy.away}
        </div>
      </div>
      <span className="status" style={{ color: LEVEL_COLOR[level] }}>
        <i />
        {kind === 's' ? `${currentDepth} cm · ${copy[level]}` : `${copy.nearRisk}: ${copy[level]}`}
      </span>
      {roadContext && (
        <div className="sub" style={{ marginTop: 4 }}>
          FABDEM {roadContext.fabdem_elevation_m.toFixed(1)} m · Water {Math.round(roadContext.distance_to_any_waterway_m)} m · Built-up {Math.round(roadContext.builtup_percentage)}%
        </div>
      )}
      <div className="acts">
        {kind !== 's' ? (
          <>
            <button className="act pri" id="pDir" onClick={onDirections}>
              <Icon name="dir" style={{ color: '#fff' }} />
              {copy.dir}
            </button>
            <button className={`act${starting ? ' is-loading' : ''}`} id="pStart" disabled={starting} onClick={onStart}>
              {starting ? <span className="btn-spin dark" aria-hidden="true" /> : <Icon name="nav" />}
              {starting ? copy.calculating : copy.start}
            </button>
          </>
        ) : (
          <button className={`act ${alertOn ? 'pri' : ''}`} id="pAlert" onClick={onAlert}>
            <Icon name="bell" />
            {alertOn ? copy.alertOn : copy.alertMe}
          </button>
        )}
        <button
          className={`act act-ico${isSaved ? ' on' : ''}`}
          id="pSave"
          aria-label={isSaved ? copy.saved : copy.save}
          aria-pressed={isSaved}
          title={isSaved ? copy.saved : copy.save}
          onClick={onSave}
        >
          <Icon name="star" style={isSaved ? { fill: 'currentColor' } : undefined} />
        </button>
        <button
          className="act act-ico"
          id="pShare"
          aria-label={copy.share}
          title={copy.share}
          onClick={onShare}
        >
          <Icon name="share" />
        </button>
      </div>
      {spot && (
        <>
          <div className="sec">
            {copy.forecast} · {view.nameOf(spot)}
          </div>
          <VehicleWaterGauge depthCm={currentDepth} onSelectMode={onSelectMode} />
          <ForecastSegment depths={spot.d} onSelect={onSelectStep} />
        </>
      )}
    </>
  );
});
