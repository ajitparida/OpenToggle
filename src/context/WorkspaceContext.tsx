import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { buildDefaultProviderConfig } from '../config/providers';
import { FeatureFlagClient } from '../services/flagApiClient';
import { sandboxEngine } from '../services/sandboxEngine';
import type {
  ApiHealthResult,
  ApiLatencySample,
  ApiRegion,
  CallerIdentity,
  Environment,
  ExtendDurationDays,
  NavSection,
  PendingChangeReview,
  Project,
  ProviderConnectionConfig,
  RateLimitInfo,
  SessionDurationDays,
  ToastItem,
  WorkspaceMode,
} from '../types/featureFlags';
import {
  loadPinnedEnvsMap,
  loadProjectPinnedEnvs,
  saveProjectPinnedEnvs,
  type PinnedEnvsMap,
} from '../utils/pinnedEnvsStorage';
import {
  focusPrimarySearchInput,
  hasOpenModalDialog,
  isEditableTarget,
} from '../utils/keyboard';
import { queryCache } from '../utils/queryCache';
import { ToastProvider, useToastActions } from './ToastContext';

const SANDBOX_IDENTITY: CallerIdentity = {
  firstName: 'Alex',
  lastName: 'Morgan',
  email: 'alex.morgan@sandbox.local',
  role: 'Admin (Sandbox)',
  tokenName: 'Interactive Sandbox',
};

interface WorkspaceContextValue {
  mode: WorkspaceMode;
  region: ApiRegion;
  providerConfig: ProviderConnectionConfig;
  sessionRestoring: boolean;
  sessionVersion: number;
  sessionExpiresAt: number | null;
  sessionMaxExpiresAt: number | null;
  sessionIdleExpiresAt: number | null;
  sessionRememberDays: SessionDurationDays;
  persistentSecretConfigured: boolean;
  callerIdentity: CallerIdentity | null;
  rateLimit: RateLimitInfo | null;
  recentApiLatencies: ApiLatencySample[];
  apiHealth: ApiHealthResult | null;
  apiHealthChecking: boolean;
  browserOffline: boolean;
  checkApiHealthNow: () => Promise<void>;
  client: FeatureFlagClient;
  theme: 'light' | 'dark';
  toggleTheme: () => void;

  projects: Project[];
  projectsLoading: boolean;
  projectsError: string | null;
  activeProject: Project | null;
  activeEnvironment: Environment | null;
  activeProjectKey: string;
  activeEnvKey: string;
  setActiveProjectKey: (key: string) => void;
  setActiveEnvKey: (key: string) => void;
  pinnedEnvKeys: string[];
  pinnedEnvironments: Environment[];
  pinEnvironment: (envKey: string, force?: boolean) => void;
  unpinEnvironment: (envKey: string) => void;
  togglePinnedEnvironment: (envKey: string) => void;
  pinAllEnvironments: () => void;
  resetPinnedEnvironments: () => void;
  refreshProjects: () => Promise<void>;

  activeNav: NavSection;
  setActiveNav: (nav: NavSection) => void;
  selectedFlagKey: string | null;
  setSelectedFlagKey: (key: string | null) => void;
  openFlag: (flagKey: string, envKey?: string) => void;

  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;

  connectionModalOpen: boolean;
  connectionModalTab: 'api' | 'sdk';
  setConnectionModalOpen: (open: boolean) => void;
  openConnectionModal: (tab?: 'api' | 'sdk') => void;
  connectLiveApi: (
    apiKey: string,
    provider: ProviderConnectionConfig,
    rememberDays?: SessionDurationDays
  ) => Promise<void>;
  extendLiveSession: (rememberDays: ExtendDurationDays) => Promise<void>;
  notifySessionExpired: () => void;
  disconnectToSandbox: () => Promise<void>;
  resetSandbox: () => Promise<void>;

  pendingReview: PendingChangeReview | null;
  requestReviewAndSave: (review: PendingChangeReview) => void;
  closeReviewModal: () => void;

  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;

  // Triggered whenever data mutations happen so views can refresh
  dataVersion: number;
  bumpDataVersion: () => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const DEFAULT_REMEMBER_DAYS: SessionDurationDays = 1;
const SESSION_SYNC_CHANNEL = 'ft_console_session_sync';

type SessionSyncMessage =
  | {
      type: 'DISCONNECTED';
      senderId: string;
      reason: 'logout' | 'expired';
    }
  | {
      type: 'SESSION_UPDATED';
      senderId: string;
      region: ApiRegion;
      provider: ProviderConnectionConfig;
      rememberDays: SessionDurationDays;
      expiresAt: number | null;
      maxExpiresAt: number | null;
      idleExpiresAt: number | null;
      callerIdentity: CallerIdentity | null;
    };

const ALLOWED_BROADCAST_PROVIDER_IDS = new Set([
  'rest-v2',
  'flagsmith',
  'unleash',
  'growthbook',
  'split',
  'custom',
]);
const ALLOWED_BROADCAST_REGIONS = new Set<ApiRegion>(['us', 'eu', 'custom']);
const ALLOWED_BROADCAST_AUTH_HEADERS = new Set([
  'Authorization',
  'X-API-Key',
  'Api-Key',
  'X-Auth-Token',
]);
const ALLOWED_BROADCAST_AUTH_SCHEMES = new Set(['raw', 'Bearer', 'Token', 'Api-Key']);
const ALLOWED_BROADCAST_DURATIONS = new Set<SessionDurationDays>([0, 1, 7, 30]);
const MAX_BROADCAST_HORIZON_MS = 31 * 24 * 60 * 60 * 1000;

function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isValidNullableTimestamp(val: unknown): val is number | null {
  return (
    val === null ||
    (typeof val === 'number' &&
      Number.isFinite(val) &&
      val > 0 &&
      val <= Date.now() + MAX_BROADCAST_HORIZON_MS)
  );
}

function isValidBroadcastProvider(raw: unknown): raw is ProviderConnectionConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.providerId !== 'string' ||
    !ALLOWED_BROADCAST_PROVIDER_IDS.has(candidate.providerId)
  ) {
    return false;
  }
  if (typeof candidate.providerName !== 'string' || candidate.providerName.length > 100) {
    return false;
  }
  if (
    typeof candidate.region !== 'string' ||
    !ALLOWED_BROADCAST_REGIONS.has(candidate.region as ApiRegion)
  ) {
    return false;
  }
  if (typeof candidate.apiBaseUrl !== 'string' || candidate.apiBaseUrl.length > 512) {
    return false;
  }
  try {
    const parsedUrl = new URL(candidate.apiBaseUrl);
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
      return false;
    }
  } catch {
    return false;
  }
  if (typeof candidate.apiPathPrefix !== 'string' || candidate.apiPathPrefix.length > 128) {
    return false;
  }
  if (
    typeof candidate.authHeaderName !== 'string' ||
    !ALLOWED_BROADCAST_AUTH_HEADERS.has(candidate.authHeaderName)
  ) {
    return false;
  }
  if (
    typeof candidate.authScheme !== 'string' ||
    !ALLOWED_BROADCAST_AUTH_SCHEMES.has(candidate.authScheme)
  ) {
    return false;
  }
  return true;
}

function sanitizeBroadcastIdentity(raw: unknown): CallerIdentity | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  return {
    firstName: typeof c.firstName === 'string' ? c.firstName.slice(0, 100) : undefined,
    lastName: typeof c.lastName === 'string' ? c.lastName.slice(0, 100) : undefined,
    email: typeof c.email === 'string' ? c.email.slice(0, 200) : undefined,
    role: typeof c.role === 'string' ? c.role.slice(0, 100) : undefined,
    tokenName: typeof c.tokenName === 'string' ? c.tokenName.slice(0, 120) : undefined,
    memberId: typeof c.memberId === 'string' ? c.memberId.slice(0, 120) : undefined,
  };
}

function WorkspaceProviderInner({ children }: { children: React.ReactNode }) {
  const { pushToast, dismissToast } = useToastActions();

  const [mode, setMode] = useState<WorkspaceMode>('sandbox');
  const [providerConfig, setProviderConfig] = useState<ProviderConnectionConfig>(() =>
    buildDefaultProviderConfig('rest-v2', 'us')
  );
  const [region, setRegion] = useState<ApiRegion>('us');
  const [sessionRestoring, setSessionRestoring] = useState<boolean>(true);
  const [sessionVersion, setSessionVersion] = useState<number>(0);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const [sessionMaxExpiresAt, setSessionMaxExpiresAt] = useState<number | null>(null);
  const [sessionIdleExpiresAt, setSessionIdleExpiresAt] = useState<number | null>(null);
  const [sessionRememberDays, setSessionRememberDays] = useState<SessionDurationDays>(DEFAULT_REMEMBER_DAYS);
  const [persistentSecretConfigured, setPersistentSecretConfigured] = useState<boolean>(true);
  const [callerIdentity, setCallerIdentity] = useState<CallerIdentity | null>(SANDBOX_IDENTITY);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo | null>(null);
  const [recentApiLatencies, setRecentApiLatencies] = useState<ApiLatencySample[]>([]);
  const [apiHealth, setApiHealth] = useState<ApiHealthResult | null>(null);
  const [apiHealthChecking, setApiHealthChecking] = useState<boolean>(true);
  const [browserOffline, setBrowserOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState<boolean>(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [activeProjectKey, setActiveProjectKeyState] = useState<string>('');
  const [activeEnvKey, setActiveEnvKeyState] = useState<string>('');
  const [pinnedEnvsMap, setPinnedEnvsMap] = useState<PinnedEnvsMap>(() => loadPinnedEnvsMap());

  const [activeNav, setActiveNavState] = useState<NavSection>('flags');
  const [selectedFlagKey, setSelectedFlagKey] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [connectionModalOpen, setConnectionModalOpen] = useState<boolean>(false);
  const [connectionModalTab, setConnectionModalTab] = useState<'api' | 'sdk'>('api');
  const [pendingReview, setPendingReview] = useState<PendingChangeReview | null>(null);
  const [dataVersion, setDataVersion] = useState<number>(0);

  const sessionExpiredNotifiedRef = useRef(false);
  const tabIdRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `tab-${Math.random().toString(36).slice(2)}`
  );
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);
  // Holds only the opaque server-encrypted AES-256-GCM blob in memory as iframe fallback (never raw API key, never persisted in storage)
  const sealedSessionRef = useRef<string | undefined>(undefined);
  // Monotonic generation counter invalidating stale async session verifications after disconnects or newer updates
  const sessionSyncEpochRef = useRef<number>(0);
  const sessionVersionRef = useRef<number>(0);
  const projectsReqSeqRef = useRef<number>(0);
  const modeRef = useRef<WorkspaceMode>(mode);
  modeRef.current = mode;
  const healthAbortRef = useRef<AbortController | null>(null);
  const lastHealthCheckedRef = useRef<number>(0);

  const bumpSessionNamespace = useCallback(
    (nextMode: WorkspaceMode, nextProvider: ProviderConnectionConfig) => {
      const nextVer = sessionVersionRef.current + 1;
      sessionVersionRef.current = nextVer;
      projectsReqSeqRef.current += 1;
      queryCache.setNamespace(
        `${nextMode}:${nextVer}:${nextProvider.providerId}:${nextProvider.apiBaseUrl}`
      );
      setSessionVersion(nextVer);
      return nextVer;
    },
    []
  );

  const postSessionSync = useCallback((msg: SessionSyncMessage) => {
    try {
      broadcastChannelRef.current?.postMessage(msg);
    } catch {
      // Ignore BroadcastChannel failures in restricted environments
    }
  }, []);

  const handleSessionRefreshed = useCallback(
    (update: { expiresAt?: number; sealedSession?: string }) => {
      if (update.sealedSession) {
        sealedSessionRef.current = update.sealedSession;
      }
      if (update.expiresAt) {
        setSessionExpiresAt(update.expiresAt);
      }
    },
    []
  );

  const recordApiLatency = useCallback((sample: ApiLatencySample) => {
    setRecentApiLatencies((prev) => [sample, ...prev].slice(0, 5));
  }, []);

  const resetToSandboxLocal = useCallback(() => {
    const defaultProvider = buildDefaultProviderConfig('rest-v2', 'us');
    sessionSyncEpochRef.current += 1;
    modeRef.current = 'sandbox';
    sealedSessionRef.current = undefined;
    clientRef.current.updateConfig({
      mode: 'sandbox',
      region: defaultProvider.region,
      provider: defaultProvider,
      sealedSession: undefined,
      onRateLimit: (info) => setRateLimit(info),
      onApiLatency: recordApiLatency,
    });
    setMode('sandbox');
    setProviderConfig(defaultProvider);
    setRegion(defaultProvider.region);
    setSessionExpiresAt(null);
    setSessionMaxExpiresAt(null);
    setSessionIdleExpiresAt(null);
    setRateLimit(null);
    setRecentApiLatencies([]);
    setCallerIdentity(SANDBOX_IDENTITY);
    setProjects([]);
    setProjectsLoading(true);
    setSelectedFlagKey(null);
    setActiveProjectKeyState('');
    setActiveEnvKeyState('');
    bumpSessionNamespace('sandbox', defaultProvider);
  }, [recordApiLatency, bumpSessionNamespace]);

  const handleSessionExpired = useCallback(
    (details?: { code?: string; message?: string }) => {
      if (sessionExpiredNotifiedRef.current) return;
      sessionExpiredNotifiedRef.current = true;
      const isMissingSecret = details?.code === 'session_secret_missing';
      if (isMissingSecret) {
        setPersistentSecretConfigured(false);
      }
      resetToSandboxLocal();
      postSessionSync({
        type: 'DISCONNECTED',
        senderId: tabIdRef.current,
        reason: 'expired',
      });
      setConnectionModalTab('api');
      setConnectionModalOpen(true);
      pushToast({
        type: 'error',
        title: isMissingSecret
          ? 'SESSION_SECRET not configured on server'
          : 'Provider session expired',
        description: isMissingSecret
          ? 'Temporary in-memory key reset after a serverless restart. Add SESSION_SECRET in your server environment variables and redeploy.'
          : 'Please reconnect your provider API key to continue in live mode.',
      });
    },
    [resetToSandboxLocal, postSessionSync, pushToast]
  );

  const clientRef = useRef<FeatureFlagClient>(
    new FeatureFlagClient({
      mode: 'sandbox',
      region: 'us',
      provider: buildDefaultProviderConfig('rest-v2', 'us'),
      onRateLimit: (info) => setRateLimit(info),
      onSessionExpired: handleSessionExpired,
      onSessionRefreshed: handleSessionRefreshed,
      onApiLatency: recordApiLatency,
    })
  );

  useEffect(() => {
    clientRef.current.updateConfig({
      mode,
      region,
      provider: providerConfig,
      sealedSession: sealedSessionRef.current,
      onRateLimit: (info) => setRateLimit(info),
      onSessionExpired: mode === 'live' ? handleSessionExpired : undefined,
      onSessionRefreshed: mode === 'live' ? handleSessionRefreshed : undefined,
      onApiLatency: recordApiLatency,
    });
  }, [mode, region, providerConfig, handleSessionExpired, handleSessionRefreshed, recordApiLatency]);

  // Sync disconnect, expiration, connection, and extensions immediately across all open browser tabs
  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(SESSION_SYNC_CHANNEL);
    } catch {
      return undefined;
    }
    broadcastChannelRef.current = channel;

    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (event.origin && typeof window !== 'undefined' && event.origin !== window.location.origin) {
        return;
      }
      const data = event.data as Partial<SessionSyncMessage> | null;
      if (
        !data ||
        typeof data !== 'object' ||
        typeof data.senderId !== 'string' ||
        data.senderId.length === 0 ||
        data.senderId.length > 128
      ) {
        return;
      }
      if (data.senderId === tabIdRef.current) return;

      if (data.type === 'DISCONNECTED') {
        const reason = data.reason === 'expired' ? 'expired' : 'logout';
        sessionExpiredNotifiedRef.current = reason === 'expired';
        resetToSandboxLocal();
        pushToast({
          type: 'info',
          title:
            reason === 'expired'
              ? 'Session expired in another tab'
              : 'Disconnected in another tab',
          description: 'This tab has switched to Sandbox Mode immediately.',
        });
      } else if (data.type === 'SESSION_UPDATED') {
        if (!isValidBroadcastProvider(data.provider)) return;
        if (!ALLOWED_BROADCAST_DURATIONS.has(data.rememberDays as SessionDurationDays)) return;
        if (
          !isValidNullableTimestamp(data.expiresAt) ||
          !isValidNullableTimestamp(data.maxExpiresAt) ||
          !isValidNullableTimestamp(data.idleExpiresAt)
        ) {
          return;
        }
        const nextProvider = data.provider;
        const safeIdentity = sanitizeBroadcastIdentity(data.callerIdentity);

        // In embedded iframes where third-party cookies may be blocked, never rely on
        // BroadcastChannel tokens; instead verify whether the partitioned cookie is active
        // via GET /api/session so this tab receives a server-verified session directly.
        if (isEmbeddedFrame()) {
          const syncEpoch = ++sessionSyncEpochRef.current;
          void clientRef.current
            .getSession()
            .then((info) => {
              // Ignore stale verification responses if a disconnect, unmount, or newer sync occurred
              if (sessionSyncEpochRef.current !== syncEpoch) return;
              if (!info.connected) {
                // If this embedded tab was already in Live Mode, an authoritative connected: false
                // response must reset it back to Sandbox Mode immediately.
                if (modeRef.current === 'live') {
                  resetToSandboxLocal();
                }
                return;
              }
              const verifiedProvider = info.provider || nextProvider;
              sessionExpiredNotifiedRef.current = false;
              sealedSessionRef.current = info.sealedSession;
              modeRef.current = 'live';
              clientRef.current.updateConfig({
                mode: 'live',
                region: verifiedProvider.region,
                provider: verifiedProvider,
                sealedSession: info.sealedSession,
                onRateLimit: (rl) => setRateLimit(rl),
                onSessionExpired: handleSessionExpired,
                onSessionRefreshed: handleSessionRefreshed,
                onApiLatency: recordApiLatency,
              });
              setRecentApiLatencies([]);
              setProviderConfig(verifiedProvider);
              setRegion(verifiedProvider.region);
              setMode('live');
              setProjects([]);
              setProjectsLoading(true);
              setSelectedFlagKey(null);
              setActiveProjectKeyState('');
              setActiveEnvKeyState('');
              setSessionExpiresAt(info.expiresAt ?? data.expiresAt ?? null);
              setSessionMaxExpiresAt(info.maxExpiresAt ?? data.maxExpiresAt ?? null);
              setSessionIdleExpiresAt(info.idleExpiresAt ?? data.idleExpiresAt ?? null);
              setSessionRememberDays(
                info.rememberDays ?? (data.rememberDays as SessionDurationDays)
              );
              if (info.callerIdentity || safeIdentity) {
                setCallerIdentity(info.callerIdentity ?? safeIdentity);
              }
              bumpSessionNamespace('live', verifiedProvider);
            })
            .catch(() => {
              // Keep sibling embedded tab safely in its current state if verification fails transiently
            });
          return;
        }

        // Top-level browser tabs share the HttpOnly cookie jar automatically.
        sessionSyncEpochRef.current += 1;
        modeRef.current = 'live';
        sessionExpiredNotifiedRef.current = false;
        sealedSessionRef.current = undefined;
        clientRef.current.updateConfig({
          mode: 'live',
          region: nextProvider.region,
          provider: nextProvider,
          sealedSession: undefined,
          onRateLimit: (rl) => setRateLimit(rl),
          onSessionExpired: handleSessionExpired,
          onSessionRefreshed: handleSessionRefreshed,
          onApiLatency: recordApiLatency,
        });
        setRecentApiLatencies([]);
        setProviderConfig(nextProvider);
        setRegion(nextProvider.region);
        setMode('live');
        setProjects([]);
        setProjectsLoading(true);
        setSelectedFlagKey(null);
        setActiveProjectKeyState('');
        setActiveEnvKeyState('');
        setSessionExpiresAt(data.expiresAt);
        setSessionMaxExpiresAt(data.maxExpiresAt);
        setSessionIdleExpiresAt(data.idleExpiresAt);
        setSessionRememberDays(data.rememberDays as SessionDurationDays);
        if (safeIdentity) {
          setCallerIdentity(safeIdentity);
        }
        bumpSessionNamespace('live', nextProvider);
      }
    };

    return () => {
      sessionSyncEpochRef.current += 1;
      channel.close();
      if (broadcastChannelRef.current === channel) {
        broadcastChannelRef.current = null;
      }
    };
  }, [
    resetToSandboxLocal,
    bumpSessionNamespace,
    handleSessionExpired,
    handleSessionRefreshed,
    recordApiLatency,
    pushToast,
  ]);

  // Restore server-encrypted HttpOnly cookie session automatically on startup
  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      const restoreEpoch = sessionSyncEpochRef.current;
      try {
        const info = await clientRef.current.getSession();
        if (cancelled || sessionSyncEpochRef.current !== restoreEpoch) return;
        setPersistentSecretConfigured(info.persistentSecretConfigured);

        if (info.connected && (info.provider || info.region)) {
          const restoredProvider =
            info.provider || buildDefaultProviderConfig('rest-v2', info.region || 'us');
          sessionExpiredNotifiedRef.current = false;
          sealedSessionRef.current = info.sealedSession;
          modeRef.current = 'live';
          clientRef.current.updateConfig({
            mode: 'live',
            region: restoredProvider.region,
            provider: restoredProvider,
            sealedSession: info.sealedSession,
            onRateLimit: (rl) => setRateLimit(rl),
            onSessionExpired: handleSessionExpired,
            onSessionRefreshed: handleSessionRefreshed,
            onApiLatency: recordApiLatency,
          });
          setRecentApiLatencies([]);
          setProviderConfig(restoredProvider);
          setRegion(restoredProvider.region);
          setMode('live');
          setProjects([]);
          setProjectsLoading(true);
          setSessionExpiresAt(info.expiresAt ?? null);
          setSessionMaxExpiresAt(info.maxExpiresAt ?? null);
          setSessionIdleExpiresAt(info.idleExpiresAt ?? null);
          setSessionRememberDays(info.rememberDays ?? DEFAULT_REMEMBER_DAYS);
          setCallerIdentity(info.callerIdentity ?? { tokenName: 'Connected API Key' });
          bumpSessionNamespace('live', restoredProvider);
        } else if (
          info.reason === 'revoked' ||
          info.reason === 'expired' ||
          info.reason === 'secret_missing'
        ) {
          pushToast({
            type: info.reason === 'secret_missing' ? 'error' : 'info',
            title:
              info.reason === 'secret_missing'
                ? 'SESSION_SECRET not configured on server'
                : info.reason === 'revoked'
                  ? 'Saved API key was revoked'
                  : 'Saved provider session expired',
            description:
              info.reason === 'secret_missing'
                ? 'Temporary encryption key reset after a serverless restart. Add SESSION_SECRET in your server environment variables and redeploy.'
                : 'Switched to Sandbox Mode. Open Connect API to sign in again.',
          });
        }
      } catch {
        // Fallback smoothly to Sandbox Mode if session check cannot be reached
      } finally {
        if (!cancelled) {
          setSessionRestoring(false);
        }
      }
    };
    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, [bumpSessionNamespace, handleSessionExpired, handleSessionRefreshed, recordApiLatency, pushToast]);

  const checkApiHealthNow = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setBrowserOffline(true);
      setApiHealthChecking(false);
      return;
    }

    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;

    setApiHealthChecking(true);
    try {
      const result = await clientRef.current.checkApiHealth(controller.signal);
      if (controller.signal.aborted) return;
      setBrowserOffline(false);
      setApiHealth(result);
      lastHealthCheckedRef.current = result.checkedAt;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
    } finally {
      if (healthAbortRef.current === controller) {
        setApiHealthChecking(false);
      }
    }
  }, []);

  // Periodic provider REST API health polling (single app-wide poller across all tabs)
  useEffect(() => {
    if (sessionRestoring) return undefined;

    void checkApiHealthNow();

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void checkApiHealthNow();
      }
    }, 60_000);

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastHealthCheckedRef.current >= 30_000
      ) {
        void checkApiHealthNow();
      }
    };

    const handleOnline = () => {
      setBrowserOffline(false);
      void checkApiHealthNow();
    };

    const handleOffline = () => {
      healthAbortRef.current?.abort();
      setBrowserOffline(true);
      setApiHealthChecking(false);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      healthAbortRef.current?.abort();
    };
  }, [sessionRestoring, mode, region, sessionVersion, checkApiHealthNow]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (Command Palette), 1-5 & G-chords (Main Nav), / (Focus Search), Esc (Blur Search)
  useEffect(() => {
    let chordPending = false;
    let chordTimer: number | undefined;

    const clearChord = () => {
      chordPending = false;
      if (chordTimer !== undefined) {
        window.clearTimeout(chordTimer);
        chordTimer = undefined;
      }
    };

    const navigateTo = (nav: NavSection) => {
      setActiveNavState(nav);
      setSelectedFlagKey(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Cmd+K / Ctrl+K always toggles the Command Palette
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        clearChord();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      // Cmd+/ or Ctrl+/ focuses active view's search input when no modal is open
      if ((e.metaKey || e.ctrlKey) && e.key === '/' && !hasOpenModalDialog()) {
        if (focusPrimarySearchInput()) {
          e.preventDefault();
        }
        return;
      }

      // Esc inside a search input blurs it cleanly when no modal dialog is open
      if (
        e.key === 'Escape' &&
        !hasOpenModalDialog() &&
        e.target instanceof HTMLInputElement &&
        e.target.dataset.shortcutSearch
      ) {
        e.target.blur();
        return;
      }

      // Ignore single-key shortcuts when modifiers are held, typing in inputs, or inside a modal/drawer
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target) || hasOpenModalDialog()) {
        clearChord();
        return;
      }

      const lower = e.key.toLowerCase();

      // '/' focuses the primary search input on the active view
      if (e.key === '/' && !e.shiftKey) {
        clearChord();
        if (focusPrimarySearchInput()) {
          e.preventDefault();
        }
        return;
      }

      // Handle second key of G-chord navigation (G then F/S/C/H/P)
      if (chordPending) {
        clearChord();
        if (lower === 'f') {
          e.preventDefault();
          navigateTo('flags');
          return;
        }
        if (lower === 's') {
          e.preventDefault();
          navigateTo('segments');
          return;
        }
        if (lower === 'c') {
          e.preventDefault();
          navigateTo('contexts');
          return;
        }
        if (lower === 'h' || lower === 'a') {
          e.preventDefault();
          navigateTo('audit');
          return;
        }
        if (lower === 'p') {
          e.preventDefault();
          navigateTo('projects');
          return;
        }
      }

      // Start G-chord
      if (lower === 'g' && !e.shiftKey) {
        chordPending = true;
        chordTimer = window.setTimeout(clearChord, 900);
        return;
      }

      // Direct numeric tab switching (1-5) for main navigation tabs
      if (!e.shiftKey) {
        if (e.key === '1') {
          e.preventDefault();
          navigateTo('flags');
        } else if (e.key === '2') {
          e.preventDefault();
          navigateTo('segments');
        } else if (e.key === '3') {
          e.preventDefault();
          navigateTo('contexts');
        } else if (e.key === '4') {
          e.preventDefault();
          navigateTo('audit');
        } else if (e.key === '5') {
          e.preventDefault();
          navigateTo('projects');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearChord();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Sync theme to documentElement
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const bumpDataVersion = useCallback(() => {
    queryCache.invalidatePrefix('flags:');
    queryCache.invalidatePrefix('flagDetail:');
    setDataVersion((v) => v + 1);
  }, []);

  const refreshProjects = useCallback(async () => {
    const reqSeq = ++projectsReqSeqRef.current;
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const list = await clientRef.current.listProjects();
      if (reqSeq !== projectsReqSeqRef.current) return;
      setProjects(list);
      setActiveProjectKeyState((prevProjKey) => {
        const existingProj = list.find((p) => p.key === prevProjKey);
        const chosenProj = existingProj || list[0];
        if (!chosenProj) return '';

        setActiveEnvKeyState((prevEnvKey) => {
          const existingEnv = chosenProj.environments.find((e) => e.key === prevEnvKey);
          return existingEnv ? existingEnv.key : chosenProj.environments[0]?.key || '';
        });

        return chosenProj.key;
      });
    } catch (err) {
      if (reqSeq !== projectsReqSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load projects.';
      setProjectsError(msg);
      pushToast({ type: 'error', title: 'Failed to load projects', description: msg });
    } finally {
      if (reqSeq === projectsReqSeqRef.current) {
        setProjectsLoading(false);
      }
    }
  }, [pushToast]);

  useEffect(() => {
    if (sessionRestoring) return;
    void refreshProjects();
  }, [sessionRestoring, mode, region, sessionVersion, refreshProjects]);

  const setActiveProjectKey = useCallback(
    (key: string) => {
      setActiveProjectKeyState(key);
      setSelectedFlagKey(null);
      const proj = projects.find((p) => p.key === key);
      if (proj && proj.environments.length > 0) {
        setActiveEnvKeyState((prev) =>
          proj.environments.some((e) => e.key === prev) ? prev : proj.environments[0].key
        );
      }
    },
    [projects]
  );

  const setActiveEnvKey = useCallback((key: string) => {
    setActiveEnvKeyState(key);
  }, []);

  const setActiveNav = useCallback((nav: NavSection) => {
    setActiveNavState(nav);
    if (nav !== 'flags') {
      setSelectedFlagKey(null);
    }
  }, []);

  const openFlag = useCallback((flagKey: string, envKey?: string) => {
    setActiveNavState('flags');
    if (envKey) {
      setActiveEnvKeyState(envKey);
    }
    setSelectedFlagKey(flagKey);
  }, []);

  const openConnectionModal = useCallback((tab: 'api' | 'sdk' = 'api') => {
    setConnectionModalTab(tab);
    setConnectionModalOpen(true);
  }, []);

  const connectLiveApi = useCallback(
    async (
      newApiKey: string,
      newProvider: ProviderConnectionConfig,
      rememberDays: SessionDurationDays = DEFAULT_REMEMBER_DAYS
    ) => {
      const trimmed = newApiKey.trim();
      if (!trimmed) {
        throw new Error('Please enter a valid provider API key or access token.');
      }
      const sessionInfo = await clientRef.current.createSession(trimmed, newProvider, rememberDays);
      const resolvedProvider = sessionInfo.provider || newProvider;
      sessionSyncEpochRef.current += 1;
      modeRef.current = 'live';
      sessionExpiredNotifiedRef.current = false;
      sealedSessionRef.current = sessionInfo.sealedSession;
      clientRef.current.updateConfig({
        mode: 'live',
        region: resolvedProvider.region,
        provider: resolvedProvider,
        sealedSession: sessionInfo.sealedSession,
        onRateLimit: (info) => setRateLimit(info),
        onSessionExpired: handleSessionExpired,
        onSessionRefreshed: handleSessionRefreshed,
        onApiLatency: recordApiLatency,
      });
      const resolvedIdentity = sessionInfo.callerIdentity ?? { tokenName: 'Connected API Key' };
      const resolvedRememberDays = sessionInfo.rememberDays ?? rememberDays;
      setRecentApiLatencies([]);
      setProviderConfig(resolvedProvider);
      setRegion(resolvedProvider.region);
      setMode('live');
      setSessionExpiresAt(sessionInfo.expiresAt ?? null);
      setSessionMaxExpiresAt(sessionInfo.maxExpiresAt ?? null);
      setSessionIdleExpiresAt(sessionInfo.idleExpiresAt ?? null);
      setSessionRememberDays(resolvedRememberDays);
      setPersistentSecretConfigured(sessionInfo.persistentSecretConfigured);
      setCallerIdentity(resolvedIdentity);
      setProjects([]);
      setProjectsLoading(true);
      setSelectedFlagKey(null);
      setActiveProjectKeyState('');
      setActiveEnvKeyState('');
      bumpSessionNamespace('live', resolvedProvider);

      postSessionSync({
        type: 'SESSION_UPDATED',
        senderId: tabIdRef.current,
        region: resolvedProvider.region,
        provider: resolvedProvider,
        rememberDays: resolvedRememberDays,
        expiresAt: sessionInfo.expiresAt ?? null,
        maxExpiresAt: sessionInfo.maxExpiresAt ?? null,
        idleExpiresAt: sessionInfo.idleExpiresAt ?? null,
        callerIdentity: resolvedIdentity,
      });

      const durationSummary =
        rememberDays > 0
          ? `Encrypted HttpOnly cookie saved for ${rememberDays} day${rememberDays === 1 ? '' : 's'}.`
          : 'Active for this browser session (12h server cap).';

      pushToast({
        type: 'success',
        title: `Connected to ${resolvedProvider.providerName || 'Provider API'}`,
        description: sessionInfo.callerIdentity?.email
          ? `${sessionInfo.callerIdentity.email} · ${durationSummary}`
          : durationSummary,
      });
    },
    [
      bumpSessionNamespace,
      handleSessionExpired,
      handleSessionRefreshed,
      recordApiLatency,
      postSessionSync,
      pushToast,
    ]
  );

  const extendLiveSession = useCallback(
    async (extendDays: ExtendDurationDays) => {
      const sessionInfo = await clientRef.current.extendSession(extendDays);
      sessionSyncEpochRef.current += 1;
      modeRef.current = 'live';
      sessionExpiredNotifiedRef.current = false;
      sealedSessionRef.current = sessionInfo.sealedSession;
      const nextProvider = sessionInfo.provider || providerConfig;
      clientRef.current.updateConfig({
        mode: 'live',
        region: nextProvider.region,
        provider: nextProvider,
        sealedSession: sessionInfo.sealedSession,
        onRateLimit: (info) => setRateLimit(info),
        onSessionExpired: handleSessionExpired,
        onSessionRefreshed: handleSessionRefreshed,
        onApiLatency: recordApiLatency,
      });
      const resolvedRememberDays = sessionInfo.rememberDays ?? extendDays;
      setProviderConfig(nextProvider);
      setRegion(nextProvider.region);
      setSessionExpiresAt(sessionInfo.expiresAt ?? null);
      setSessionMaxExpiresAt(sessionInfo.maxExpiresAt ?? null);
      setSessionIdleExpiresAt(sessionInfo.idleExpiresAt ?? null);
      setSessionRememberDays(resolvedRememberDays);
      setPersistentSecretConfigured(sessionInfo.persistentSecretConfigured);
      if (sessionInfo.callerIdentity) {
        setCallerIdentity(sessionInfo.callerIdentity);
      }

      postSessionSync({
        type: 'SESSION_UPDATED',
        senderId: tabIdRef.current,
        region: nextProvider.region,
        provider: nextProvider,
        rememberDays: resolvedRememberDays,
        expiresAt: sessionInfo.expiresAt ?? null,
        maxExpiresAt: sessionInfo.maxExpiresAt ?? null,
        idleExpiresAt: sessionInfo.idleExpiresAt ?? null,
        callerIdentity: sessionInfo.callerIdentity ?? callerIdentity,
      });

      pushToast({
        type: 'success',
        title: `Session extended by ${extendDays} day${extendDays === 1 ? '' : 's'}`,
        description: 'Encrypted HttpOnly session cookie refreshed without re-entering your API key.',
      });
    },
    [
      providerConfig,
      callerIdentity,
      handleSessionExpired,
      handleSessionRefreshed,
      recordApiLatency,
      postSessionSync,
      pushToast,
    ]
  );

  const disconnectToSandbox = useCallback(async () => {
    try {
      await clientRef.current.clearSession();
    } catch {
      // Proceed with local reset even if network fails
    }
    resetToSandboxLocal();
    postSessionSync({
      type: 'DISCONNECTED',
      senderId: tabIdRef.current,
      reason: 'logout',
    });
    pushToast({
      type: 'info',
      title: 'Disconnected & forgotten',
      description: 'Encrypted session cookie cleared. Switched to Sandbox Mode.',
    });
  }, [resetToSandboxLocal, postSessionSync, pushToast]);

  const resetSandbox = useCallback(async () => {
    queryCache.clear();
    sandboxEngine.reset();
    setSelectedFlagKey(null);
    await refreshProjects();
    bumpDataVersion();
    pushToast({
      type: 'success',
      title: 'Sandbox Reset',
      description: 'Restored default projects, flags, segments, contexts, and audit logs.',
    });
  }, [refreshProjects, bumpDataVersion, pushToast]);

  const requestReviewAndSave = useCallback((review: PendingChangeReview) => {
    setPendingReview(review);
  }, []);

  const closeReviewModal = useCallback(() => {
    setPendingReview(null);
  }, []);

  const activeProject = useMemo(
    () => projects.find((p) => p.key === activeProjectKey) || projects[0] || null,
    [projects, activeProjectKey]
  );

  const activeProjectStorageId = useMemo(
    () => (activeProject ? activeProject._id || activeProject.key : ''),
    [activeProject]
  );

  // Resolve pinned environments for active project (keyed by project ID in localStorage),
  // defaulting strictly to the first 1 environment when no preference is stored.
  const pinnedEnvironments = useMemo<Environment[]>(() => {
    if (!activeProject || activeProject.environments.length === 0) return [];
    const savedKeys =
      pinnedEnvsMap[activeProjectStorageId] ||
      pinnedEnvsMap[activeProject.key] ||
      loadProjectPinnedEnvs(activeProjectStorageId, activeProject.key);
    if (savedKeys && savedKeys.length > 0) {
      const envByKey = new Map(activeProject.environments.map((e) => [e.key, e]));
      const valid = savedKeys
        .map((k) => envByKey.get(k))
        .filter((e): e is Environment => Boolean(e));
      if (valid.length > 0) return valid;
    }
    return [activeProject.environments[0]];
  }, [activeProject, activeProjectStorageId, pinnedEnvsMap]);

  const pinnedEnvKeys = useMemo(
    () => pinnedEnvironments.map((e) => e.key),
    [pinnedEnvironments]
  );

  const updateProjectPinned = useCallback(
    (projectId: string, projectKey: string, nextKeys: string[]) => {
      const storageId = projectId || projectKey;
      if (!storageId || nextKeys.length === 0) return;
      const deduped = Array.from(new Set(nextKeys));
      saveProjectPinnedEnvs(storageId, deduped, projectKey);
      setPinnedEnvsMap((prev) => ({
        ...prev,
        [storageId]: deduped,
      }));
    },
    []
  );

  const pinEnvironment = useCallback(
    (envKey: string, force = false) => {
      if (!activeProject || !envKey.trim()) return;
      if (!force && !activeProject.environments.some((e) => e.key === envKey)) return;
      if (pinnedEnvKeys.includes(envKey)) return;
      updateProjectPinned(activeProjectStorageId, activeProject.key, [...pinnedEnvKeys, envKey]);
    },
    [activeProject, activeProjectStorageId, pinnedEnvKeys, updateProjectPinned]
  );

  const unpinEnvironment = useCallback(
    (envKey: string) => {
      if (!activeProject) return;
      if (pinnedEnvKeys.length <= 1) return;
      const next = pinnedEnvKeys.filter((k) => k !== envKey);
      if (next.length === 0) return;
      updateProjectPinned(activeProjectStorageId, activeProject.key, next);
      if (activeEnvKey === envKey) {
        setActiveEnvKeyState(next[0]);
      }
    },
    [activeProject, activeProjectStorageId, pinnedEnvKeys, activeEnvKey, updateProjectPinned]
  );

  const togglePinnedEnvironment = useCallback(
    (envKey: string) => {
      if (pinnedEnvKeys.includes(envKey)) {
        unpinEnvironment(envKey);
      } else {
        pinEnvironment(envKey);
      }
    },
    [pinnedEnvKeys, pinEnvironment, unpinEnvironment]
  );

  const pinAllEnvironments = useCallback(() => {
    if (!activeProject || activeProject.environments.length === 0) return;
    const allKeys = activeProject.environments.map((e) => e.key);
    updateProjectPinned(activeProjectStorageId, activeProject.key, allKeys);
  }, [activeProject, activeProjectStorageId, updateProjectPinned]);

  const resetPinnedEnvironments = useCallback(() => {
    if (!activeProject || activeProject.environments.length === 0) return;
    const firstKey = activeProject.environments[0].key;
    updateProjectPinned(activeProjectStorageId, activeProject.key, [firstKey]);
    setActiveEnvKeyState(firstKey);
  }, [activeProject, activeProjectStorageId, updateProjectPinned]);

  const activeEnvironment = useMemo(
    () =>
      activeProject?.environments.find((e) => e.key === activeEnvKey) ||
      pinnedEnvironments[0] ||
      activeProject?.environments[0] ||
      null,
    [activeProject, activeEnvKey, pinnedEnvironments]
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      mode,
      region,
      providerConfig,
      sessionRestoring,
      sessionVersion,
      sessionExpiresAt,
      sessionMaxExpiresAt,
      sessionIdleExpiresAt,
      sessionRememberDays,
      persistentSecretConfigured,
      callerIdentity,
      rateLimit,
      recentApiLatencies,
      apiHealth,
      apiHealthChecking,
      browserOffline,
      checkApiHealthNow,
      client: clientRef.current,
      theme,
      toggleTheme,
      projects,
      projectsLoading,
      projectsError,
      activeProject,
      activeEnvironment,
      activeProjectKey: activeProject?.key || '',
      activeEnvKey: activeEnvironment?.key || '',
      setActiveProjectKey,
      setActiveEnvKey,
      pinnedEnvKeys,
      pinnedEnvironments,
      pinEnvironment,
      unpinEnvironment,
      togglePinnedEnvironment,
      pinAllEnvironments,
      resetPinnedEnvironments,
      refreshProjects,
      activeNav,
      setActiveNav,
      selectedFlagKey,
      setSelectedFlagKey,
      openFlag,
      sidebarCollapsed,
      setSidebarCollapsed,
      commandPaletteOpen,
      setCommandPaletteOpen,
      connectionModalOpen,
      connectionModalTab,
      setConnectionModalOpen,
      openConnectionModal,
      connectLiveApi,
      extendLiveSession,
      notifySessionExpired: handleSessionExpired,
      disconnectToSandbox,
      resetSandbox,
      pendingReview,
      requestReviewAndSave,
      closeReviewModal,
      pushToast,
      dismissToast,
      dataVersion,
      bumpDataVersion,
    }),
    [
      mode,
      region,
      providerConfig,
      sessionRestoring,
      sessionVersion,
      sessionExpiresAt,
      sessionMaxExpiresAt,
      sessionIdleExpiresAt,
      sessionRememberDays,
      persistentSecretConfigured,
      callerIdentity,
      rateLimit,
      recentApiLatencies,
      apiHealth,
      apiHealthChecking,
      browserOffline,
      checkApiHealthNow,
      theme,
      toggleTheme,
      projects,
      projectsLoading,
      projectsError,
      activeProject,
      activeEnvironment,
      setActiveProjectKey,
      setActiveEnvKey,
      pinnedEnvKeys,
      pinnedEnvironments,
      pinEnvironment,
      unpinEnvironment,
      togglePinnedEnvironment,
      pinAllEnvironments,
      resetPinnedEnvironments,
      refreshProjects,
      activeNav,
      setActiveNav,
      selectedFlagKey,
      openFlag,
      sidebarCollapsed,
      commandPaletteOpen,
      connectionModalOpen,
      connectionModalTab,
      openConnectionModal,
      connectLiveApi,
      extendLiveSession,
      handleSessionExpired,
      disconnectToSandbox,
      resetSandbox,
      pendingReview,
      requestReviewAndSave,
      closeReviewModal,
      pushToast,
      dismissToast,
      dataVersion,
      bumpDataVersion,
    ]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <WorkspaceProviderInner>{children}</WorkspaceProviderInner>
    </ToastProvider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used within WorkspaceProvider');
  return ctx;
}
