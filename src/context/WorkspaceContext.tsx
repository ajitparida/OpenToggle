import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LaunchDarklyClient } from '../services/ldApiClient';
import { sandboxEngine } from '../services/sandboxEngine';
import type {
  CallerIdentity,
  Environment,
  ExtendDurationDays,
  LDRegion,
  NavSection,
  PendingChangeReview,
  Project,
  RateLimitInfo,
  SessionDurationDays,
  ToastItem,
  WorkspaceMode,
} from '../types/launchdarkly';
import {
  loadPinnedEnvsMap,
  loadProjectPinnedEnvs,
  saveProjectPinnedEnvs,
  type PinnedEnvsMap,
} from '../utils/pinnedEnvsStorage';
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
  region: LDRegion;
  sessionRestoring: boolean;
  sessionExpiresAt: number | null;
  sessionRememberDays: SessionDurationDays;
  persistentSecretConfigured: boolean;
  callerIdentity: CallerIdentity | null;
  rateLimit: RateLimitInfo | null;
  client: LaunchDarklyClient;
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
    region: LDRegion,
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

function WorkspaceProviderInner({ children }: { children: React.ReactNode }) {
  const { pushToast, dismissToast } = useToastActions();

  const [mode, setMode] = useState<WorkspaceMode>('sandbox');
  const [region, setRegion] = useState<LDRegion>('us');
  const [sessionRestoring, setSessionRestoring] = useState<boolean>(true);
  const [sessionVersion, setSessionVersion] = useState<number>(0);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const [sessionRememberDays, setSessionRememberDays] = useState<SessionDurationDays>(30);
  const [persistentSecretConfigured, setPersistentSecretConfigured] = useState<boolean>(true);
  const [callerIdentity, setCallerIdentity] = useState<CallerIdentity | null>(SANDBOX_IDENTITY);
  const [rateLimit, setRateLimit] = useState<RateLimitInfo | null>(null);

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
  // Holds only the opaque server-encrypted AES-256-GCM blob in memory as iframe fallback (never raw API key, never persisted in storage)
  const sealedSessionRef = useRef<string | undefined>(undefined);

  const handleSessionExpired = useCallback(() => {
    if (sessionExpiredNotifiedRef.current) return;
    sessionExpiredNotifiedRef.current = true;
    sealedSessionRef.current = undefined;
    queryCache.clear();
    clientRef.current.updateConfig({
      mode: 'sandbox',
      region: 'us',
      sealedSession: undefined,
      onRateLimit: (info) => setRateLimit(info),
    });
    setMode('sandbox');
    setSessionExpiresAt(null);
    setRateLimit(null);
    setCallerIdentity(SANDBOX_IDENTITY);
    setSelectedFlagKey(null);
    setActiveProjectKeyState('');
    setActiveEnvKeyState('');
    setConnectionModalTab('api');
    setConnectionModalOpen(true);
    pushToast({
      type: 'error',
      title: 'LaunchDarkly session expired',
      description: 'Please reconnect your LaunchDarkly Access Token to continue in live mode.',
    });
  }, [pushToast]);

  const clientRef = useRef<LaunchDarklyClient>(
    new LaunchDarklyClient({
      mode: 'sandbox',
      region: 'us',
      onRateLimit: (info) => setRateLimit(info),
      onSessionExpired: handleSessionExpired,
    })
  );

  clientRef.current.updateConfig({
    mode,
    region,
    sealedSession: sealedSessionRef.current,
    onRateLimit: (info) => setRateLimit(info),
    onSessionExpired: mode === 'live' ? handleSessionExpired : undefined,
  });

  // Restore server-encrypted HttpOnly cookie session automatically on startup
  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      try {
        const info = await clientRef.current.getSession();
        if (cancelled) return;
        setPersistentSecretConfigured(info.persistentSecretConfigured);

        if (info.connected && info.region) {
          sessionExpiredNotifiedRef.current = false;
          sealedSessionRef.current = info.sealedSession;
          clientRef.current.updateConfig({
            mode: 'live',
            region: info.region,
            sealedSession: info.sealedSession,
            onRateLimit: (rl) => setRateLimit(rl),
            onSessionExpired: handleSessionExpired,
          });
          setRegion(info.region);
          setMode('live');
          setSessionExpiresAt(info.expiresAt ?? null);
          setSessionRememberDays(info.rememberDays ?? 30);
          setCallerIdentity(info.callerIdentity ?? { tokenName: 'Connected Access Token' });
        } else if (info.reason === 'revoked' || info.reason === 'expired') {
          pushToast({
            type: 'info',
            title:
              info.reason === 'revoked'
                ? 'Saved token was revoked'
                : 'Saved LaunchDarkly session expired',
            description: 'Switched to Sandbox Mode. Open Connect API to sign in again.',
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
  }, [handleSessionExpired, pushToast]);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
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
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const list = await clientRef.current.listProjects();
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
      const msg = err instanceof Error ? err.message : 'Failed to load projects.';
      setProjectsError(msg);
      pushToast({ type: 'error', title: 'Failed to load projects', description: msg });
    } finally {
      setProjectsLoading(false);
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
    async (newApiKey: string, newRegion: LDRegion, rememberDays: SessionDurationDays = 30) => {
      const trimmed = newApiKey.trim();
      if (!trimmed) {
        throw new Error('Please enter a LaunchDarkly Personal or Service Access Token.');
      }
      const sessionInfo = await clientRef.current.createSession(trimmed, newRegion, rememberDays);
      sessionExpiredNotifiedRef.current = false;
      sealedSessionRef.current = sessionInfo.sealedSession;
      queryCache.clear();
      clientRef.current.updateConfig({
        mode: 'live',
        region: newRegion,
        sealedSession: sessionInfo.sealedSession,
        onRateLimit: (info) => setRateLimit(info),
        onSessionExpired: handleSessionExpired,
      });
      setRegion(newRegion);
      setMode('live');
      setSessionExpiresAt(sessionInfo.expiresAt ?? null);
      setSessionRememberDays(sessionInfo.rememberDays ?? rememberDays);
      setPersistentSecretConfigured(sessionInfo.persistentSecretConfigured);
      setCallerIdentity(sessionInfo.callerIdentity ?? { tokenName: 'Connected Access Token' });
      setSelectedFlagKey(null);
      setActiveProjectKeyState('');
      setActiveEnvKeyState('');
      setSessionVersion((v) => v + 1);

      const durationSummary =
        rememberDays > 0
          ? `Encrypted HttpOnly cookie saved for ${rememberDays} day${rememberDays === 1 ? '' : 's'}.`
          : 'Active for this browser session only.';

      pushToast({
        type: 'success',
        title: 'Connected to LaunchDarkly API',
        description: sessionInfo.callerIdentity?.email
          ? `${sessionInfo.callerIdentity.email} · ${durationSummary}`
          : durationSummary,
      });
    },
    [handleSessionExpired, pushToast]
  );

  const extendLiveSession = useCallback(
    async (extendDays: ExtendDurationDays) => {
      const sessionInfo = await clientRef.current.extendSession(extendDays);
      sessionExpiredNotifiedRef.current = false;
      sealedSessionRef.current = sessionInfo.sealedSession;
      clientRef.current.updateConfig({
        mode: 'live',
        region: sessionInfo.region || region,
        sealedSession: sessionInfo.sealedSession,
        onRateLimit: (info) => setRateLimit(info),
        onSessionExpired: handleSessionExpired,
      });
      setSessionExpiresAt(sessionInfo.expiresAt ?? null);
      setSessionRememberDays(sessionInfo.rememberDays ?? extendDays);
      setPersistentSecretConfigured(sessionInfo.persistentSecretConfigured);
      if (sessionInfo.callerIdentity) {
        setCallerIdentity(sessionInfo.callerIdentity);
      }
      pushToast({
        type: 'success',
        title: `Session extended by ${extendDays} day${extendDays === 1 ? '' : 's'}`,
        description: 'Encrypted HttpOnly session cookie refreshed without re-entering your token.',
      });
    },
    [region, handleSessionExpired, pushToast]
  );

  const disconnectToSandbox = useCallback(async () => {
    try {
      await clientRef.current.clearSession();
    } catch {
      // Proceed with local reset even if network fails
    }
    sealedSessionRef.current = undefined;
    queryCache.clear();
    clientRef.current.updateConfig({
      mode: 'sandbox',
      region: 'us',
      sealedSession: undefined,
      onRateLimit: (info) => setRateLimit(info),
    });
    setMode('sandbox');
    setSessionExpiresAt(null);
    setRateLimit(null);
    setCallerIdentity(SANDBOX_IDENTITY);
    setSelectedFlagKey(null);
    setActiveProjectKeyState('');
    setActiveEnvKeyState('');
    setSessionVersion((v) => v + 1);
    pushToast({
      type: 'info',
      title: 'Disconnected & forgotten',
      description: 'Encrypted session cookie cleared. Switched to Sandbox Mode.',
    });
  }, [pushToast]);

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
      sessionRestoring,
      sessionExpiresAt,
      sessionRememberDays,
      persistentSecretConfigured,
      callerIdentity,
      rateLimit,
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
      sessionRestoring,
      sessionExpiresAt,
      sessionRememberDays,
      persistentSecretConfigured,
      callerIdentity,
      rateLimit,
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
