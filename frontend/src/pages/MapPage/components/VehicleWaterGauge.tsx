import { memo } from 'react';
import { Icon } from '../../../components/Icon';
import { LEVEL_COLOR, levelOf } from '../../../lib/floodRisk';
import { useView } from '../ViewContext';

type VehicleKey = 'moto' | 'car' | 'tuk' | 'walk';

const MODE_KEYS: VehicleKey[] = ['moto', 'car', 'tuk', 'walk'];

/**
 * Real-world heights (cm) calibrated directly to each SVG silhouette's exact
 * pixel anatomy on the y=92 road baseline (80px = maxCm).
 */
const VEHICLE_SPECS: Record<VehicleKey, { maxCm: number; marks: [number, number, number] }> = {
  moto: { maxCm: 112, marks: [18, 35, 80] },
  car: { maxCm: 138, marks: [28, 52, 75] },
  tuk: { maxCm: 148, marks: [25, 40, 62] },
  walk: { maxCm: 175, marks: [14, 42, 78] },
};

interface VehicleWaterGaugeProps {
  depthCm: number;
  mode?: number;
  compact?: boolean;
  onSelectMode?: (mode: number) => void;
}

/** Side-view vehicle paths aligned flush to the y=92 road baseline (Hugeicons MIT + MDI Apache 2.0). */
const GAUGE_PATHS: Record<Exclude<VehicleKey, 'moto'>, { d: string; transform: string }> = {
  car: {
    d: 'm16 6l3 4h2c1.11 0 2 .89 2 2v3h-2a3 3 0 0 1-3 3a3 3 0 0 1-3-3H9a3 3 0 0 1-3 3a3 3 0 0 1-3-3H1v-3c0-1.11.89-2 2-2l3-4zm-5.5 1.5H6.75L4.86 10h5.64zm1.5 0V10h5.14l-1.89-2.5zm-6 6A1.5 1.5 0 0 0 4.5 15A1.5 1.5 0 0 0 6 16.5A1.5 1.5 0 0 0 7.5 15A1.5 1.5 0 0 0 6 13.5m12 0a1.5 1.5 0 0 0-1.5 1.5a1.5 1.5 0 0 0 1.5 1.5a1.5 1.5 0 0 0 1.5-1.5a1.5 1.5 0 0 0-1.5-1.5',
    transform: 'translate(25.2 -5.2) scale(5.4)',
  },
  tuk: {
    d: 'M20 14.05v-1.32c0-.47-.16-.93-.46-1.29L15.6 6.72c-.38-.46-.94-.72-1.54-.72H4c-1.1 0-2 .9-2 2v7c0 1.1.9 2 2 2h.05a2.5 2.5 0 0 0 4.9 0h8.1A2.5 2.5 0 1 0 20 14.05M3.5 8c0-.27.23-.5.5-.5h3V12H3.5zm3 9.5c-.55 0-1-.45-1-1s.45-1 1-1s1 .45 1 1s-.45 1-1 1m6.5-2H9V14h2v-2H9V7.5h4zm2-7.16L18.05 12H15zm4.5 9.16c-.55 0-1-.45-1-1s.45-1 1-1s1 .45 1 1s-.45 1-1 1',
    transform: 'translate(27.9 -10.6) scale(5.4)',
  },
  walk: {
    d: 'M14.12 10H19V8.2h-3.62l-2-3.33c-.3-.5-.84-.84-1.46-.84c-.18 0-.34.03-.5.08L6 5.8V11h1.8V7.33l2.11-.66L6 22h1.8l2.87-8.11L13 17v5h1.8v-6.41l-2.49-4.54l.73-2.87M14 3.8c1 0 1.8-.8 1.8-1.8S15 .2 14 .2S12.2 1 12.2 2S13 3.8 14 3.8',
    transform: 'translate(43.8 10.6) scale(3.7)',
  },
};

function VehicleSilhouette({ vehicle }: { vehicle: VehicleKey }) {
  if (vehicle === 'moto') {
    return (
      <g
        className="vg-vehicle"
        transform="translate(27.6 -6.8) scale(5.2)"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2 16c0-3.182 2.239-5 5-5s5 1.818 5 5z" fill="currentColor" fillOpacity="0.1" />
        <path d="M5 8h4" />
        <path d="M10 16a3 3 0 1 1-6 0" />
        <circle cx="20" cy="17" r="2" />
        <path d="M16 8c1.333.638 4 3.174 4 7M15.99 5h.547c.984 0 1.888.58 2.344 1.503c.315.64 0 1.497-.896 1.497H15.99m0-3v3m0-3h-3.046m3.046 3c0 1.913-.212 8-3.99 8h5.666" />
      </g>
    );
  }
  const { d, transform } = GAUGE_PATHS[vehicle];
  return (
    <g className="vg-vehicle" transform={transform} fill="currentColor" stroke="none">
      <path d={d} />
    </g>
  );
}

/**
 * Side-view vehicle waterline gauge showing how predicted flood depth hits
 * your moto, tuk-tuk, car, or walking stride (hub -> exhaust -> seat).
 */
export const VehicleWaterGauge = memo(function VehicleWaterGauge({ depthCm, mode, compact = false, onSelectMode }: VehicleWaterGaugeProps) {
  const view = useView();
  const { copy } = view;
  const activeMode = mode ?? view.mode ?? 0;
  const vehicle = MODE_KEYS[activeMode] ?? 'moto';
  const spec = VEHICLE_SPECS[vehicle];
  const marks = copy.gaugeMarks[vehicle];
  const level = levelOf(depthCm);
  const clamped = Math.max(0, Math.min(spec.maxCm, depthCm));

  // Road baseline is at y=92, top of gauge is y=12 (80px tall scale)
  const baseY = 92;
  const scaleH = 80;
  const yFor = (cm: number) => baseY - (cm / spec.maxCm) * scaleH;
  const waterY = yFor(clamped);
  const waterH = Math.max(0, baseY - waterY);

  // Determine which threshold is breached
  const statusText =
    depthCm < 5
      ? copy.safe
      : depthCm < spec.marks[0]
        ? `${copy.watch} · < ${marks[0]}`
        : depthCm < spec.marks[1]
          ? `${copy.watch} · ${marks[0]}`
          : `${copy.avoid} · ${marks[1]}+`;

  const waterFill =
    level === 'avoid'
      ? 'url(#wgWaterDeep)'
      : level === 'watch'
        ? 'url(#wgWaterMid)'
        : 'url(#wgWaterClear)';

  if (compact) {
    return (
      <div className="vg-compact" aria-label={`${depthCm} cm · ${statusText}`}>
        <svg viewBox="0 0 180 98" className="vg-svg compact" aria-hidden="true">
          <defs>
            <linearGradient id="wgWaterClear" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34D399" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#16A34A" stopOpacity="0.78" />
            </linearGradient>
            <linearGradient id="wgWaterMid" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FBBF24" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#D97706" stopOpacity="0.86" />
            </linearGradient>
            <linearGradient id="wgWaterDeep" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F87171" stopOpacity="0.68" />
              <stop offset="100%" stopColor="#B91C1C" stopOpacity="0.92" />
            </linearGradient>
          </defs>
          <line x1="12" y1={baseY} x2="168" y2={baseY} stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
          <VehicleSilhouette vehicle={vehicle} />
          {waterH > 0 && (
            <g className="vg-water-group" style={{ transform: `translateY(${waterY}px)` }}>
              <path
                className="vg-wave"
                d={`M 0 0 Q 22 -3 45 0 T 90 0 T 135 0 T 180 0 T 225 0 L 225 ${scaleH + 10} L 0 ${scaleH + 10} Z`}
                fill={waterFill}
              />
              <path
                className="vg-wave-crest"
                d="M 0 0 Q 22 -3 45 0 T 90 0 T 135 0 T 180 0 T 225 0"
                fill="none"
                stroke="#7CE6F2"
                strokeWidth="1.6"
                strokeOpacity="0.85"
              />
            </g>
          )}
        </svg>
      </div>
    );
  }

  return (
    <div className="vg-card">
      <div className="vg-head">
        <div className="vg-readout">
          <span className="vg-cm">{depthCm}</span>
          <span className="vg-unit">cm</span>
        </div>
        <span className="vg-badge" style={{ '--vc': LEVEL_COLOR[level] } as React.CSSProperties}>
          <i />
          {statusText}
        </span>
      </div>

      <div className="vg-stage">
        <svg viewBox="0 0 240 100" className="vg-svg" role="img" aria-label={`${copy.modes[activeMode]} waterline at ${depthCm} cm`}>
          <defs>
            <linearGradient id="wgWaterClear" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#34D399" stopOpacity="0.46" />
              <stop offset="100%" stopColor="#16A34A" stopOpacity="0.78" />
            </linearGradient>
            <linearGradient id="wgWaterMid" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FBBF24" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#D97706" stopOpacity="0.86" />
            </linearGradient>
            <linearGradient id="wgWaterDeep" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F87171" stopOpacity="0.68" />
              <stop offset="100%" stopColor="#B91C1C" stopOpacity="0.92" />
            </linearGradient>
            <clipPath id="vgStageClip">
              <rect x="0" y="0" width="240" height={baseY} rx="12" />
            </clipPath>
          </defs>

          {/* Reference level lines (Hub / Exhaust / Seat) */}
          {spec.marks.map((cm, idx) => {
            const y = yFor(cm);
            const hit = depthCm >= cm;
            return (
              <g key={cm} className={`vg-mark${hit ? ' hit' : ''}`}>
                <line x1="8" y1={y} x2="176" y2={y} strokeDasharray="3 4" strokeWidth="1" />
                <text x="182" y={y + 3.5} className="vg-mark-lbl">
                  {marks[idx]} · {cm}
                </text>
              </g>
            );
          })}

          {/* Road surface */}
          <line x1="8" y1={baseY} x2="232" y2={baseY} className="vg-road" strokeWidth="1.5" />

          {/* Vehicle */}
          <VehicleSilhouette vehicle={vehicle} />

          {/* Animated waterline clipped to stage */}
          <g clipPath="url(#vgStageClip)">
            <g className="vg-water-group" style={{ transform: `translateY(${waterH > 0 ? waterY : baseY + 6}px)` }}>
              <path
                className="vg-wave"
                d={`M -45 0 Q -22.5 -3.5 0 0 T 45 0 T 90 0 T 135 0 T 180 0 T 225 0 T 270 0 L 270 ${scaleH + 14} L -45 ${scaleH + 14} Z`}
                fill={waterFill}
              />
              <path
                className="vg-wave-crest"
                d="M -45 0 Q -22.5 -3.5 0 0 T 45 0 T 90 0 T 135 0 T 180 0 T 225 0 T 270 0"
                fill="none"
                stroke="#7CE6F2"
                strokeWidth="1.7"
                strokeOpacity="0.88"
              />
            </g>
          </g>
        </svg>
      </div>

      {onSelectMode && (
        <div className="vg-modes" role="group" aria-label="Vehicle">
          {copy.modes.map((label, idx) => (
            <button
              key={label}
              type="button"
              className="vg-mode-btn"
              aria-pressed={activeMode === idx}
              onClick={() => onSelectMode(idx)}
            >
              <Icon name={MODE_KEYS[idx]} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
