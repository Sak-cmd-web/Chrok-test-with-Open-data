import { memo } from 'react';
import { Icon } from '../../../components/Icon';
import { COMPASS_SVG } from '../../../components/icons';
import type { IconName } from '../../../components/icons';
import type { LayerName } from '../../../types';
import { useLocale } from '../ViewContext';

const LAYER_ROWS: [LayerName, IconName, 'lTrafficShort' | 'lPlaces' | 'l3d' | 'lRadar'][] = [
  ['traffic', 'car', 'lTrafficShort'],
  ['places', 'pin', 'lPlaces'],
  ['b3d', 'cube', 'l3d'],
  ['radar', 'cloud', 'lRadar'],
];

const COMPASS_HTML = { __html: COMPASS_SVG };
const HIDDEN_FAB_STYLE = { opacity: 0, pointerEvents: 'none' } as const;

export type LocateMode = 'idle' | 'located' | 'compass';

interface MapControlsProps {
  hidden: boolean;
  showLay: boolean;
  lay: Record<LayerName, boolean>;
  wide: boolean;
  hideFabs: boolean;
  mapFailed: boolean;
  locateMode: LocateMode;
  onToggleLayerPanel: () => void;
  onToggleLayer: (name: LayerName) => void;
  onLocate: () => void;
}

/** Right-hand buttons, the layers popover, and the combined Google Maps–style Locate/Compass button. */
export const MapControls = memo(function MapControls(props: MapControlsProps) {
  const { hidden, showLay, lay, locateMode } = props;
  const { copy } = useLocale();

  const locateLabel = locateMode === 'compass' ? copy.north : copy.yourLoc;

  return (
    <>
      <div className="fab-r high" id="fabTop" hidden={hidden}>
        <button className="rb glass" id="layBtn" aria-label={copy.layers} onClick={props.onToggleLayerPanel}>
          <Icon name="layers" />
        </button>
      </div>

      <div className="layers glass" id="layers" hidden={!showLay}>
        <h3>{copy.layers}</h3>
        <button className="lay trow" aria-pressed={lay.flood} aria-label={copy.lFlood} onClick={() => props.onToggleLayer('flood')}>
          <span className="sq">
            <Icon name="drop" />
          </span>
          <span className="tx">
            {copy.lFlood}
            <small>{copy.lFloodSub}</small>
          </span>
          <span className="sw" aria-hidden="true" />
        </button>
        {LAYER_ROWS.map(([name, icon, label]) => (
          <button key={name} className="lay" aria-pressed={lay[name]} aria-label={copy[label]} onClick={() => props.onToggleLayer(name)}>
            <span className="sq">
              <Icon name={icon} />
            </span>
            {copy[label]}
          </button>
        ))}
      </div>

      <div
        className="fab-r low"
        id="fabBot"
        hidden={hidden}
        style={props.hideFabs ? HIDDEN_FAB_STYLE : undefined}
      >
        <button
          className={`rb glass${locateMode !== 'idle' ? ' on' : ''}`}
          id="locate"
          aria-label={locateLabel}
          title={locateLabel}
          aria-pressed={locateMode !== 'idle'}
          onClick={props.onLocate}
        >
          {locateMode === 'compass' ? (
            <span dangerouslySetInnerHTML={COMPASS_HTML} />
          ) : locateMode === 'located' ? (
            <Icon name="nav" />
          ) : (
            <Icon name="locate" />
          )}
        </button>
      </div>
    </>
  );
});
