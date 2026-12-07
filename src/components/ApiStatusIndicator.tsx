import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, RefreshCw, WifiOff } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { getProviderDisplayHost } from '../config/providers';
import type { ApiHealthStatus } from '../types/featureFlags';

const MAX_LATENCY_WINDOW = 5;

type LatencyTier = 'fast' | 'moderate' | 'slow';

function getLatencyTier(ms: number): LatencyTier {
  if (ms >= 1500) return 'slow';
  if (ms >= 600) return 'moderate';
  return 'fast';
}

function getLatencyTierMeta(tier: LatencyTier): {
  label: string;
  textClass: string;
  barClass: string;
} {
  if (tier === 'slow') {
    return {
      label: 'Slow · Bottleneck',
      textClass: 'text-rose-600 dark:text-rose-400',
      barClass: 'bg-[#DC2626]',
    };
  }
  if (tier === 'moderate') {
    return {
      label: 'Elevated',
      textClass: 'text-amber-600 dark:text-amber-400',
      barClass: 'bg-[#D97706]',
    };
  }
  return {
    label: 'Fast',
    textClass: 'text-emerald-600 dark:text-emerald-400',
    barClass: 'bg-[#16A34A]',
  };
}

function formatRelativeAge(timestamp: number | null, now: number): string {
  if (!timestamp) return 'Not checked yet';
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

const STATUS_META: Record<
  ApiHealthStatus,
  {
    shortLabel: string;
    compactLabel: string;
    headline: string;
    dotClass: string;
    textClass: string;
  }
> = {
  checking: {
    shortLabel: 'Checking API',
    compactLabel: 'API',
    headline: 'Checking Provider API',
    dotClass: 'bg-slate-400 dark:bg-slate-500',
    textClass: 'text-slate-600 dark:text-slate-300',
  },
  operational: {
    shortLabel: 'API Online',
    compactLabel: 'Online',
    headline: 'Provider API Operational',
    dotClass: 'bg-[#16A34A]',
    textClass: 'text-slate-700 dark:text-slate-200',
  },
  degraded: {
    shortLabel: 'API Degraded',
    compactLabel: 'Slow',
    headline: 'Provider API Degraded',
    dotClass: 'bg-[#D97706]',
    textClass: 'text-amber-700 dark:text-amber-300',
  },
  unauthorized: {
    shortLabel: 'Key Rejected',
    compactLabel: 'Auth',
    headline: 'API Reachable · Auth Error',
    dotClass: 'bg-[#D97706]',
    textClass: 'text-amber-700 dark:text-amber-300',
  },
  unreachable: {
    shortLabel: 'API Offline',
    compactLabel: 'Offline',
    headline: 'Provider API Unreachable',
    dotClass: 'bg-[#DC2626]',
    textClass: 'text-rose-700 dark:text-rose-300',
  },
};

interface ApiStatusIndicatorProps {
  compact?: boolean;
}

export function ApiStatusIndicator({ compact = false }: ApiStatusIndicatorProps) {
  const {
    mode,
    providerConfig,
    recentApiLatencies,
    apiHealth: health,
    apiHealthChecking: checking,
    browserOffline,
    checkApiHealthNow,
    openConnectionModal,
  } = useWorkspace();

  const [popoverOpen, setPopoverOpen] = useState<boolean>(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Refresh the "Last checked" relative counter while the popover is open
  useEffect(() => {
    if (!popoverOpen) return undefined;
    setNowTick(Date.now());
    const ticker = window.setInterval(() => setNowTick(Date.now()), 5_000);
    return () => window.clearInterval(ticker);
  }, [popoverOpen]);

  // Close popover on outside click or Escape key
  useEffect(() => {
    if (!popoverOpen) return undefined;

    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPopoverOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [popoverOpen]);

  const latencyStats = useMemo(() => {
    const samples = recentApiLatencies.slice(0, MAX_LATENCY_WINDOW);
    if (samples.length === 0) {
      return {
        samples,
        count: 0,
        avgMs: null as number | null,
        maxMs: null as number | null,
        tier: null as LatencyTier | null,
      };
    }
    const total = samples.reduce((sum, s) => sum + s.durationMs, 0);
    const avgMs = Math.round(total / samples.length);
    const maxMs = Math.max(...samples.map((s) => s.durationMs));
    return {
      samples,
      count: samples.length,
      avgMs,
      maxMs,
      tier: getLatencyTier(avgMs),
    };
  }, [recentApiLatencies]);

  const effectiveStatus: ApiHealthStatus = browserOffline
    ? 'unreachable'
    : health?.status && health.status in STATUS_META
      ? health.status
      : 'checking';

  const meta = STATUS_META[effectiveStatus] ?? STATUS_META.checking;
  const activeProviderName = health?.providerName || providerConfig.providerName || 'Provider';
  const headline = browserOffline
    ? 'Browser Offline'
    : effectiveStatus === 'operational'
      ? `${activeProviderName} Operational`
      : effectiveStatus === 'degraded'
        ? `${activeProviderName} Degraded`
        : effectiveStatus === 'unreachable'
          ? `${activeProviderName} Unreachable`
          : effectiveStatus === 'checking'
            ? `Checking ${activeProviderName}`
            : meta.headline;
  const avgTierMeta = latencyStats.tier ? getLatencyTierMeta(latencyStats.tier) : null;
  const displayHost = health?.host || getProviderDisplayHost(providerConfig);
  const displayEndpoint =
    health?.endpoint ||
    `${providerConfig.apiPathPrefix || '/api/v2'}${mode === 'live' ? '/projects' : '/public-ip-list'}`;
  const displayMessage = browserOffline
    ? 'Your browser appears to be offline. Health checks will resume automatically once network access returns.'
    : health?.message || `Verifying connectivity to ${activeProviderName}…`;

  const triggerAvgColor =
    latencyStats.tier === 'slow'
      ? 'text-rose-600 dark:text-rose-400'
      : latencyStats.tier === 'moderate'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-500 dark:text-slate-400';

  const latencySummaryTitle =
    latencyStats.avgMs !== null
      ? `Avg ${latencyStats.avgMs}ms across last ${latencyStats.count} API ${latencyStats.count === 1 ? 'call' : 'calls'}`
      : 'Measuring API latency';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setPopoverOpen((prev) => !prev)}
        aria-expanded={popoverOpen}
        aria-haspopup="dialog"
        aria-label={`${activeProviderName} API status: ${meta.shortLabel}. ${latencySummaryTitle}`}
        title={`${headline} (${displayHost}) · ${latencySummaryTitle}`}
        className={
          compact
            ? 'min-h-[38px] inline-flex items-center gap-1.5 px-2 py-1 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#111827] active:bg-slate-100 dark:active:bg-slate-800 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF]'
            : 'inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800/70 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF]'
        }
      >
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`}
          aria-hidden="true"
        />
        {compact ? (
          <>
            <span className={meta.textClass}>{meta.compactLabel}</span>
            {!browserOffline && latencyStats.avgMs !== null && (
              <span className={`font-mono tabular-nums text-[10.5px] ${triggerAvgColor}`}>
                {latencyStats.avgMs}ms
              </span>
            )}
          </>
        ) : (
          <>
            <span className={meta.textClass}>{meta.shortLabel}</span>
            {!browserOffline && latencyStats.avgMs !== null && (
              <>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className={`font-mono tabular-nums text-[11px] ${triggerAvgColor}`}>
                  avg {latencyStats.avgMs}ms
                </span>
              </>
            )}
          </>
        )}
      </button>

      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Provider REST API connectivity and latency details"
          className="absolute right-0 mt-2 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] shadow-lg z-40 p-4 text-left"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 shrink-0">
              {effectiveStatus === 'operational' ? (
                <CheckCircle2 className="w-4 h-4 text-[#16A34A]" aria-hidden="true" />
              ) : effectiveStatus === 'unauthorized' ? (
                <KeyRound className="w-4 h-4 text-[#D97706]" aria-hidden="true" />
              ) : effectiveStatus === 'degraded' ? (
                <AlertTriangle className="w-4 h-4 text-[#D97706]" aria-hidden="true" />
              ) : effectiveStatus === 'unreachable' ? (
                <WifiOff className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              ) : (
                <RefreshCw className="w-4 h-4 text-slate-400 animate-spin" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                {headline}
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {displayMessage}
              </p>
            </div>
          </div>

          <dl className="mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800/90 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">
                Avg latency ({latencyStats.count}/{MAX_LATENCY_WINDOW} calls)
              </dt>
              <dd className="flex items-center gap-1.5 font-mono tabular-nums text-[11px]">
                {latencyStats.avgMs !== null && avgTierMeta ? (
                  <>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {latencyStats.avgMs}ms
                    </span>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className={`font-sans font-medium ${avgTierMeta.textClass}`}>
                      {avgTierMeta.label}
                    </span>
                  </>
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">—</span>
                )}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Provider host</dt>
              <dd className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">
                {displayHost}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Health probe</dt>
              <dd className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">
                {displayEndpoint}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Last probe</dt>
              <dd className="font-mono tabular-nums text-[11px] text-slate-800 dark:text-slate-200">
                {browserOffline
                  ? 'Offline'
                  : health
                    ? `HTTP ${health.httpStatus ?? 'ERR'} · ${health.latencyMs}ms`
                    : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-slate-500 dark:text-slate-400">Last checked</dt>
              <dd className="tabular-nums text-slate-600 dark:text-slate-300">
                {formatRelativeAge(health?.checkedAt ?? null, nowTick)} · every 60s
              </dd>
            </div>
          </dl>

          {latencyStats.samples.length > 0 && (
            <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800/90">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  Recent API calls
                </span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                  Peak {latencyStats.maxMs}ms
                </span>
              </div>
              <ul className="space-y-1.5">
                {latencyStats.samples.map((sample) => {
                  const tierMeta = getLatencyTierMeta(getLatencyTier(sample.durationMs));
                  const barScale = Math.max(latencyStats.maxMs || 1, 1000);
                  const ratio = Math.min(1, sample.durationMs / barScale);
                  const widthClass =
                    ratio >= 0.92
                      ? 'w-full'
                      : ratio >= 0.8
                        ? 'w-5/6'
                        : ratio >= 0.7
                          ? 'w-3/4'
                          : ratio >= 0.6
                            ? 'w-2/3'
                            : ratio >= 0.45
                              ? 'w-1/2'
                              : ratio >= 0.3
                                ? 'w-1/3'
                                : ratio >= 0.2
                                  ? 'w-1/4'
                                  : ratio >= 0.12
                                    ? 'w-1/6'
                                    : 'w-1/12';
                  return (
                    <li key={sample.id} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-mono text-slate-600 dark:text-slate-300 truncate min-w-0">
                          <span className="font-semibold text-slate-800 dark:text-slate-100 mr-1">
                            {sample.method}
                          </span>
                          {sample.endpoint}
                        </span>
                        <span className="font-mono tabular-nums shrink-0 flex items-center gap-1.5">
                          <span
                            className={
                              sample.ok
                                ? 'text-slate-400 dark:text-slate-500'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {sample.status ?? 'ERR'}
                          </span>
                          <span className={`font-medium ${tierMeta.textClass}`}>
                            {sample.durationMs}ms
                          </span>
                        </span>
                      </div>
                      <div className="h-1 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className={`h-full rounded-full ${tierMeta.barClass} ${widthClass}`} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800/90 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void checkApiHealthNow()}
              disabled={checking}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              <span>{checking ? 'Checking…' : 'Check now'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPopoverOpen(false);
                openConnectionModal('api');
              }}
              className="text-xs font-medium text-[#405BFF] hover:text-[#3047D9] dark:text-[#7D90FF] dark:hover:text-[#99A8FF] transition-colors whitespace-nowrap shrink-0"
            >
              {mode === 'live' ? 'Connection settings' : 'Connect Live API'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
