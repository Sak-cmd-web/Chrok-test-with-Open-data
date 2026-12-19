import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Icon } from '../../../components/Icon';
import { FORECAST_STEPS, LEVEL_COLOR, levelOf } from '../../../lib/floodRisk';
import { spots } from '../../../services/floodData';
import type { View } from '../../../types';
import { useView } from '../ViewContext';

function sampleCurve(values: number[], ratio: number): number {
  const pos = ratio * (values.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(values.length - 1, lo + 1);
  const frac = pos - lo;
  return values[lo] * (1 - frac) + values[hi] * frac;
}

interface StormTimelineProps {
  hidden: boolean;
  stow: boolean;
  view: View;
  onSelect: (step: number) => void;
}

const CHART_W = 160;
const CHART_H = 18;
const yOf = (v: number) => CHART_H - v * (CHART_H - 5) - 2.5;

/**
 * Compact draggable flood-prediction timeline (Now -> +60m).
 * The curve reflects actual predicted street flood depth across Phnom Penh
 * and the thumb rides directly along the curve.
 */
export const StormTimeline = memo(function StormTimeline({ hidden, stow, view, onSelect }: StormTimelineProps) {
  const { copy, step, floodRev } = useView();
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [compact, setCompact] = useState(true);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  useEffect(() => {
    if (view === 'place') setCompact(true);
  }, [view]);

  const ratio = dragRatio ?? step / (FORECAST_STEPS.length - 1);

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const r = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    setDragRatio(r);
    const next = Math.round(r * (FORECAST_STEPS.length - 1));
    if (next !== step) onSelect(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = () => {
    dragging.current = false;
    setDragRatio(null);
  };

  // Peak predicted flood depth across Phnom Penh at each 15-minute step
  const { stepDepths, normalized, linePath, areaPath } = useMemo(() => {
    const sd = FORECAST_STEPS.map((s) => spots.reduce((mx, sp) => Math.max(mx, sp.d[s] ?? 0), 0));
    const peak = Math.max(40, ...sd);
    const norm = sd.map((d) => Math.min(1, d / peak));
    const pts = norm.map((v, i) => [(i / (norm.length - 1)) * CHART_W, yOf(v)]);
    const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const area = `${line} L ${CHART_W} ${CHART_H} L 0 ${CHART_H} Z`;
    return { stepDepths: sd, normalized: norm, linePath: line, areaPath: area };
  }, [floodRev]);

  const currentDepth = stepDepths[step] ?? 0;
  const level = levelOf(currentDepth);
  const timeLabel = step === 0 ? copy.now : `+${step * 15}m`;
  const floodLabel = `${currentDepth} cm · ${level === 'safe' ? copy.plovChrok : copy[level]}`;

  const fillX = ratio * CHART_W;
  const thumbTopPct = (yOf(sampleCurve(normalized, ratio)) / CHART_H) * 100;

  return (
    <div
      className={`storm glass${stow ? ' stow' : ''}${compact ? ' compact' : ''}`}
      id="storm"
      role="group"
      aria-label={copy.storm}
      hidden={hidden}
      style={{ '--sc': LEVEL_COLOR[level] } as CSSProperties}
    >
      <button
        type="button"
        className="sic"
        id="stormIco"
        aria-expanded={!compact}
        aria-label={compact ? 'Expand flood forecast timeline' : 'Compact flood forecast timeline'}
        title={compact ? 'Expand flood forecast timeline' : 'Compact flood forecast timeline'}
        onClick={() => setCompact((v) => !v)}
      >
        <Icon name="drop" />
      </button>

      <div className="storm-track">
        <button
          type="button"
          className="storm-compact-lbl"
          tabIndex={compact ? 0 : -1}
          aria-hidden={!compact}
          onClick={() => setCompact(false)}
        >
          {timeLabel} · {currentDepth} cm
        </button>

        <div className="rain-tl" aria-hidden={compact}>
          <div className="rain-tl-meta">
            <span className="rain-tl-now">{timeLabel}</span>
            <span className="rain-tl-lvl">{floodLabel}</span>
          </div>
          <div
            className="rain-tl-scrub"
            id="stormSeg"
            ref={trackRef}
            role="slider"
            tabIndex={compact ? -1 : 0}
            aria-label={copy.storm}
            aria-valuemin={0}
            aria-valuemax={60}
            aria-valuenow={step * 15}
            aria-valuetext={`${timeLabel}, ${floodLabel}`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                e.preventDefault();
                onSelect(Math.min(FORECAST_STEPS.length - 1, step + 1));
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                onSelect(Math.max(0, step - 1));
              }
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" className="rain-tl-svg" aria-hidden="true">
              <defs>
                <clipPath id="rainTlClip">
                  <rect x="0" y="0" width={fillX} height={CHART_H} />
                </clipPath>
              </defs>
              <path d={areaPath} className="rain-tl-bg" />
              <path d={areaPath} className="rain-tl-fill" clipPath="url(#rainTlClip)" />
              <path d={linePath} className="rain-tl-stroke" />
            </svg>
            <span className="rain-tl-thumb" style={{ left: `${ratio * 100}%`, top: `${thumbTopPct}%` }} />
          </div>
          <div className="rain-tl-ticks" aria-hidden="true">
            {FORECAST_STEPS.map((i) => (
              <span key={i} className={i === step ? 'on' : ''}>
                {i ? `+${i * 15}` : copy.now}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});
