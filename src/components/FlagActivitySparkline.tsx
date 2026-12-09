import React, { useId, useMemo, useState } from 'react';

interface FlagActivitySparklineProps {
  flagKey: string;
  flagName: string;
  counts?: number[];
  loading?: boolean;
  compact?: boolean;
  onOpenHistory: (flagKey: string) => void;
}

const DEFAULT_DAYS = 30;
const EMPTY_SERIES = new Array<number>(DEFAULT_DAYS).fill(0);

function formatBucketDay(index: number, totalDays: number): string {
  const daysAgo = totalDays - 1 - index;
  if (daysAgo === 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function fmtCoord(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(2)).toString() : '0';
}

/**
 * Generates smooth Fritsch-Carlson monotone-X cubic spline SVG paths (matching d3.curveMonotoneX)
 * without bundling the full D3 library into the initial JS chunk.
 */
function buildMonotoneSparklinePaths(
  points: Array<{ x: number; y: number }>,
  baselineY: number
): { linePath: string; areaPath: string } {
  const n = points.length;
  if (n === 0) return { linePath: '', areaPath: '' };
  if (n === 1) {
    const p = points[0];
    const line = `M${fmtCoord(p.x)},${fmtCoord(p.y)}`;
    return {
      linePath: line,
      areaPath: `${line}L${fmtCoord(p.x)},${fmtCoord(baselineY)}Z`,
    };
  }

  const dx = new Array<number>(n - 1);
  const slopes = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = points[i + 1].x - points[i].x;
    slopes[i] = dx[i] !== 0 ? (points[i + 1].y - points[i].y) / dx[i] : 0;
  }

  const tangents = new Array<number>(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slopes[i - 1];
    const s1 = slopes[i];
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
    } else {
      const h0 = dx[i - 1];
      const h1 = dx[i];
      const common = h0 + h1;
      tangents[i] = (3 * common) / ((common + h1) / s0 + (common + h0) / s1);
    }
  }

  let line = `M${fmtCoord(points[0].x)},${fmtCoord(points[0].y)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const h = dx[i] / 3;
    const cp1x = p0.x + h;
    const cp1y = p0.y + tangents[i] * h;
    const cp2x = p1.x - h;
    const cp2y = p1.y - tangents[i + 1] * h;
    line += `C${fmtCoord(cp1x)},${fmtCoord(cp1y)},${fmtCoord(cp2x)},${fmtCoord(cp2y)},${fmtCoord(p1.x)},${fmtCoord(p1.y)}`;
  }

  const first = points[0];
  const last = points[n - 1];
  const area = `${line}L${fmtCoord(last.x)},${fmtCoord(baselineY)}L${fmtCoord(first.x)},${fmtCoord(baselineY)}Z`;
  return { linePath: line, areaPath: area };
}

export const FlagActivitySparkline = React.memo(function FlagActivitySparkline({
  flagKey,
  flagName,
  counts,
  loading = false,
  compact = false,
  onOpenHistory,
}: FlagActivitySparklineProps) {
  const gradientId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = counts && counts.length > 0 ? counts : EMPTY_SERIES;
  const width = compact ? 68 : 96;
  const height = compact ? 18 : 26;
  const padX = 2.5;
  const padTop = 3;
  const padBottom = 2.5;

  const {
    totalChanges,
    activeDays,
    maxCount,
    xScale,
    yScale,
    linePath,
    areaPath,
    lastActiveIdx,
  } = useMemo(() => {
    let total = 0;
    let active = 0;
    let lastActive = -1;
    let peak = 0;
    for (let i = 0; i < series.length; i += 1) {
      const v = series[i] || 0;
      total += v;
      if (v > peak) peak = v;
      if (v > 0) {
        active += 1;
        lastActive = i;
      }
    }

    const xDomainMax = Math.max(1, series.length - 1);
    const xSpan = width - 2 * padX;
    const xFn = Object.assign(
      (idx: number) => padX + (idx / xDomainMax) * xSpan,
      {
        invert: (px: number) => ((px - padX) / (xSpan || 1)) * xDomainMax,
      }
    );

    const yDomainMax = Math.max(1, peak);
    const baselineY = height - padBottom;
    const ySpan = baselineY - padTop;
    const yFn = (val: number) => baselineY - (val / yDomainMax) * ySpan;

    const points = series.map((val, idx) => ({ x: xFn(idx), y: yFn(val || 0) }));
    const { linePath: computedLine, areaPath: computedArea } = buildMonotoneSparklinePaths(
      points,
      baselineY
    );

    return {
      totalChanges: total,
      activeDays: active,
      maxCount: peak,
      xScale: xFn,
      yScale: yFn,
      linePath: computedLine,
      areaPath: computedArea,
      lastActiveIdx: lastActive,
    };
  }, [series, width, height, padX, padTop, padBottom]);

  if (loading && !counts) {
    return (
      <div
        className={`inline-flex items-center gap-2 animate-pulse ${compact ? 'h-[18px]' : 'h-[26px]'}`}
        aria-label="Loading 30-day activity"
      >
        <div
          className={`rounded bg-slate-200/80 dark:bg-slate-800 ${compact ? 'w-[68px] h-3.5' : 'w-[96px] h-5'}`}
        />
        <div className="w-4 h-3 rounded bg-slate-100 dark:bg-slate-800/80" />
      </div>
    );
  }

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = Math.max(padX, Math.min(width - padX, e.clientX - rect.left));
    const idx = Math.round(xScale.invert(localX));
    setHoverIdx(Math.max(0, Math.min(series.length - 1, idx)));
  };

  const hasActivity = totalChanges > 0;
  const hoveredValue = hoverIdx !== null ? series[hoverIdx] || 0 : null;
  const hoveredDate = hoverIdx !== null ? formatBucketDay(hoverIdx, series.length) : null;

  return (
    <div className="relative inline-flex items-center group/spark">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenHistory(flagKey);
        }}
        title={`${flagName}: ${totalChanges} change${totalChanges === 1 ? '' : 's'} across ${activeDays} day${activeDays === 1 ? '' : 's'} in the last ${series.length} days. Click to inspect history.`}
        aria-label={`${flagName}: ${totalChanges} change${totalChanges === 1 ? '' : 's'} in the last ${series.length} days. Open change history.`}
        className={`inline-flex items-center gap-2 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF]/50 ${
          compact
            ? 'px-1.5 py-0.5 hover:bg-slate-100 dark:hover:bg-slate-800/80'
            : 'px-1.5 py-1 -mx-1.5 -my-1 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
        }`}
      >
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="overflow-visible shrink-0"
          role="img"
          aria-hidden="true"
          onMouseMove={compact ? undefined : handleMouseMove}
          onMouseLeave={compact ? undefined : () => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#405BFF" stopOpacity={0.28} />
              <stop offset="100%" stopColor="#405BFF" stopOpacity={0.02} />
            </linearGradient>
          </defs>

          {/* Baseline */}
          <line
            x1={padX}
            y1={height - padBottom}
            x2={width - padX}
            y2={height - padBottom}
            className="stroke-slate-200 dark:stroke-slate-700/80"
            strokeWidth={1}
          />

          {hasActivity ? (
            <>
              <path d={areaPath} fill={`url(#${gradientId})`} />
              <path
                d={linePath}
                fill="none"
                className="stroke-[#405BFF] dark:stroke-[#7B91FF]"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Subtle marker on the most recent active day when idle */}
              {hoverIdx === null && lastActiveIdx >= 0 && (
                <circle
                  cx={xScale(lastActiveIdx)}
                  cy={yScale(series[lastActiveIdx])}
                  r={compact ? 1.75 : 2.25}
                  className="fill-[#405BFF] dark:fill-[#7B91FF]"
                />
              )}
            </>
          ) : (
            <line
              x1={padX}
              y1={height - padBottom}
              x2={width - padX}
              y2={height - padBottom}
              className="stroke-slate-300 dark:stroke-slate-600"
              strokeWidth={1.25}
              strokeDasharray="2 2"
            />
          )}

          {/* Interactive hover guide + point marker */}
          {hoverIdx !== null && (
            <>
              <line
                x1={xScale(hoverIdx)}
                y1={padTop - 1}
                x2={xScale(hoverIdx)}
                y2={height - padBottom}
                className="stroke-slate-400/70 dark:stroke-slate-500/70"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <circle
                cx={xScale(hoverIdx)}
                cy={yScale(series[hoverIdx])}
                r={2.75}
                className={
                  series[hoverIdx] > 0
                    ? 'fill-[#405BFF] dark:fill-[#7B91FF] stroke-white dark:stroke-[#111827]'
                    : 'fill-slate-400 dark:fill-slate-500 stroke-white dark:stroke-[#111827]'
                }
                strokeWidth={1.25}
              />
            </>
          )}
        </svg>

        <span
          className={`font-mono tabular-nums text-right leading-none ${
            compact ? 'text-[11px] min-w-[16px]' : 'text-xs min-w-[20px]'
          } ${
            hasActivity
              ? 'font-semibold text-slate-700 dark:text-slate-200 group-hover/spark:text-[#405BFF] dark:group-hover/spark:text-[#7B91FF]'
              : 'text-slate-400 dark:text-slate-500'
          }`}
        >
          {totalChanges}
        </span>
      </button>

      {/* Lightweight hover tooltip (desktop) */}
      {!compact && hoverIdx !== null && hoveredValue !== null && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-30 whitespace-nowrap rounded-md border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-slate-800 px-2 py-1 text-[11px] text-white shadow-lg"
        >
          <span className="font-medium text-slate-300">{hoveredDate}:</span>{' '}
          <span className="font-mono font-semibold tabular-nums">
            {hoveredValue} {hoveredValue === 1 ? 'change' : 'changes'}
          </span>
          {maxCount > 0 && (
            <span className="text-slate-400 ml-1.5">({totalChanges} / 30d)</span>
          )}
        </div>
      )}
    </div>
  );
});
