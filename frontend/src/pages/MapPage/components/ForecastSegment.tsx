import { memo, useMemo, useRef, useState, type PointerEvent } from 'react';
import { FORECAST_STEPS, LEVEL_COLOR, levelOf } from '../../../lib/floodRisk';
import { spots } from '../../../services/floodData';
import { useView } from '../ViewContext';

function sampleCurve(values: number[], ratio: number): number {
  const pos = ratio * (values.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(values.length - 1, lo + 1);
  const frac = pos - lo;
  return values[lo] * (1 - frac) + values[hi] * frac;
}

interface ForecastSegmentProps {
  /** Optional 5-step flood depth series (cm) for the active spot or route. */
  depths?: number[];
  onSelect: (step: number) => void;
}

const CHART_W = 220;
const CHART_H = 22;
const yOf = (v: number) => CHART_H - v * (CHART_H - 5) - 2.5;

/** Inline draggable flood-prediction timeline for Place detail and Directions panels. */
export const ForecastSegment = memo(function ForecastSegment({ depths, onSelect }: ForecastSegmentProps) {
  const { copy, step, floodRev } = useView();
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [dragRatio, setDragRatio] = useState<number | null>(null);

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

  const { stepDepths, normalized, linePath, areaPath } = useMemo(() => {
    const sd =
      depths && depths.length === FORECAST_STEPS.length
        ? depths
        : FORECAST_STEPS.map((s) => spots.reduce((mx, sp) => Math.max(mx, sp.d[s] ?? 0), 0));
    const peak = Math.max(40, ...sd);
    const norm = sd.map((d) => Math.min(1, d / peak));
    const pts = norm.map((v, i) => [(i / (norm.length - 1)) * CHART_W, yOf(v)]);
    const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const area = `${line} L ${CHART_W} ${CHART_H} L 0 ${CHART_H} Z`;
    return { stepDepths: sd, normalized: norm, linePath: line, areaPath: area };
  }, [depths, floodRev]);

  const currentDepth = stepDepths[step] ?? 0;
  const level = levelOf(currentDepth);
  const fillX = ratio * CHART_W;
  const thumbTopPct = (yOf(sampleCurve(normalized, ratio)) / CHART_H) * 100;
  const timeLabel = step === 0 ? copy.now : `+${step * 15}m`;

  return (
    <div
      className="rain-inline"
      style={{ '--sc': LEVEL_COLOR[level] } as React.CSSProperties}
    >
      <div className="rain-inline-head">
        <span className="rain-inline-lab">{copy.storm}</span>
        <span className="rain-inline-val">
          {timeLabel} · {currentDepth} cm
        </span>
      </div>
      <div
        className="rain-tl-scrub inline"
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={copy.storm}
        aria-valuemin={0}
        aria-valuemax={60}
        aria-valuenow={step * 15}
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
            <clipPath id="rainInlineClip">
              <rect x="0" y="0" width={fillX} height={CHART_H} />
            </clipPath>
          </defs>
          <path d={areaPath} className="rain-tl-bg" />
          <path d={areaPath} className="rain-tl-fill" clipPath="url(#rainInlineClip)" />
          <path d={linePath} className="rain-tl-stroke" />
        </svg>
        <span className="rain-tl-thumb" style={{ left: `${ratio * 100}%`, top: `${thumbTopPct}%` }} />
      </div>
      <div className="rain-tl-ticks">
        {FORECAST_STEPS.map((i) => (
          <button
            key={i}
            type="button"
            className={i === step ? 'on' : ''}
            onClick={() => onSelect(i)}
          >
            {i ? `+${i * 15}m` : copy.now}
          </button>
        ))}
      </div>
    </div>
  );
});
