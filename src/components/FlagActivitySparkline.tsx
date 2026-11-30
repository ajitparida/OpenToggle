import * as d3 from 'd3';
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
    for (let i = 0; i < series.length; i += 1) {
      const v = series[i] || 0;
      total += v;
      if (v > 0) {
        active += 1;
        lastActive = i;
      }
    }

    const peak = d3.max(series) ?? 0;
    const x = d3
      .scaleLinear()
      .domain([0, Math.max(1, series.length - 1)])
      .range([padX, width - padX]);

    const y = d3
      .scaleLinear()
      .domain([0, Math.max(1, peak)])
      .range([height - padBottom, padTop]);

    const lineGen = d3
      .line<number>()
      .x((_, i) => x(i))
      .y((d) => y(d))
      .curve(d3.curveMonotoneX);

    const areaGen = d3
      .area<number>()
      .x((_, i) => x(i))
      .y0(height - padBottom)
      .y1((d) => y(d))
      .curve(d3.curveMonotoneX);

    return {
      totalChanges: total,
      activeDays: active,
      maxCount: peak,
      xScale: x,
      yScale: y,
      linePath: lineGen(series) || '',
      areaPath: areaGen(series) || '',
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
