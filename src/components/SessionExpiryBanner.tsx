import { Clock, KeyRound, Loader2, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { ExtendDurationDays } from '../types/launchdarkly';

const MULTI_DAY_EARLY_WARNING_MS = 24 * 60 * 60 * 1000; // 24 hours for 7d/30d sessions
const ONE_DAY_EARLY_WARNING_MS = 4 * 60 * 60 * 1000; // 4 hours for 1-day sessions
const EPHEMERAL_EARLY_WARNING_MS = 2 * 60 * 60 * 1000; // 2 hours for 12h session-only
const URGENT_WARNING_WINDOW_MS = 5 * 60 * 1000; // 5 minutes before expiration
const EXTEND_CHOICES: ExtendDurationDays[] = [1, 7, 30];

function formatUrgentCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function formatEarlyRemaining(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours >= 1) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

export function SessionExpiryBanner() {
  const {
    mode,
    sessionExpiresAt,
    sessionMaxExpiresAt,
    sessionRememberDays,
    extendLiveSession,
    notifySessionExpired,
    openConnectionModal,
    pushToast,
  } = useWorkspace();

  const earlyWarningWindowMs =
    sessionRememberDays >= 7
      ? MULTI_DAY_EARLY_WARNING_MS
      : sessionRememberDays === 1
        ? ONE_DAY_EARLY_WARNING_MS
        : EPHEMERAL_EARLY_WARNING_MS;

  const [now, setNow] = useState<number>(() => Date.now());
  const [wakeTick, setWakeTick] = useState<number>(0);
  const [dismissedEarlyForExp, setDismissedEarlyForExp] = useState<number | null>(null);
  const [dismissedUrgentForExp, setDismissedUrgentForExp] = useState<number | null>(null);
  const [extendingDays, setExtendingDays] = useState<ExtendDurationDays | null>(null);

  useEffect(() => {
    if (mode !== 'live' || !sessionExpiresAt) return undefined;

    const current = Date.now();
    setNow(current);
    const remaining = sessionExpiresAt - current;

    if (remaining <= 0) {
      notifySessionExpired();
      return undefined;
    }

    // Outside the early warning window: schedule a single wake-up timer for the exact threshold
    if (remaining > earlyWarningWindowMs) {
      const delay = Math.min(remaining - earlyWarningWindowMs, 2_147_483_647);
      const wakeTimer = window.setTimeout(() => {
        setNow(Date.now());
        setWakeTick((t) => t + 1);
      }, delay);
      return () => window.clearTimeout(wakeTimer);
    }

    // Between early warning and 5 minutes remaining: tick every 30s and wake accurately at the 5-minute mark
    if (remaining > URGENT_WARNING_WINDOW_MS) {
      const toUrgent = remaining - URGENT_WARNING_WINDOW_MS;
      const urgentTimer = window.setTimeout(() => {
        setNow(Date.now());
        setWakeTick((t) => t + 1);
      }, Math.min(toUrgent, 2_147_483_647));

      const minuteInterval = window.setInterval(() => {
        setNow(Date.now());
      }, 30_000);

      return () => {
        window.clearTimeout(urgentTimer);
        window.clearInterval(minuteInterval);
      };
    }

    // Inside the 5-minute urgent window: tick every second locally
    const interval = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      if (sessionExpiresAt - ts <= 0) {
        window.clearInterval(interval);
        notifySessionExpired();
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [mode, sessionExpiresAt, earlyWarningWindowMs, wakeTick, notifySessionExpired]);

  if (mode !== 'live' || !sessionExpiresAt) return null;

  const remainingMs = sessionExpiresAt - now;
  if (remainingMs <= 0 || remainingMs > earlyWarningWindowMs) return null;

  const isUrgent = remainingMs <= URGENT_WARNING_WINDOW_MS;
  if (isUrgent && dismissedUrgentForExp === sessionExpiresAt) return null;
  if (!isUrgent && dismissedEarlyForExp === sessionExpiresAt) return null;

  const atHardCap = Boolean(sessionMaxExpiresAt && sessionMaxExpiresAt - now <= 60 * 60 * 1000);

  const handleExtend = async (days: ExtendDurationDays) => {
    setExtendingDays(days);
    try {
      await extendLiveSession(days);
      setDismissedEarlyForExp(null);
      setDismissedUrgentForExp(null);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not extend session',
        description: err instanceof Error ? err.message : 'Please reconnect your Access Token.',
      });
    } finally {
      setExtendingDays(null);
    }
  };

  return (
    <div
      role="alert"
      aria-live={isUrgent ? 'assertive' : 'polite'}
      className={`fixed bottom-[76px] lg:bottom-5 left-3 right-3 sm:left-5 sm:right-auto sm:max-w-md z-50 rounded-2xl border bg-white dark:bg-[#161B22] shadow-2xl p-4 animate-sheet-up ${
        isUrgent
          ? 'border-amber-300 dark:border-amber-700/80'
          : 'border-slate-200 dark:border-slate-700'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isUrgent
              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
              : 'bg-[#405BFF]/10 text-[#405BFF] dark:text-[#8CA0FF]'
          }`}
        >
          <Clock className="w-4.5 h-4.5" />
        </div>

        <div className="flex-1 min-w-0 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <span>{isUrgent ? 'Session expiring in' : 'Token session expires in'}</span>
                <span
                  className={`font-mono tabular-nums ${
                    isUrgent
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-[#405BFF] dark:text-[#8CA0FF]'
                  }`}
                >
                  {isUrgent
                    ? formatUrgentCountdown(remainingMs)
                    : formatEarlyRemaining(remainingMs)}
                </span>
              </div>
              <p className="text-[11.5px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                {atHardCap
                  ? 'Approaching the 30-day maximum session lifetime. Reconnect your LaunchDarkly token to start a fresh window.'
                  : 'Extend your encrypted session now to avoid interruption mid-action.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                isUrgent
                  ? setDismissedUrgentForExp(sessionExpiresAt)
                  : setDismissedEarlyForExp(sessionExpiresAt)
              }
              aria-label="Dismiss expiration warning"
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {atHardCap ? (
              <button
                type="button"
                onClick={() => openConnectionModal('api')}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>Reconnect token</span>
              </button>
            ) : (
              EXTEND_CHOICES.map((days) => {
                const busy = extendingDays === days;
                return (
                  <button
                    key={days}
                    type="button"
                    disabled={extendingDays !== null}
                    onClick={() => void handleExtend(days)}
                    className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
                  >
                    {busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    <span>
                      +{days} {days === 1 ? 'day' : 'days'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
