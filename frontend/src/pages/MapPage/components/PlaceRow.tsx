import { memo, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../../components/Icon';
import type { IconName } from '../../../components/icons';
import { SHICON } from '../../../services/floodData';
import { LEVEL_COLOR, levelOf } from '../../../lib/floodRisk';
import type { FloodSpot, Place, Ref, Shelter } from '../../../types';
import { useView } from '../ViewContext';

const SHELTER_BG = { P: '#1A73E8', K: '#E37400', M: '#9334E6', S: '#10B981' } as const;

interface PlaceRowProps {
  target: Ref;
  /** Replaces the trailing distance (used for the "recent" clock icon). */
  right?: ReactNode;
  onOpen: (ref: Ref) => void;
}

/** One tappable result row for a place, shelter or flood spot. */
export const PlaceRow = memo(function PlaceRow({ target, right, onOpen }: PlaceRowProps) {
  const view = useView();
  const { copy, step } = view;
  const record = view.resolve(target);
  let icon: IconName = 'pin';
  const style: CSSProperties = { background: 'var(--chip)', color: 'var(--ink)' };
  let subtitle: string;

  if (target.kind === 'h') {
    const shelter = record as Shelter;
    icon = (SHICON[shelter.ty] ?? 'pin') as IconName;
    style.background = SHELTER_BG[shelter.ty] ?? '#10B981';
    style.color = '#fff';
    subtitle = copy.type[shelter.ty] ?? copy.type.S;
  } else if (target.kind === 's') {
    const spot = record as FloodSpot;
    const level = levelOf(spot.d[step]);
    icon = 'drop';
    style.background = `color-mix(in srgb,${LEVEL_COLOR[level]} 22%,transparent)`;
    style.color = LEVEL_COLOR[level];
    subtitle = `${spot.d[step]} cm · ${copy[level]}`;
  } else {
    subtitle = (record as Place).sub || copy.type.p;
  }

  return (
    <button className="row" onClick={() => onOpen(target)}>
      <span className="ic" style={style}>
        <Icon name={icon} />
      </span>
      <span>
        <span className="t">{view.nameOf(record)}</span>
        <span className="m">{subtitle}</span>
      </span>
      <span className="r">{right ?? view.distance(record)}</span>
    </button>
  );
});
