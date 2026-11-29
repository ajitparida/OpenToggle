import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  CircleDashed,
  Flag,
  Loader2,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import React, {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { Environment, FeatureFlag } from '../types/launchdarkly';
import { normalizeHexColor, slugifyKey } from '../utils/formatters';
import { buildFlagsCacheKey, queryCache } from '../utils/queryCache';
import {
  type FlagRowHandlers,
  MemoizedDesktopFlagRow,
  MemoizedMobileFlagCard,
} from './FlagListItem';

const ChangeHistoryDrawer = lazy(() =>
  import('./AuditLogView').then((m) => ({ default: m.ChangeHistoryDrawer }))
);

interface FlagsListViewProps {
  onOpenCreateFlag: () => void;
}

type StatusFilter = 'active' | 'archived' | 'temporary';

const WINDOW_BATCH_SIZE = 35;
const FLAGS_CACHE_TTL_MS = 25_000;

export function FlagsListView({ onOpenCreateFlag }: FlagsListViewProps) {
  const {
    mode,
    region,
    client,
    activeProject,
    activeProjectKey,
    pinnedEnvKeys,
    pinnedEnvironments,
    pinEnvironment,
    unpinEnvironment,
    togglePinnedEnvironment,
    pinAllEnvironments,
    resetPinnedEnvironments,
    openFlag,
    openConnectionModal,
    requestReviewAndSave,
    refreshProjects,
    pushToast,
    dataVersion,
    bumpDataVersion,
  } = useWorkspace();

  const [activeFlags, setActiveFlags] = useState<FeatureFlag[]>([]);
  const [archivedFlags, setArchivedFlags] = useState<FeatureFlag[]>([]);
  const [archivedLoadedFor, setArchivedLoadedFor] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [revalidating, setRevalidating] = useState(false);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [loadingEnvKeys, setLoadingEnvKeys] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState<number>(WINDOW_BATCH_SIZE);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [togglingCell, setTogglingCell] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [openMenuFlagKey, setOpenMenuFlagKey] = useState<string | null>(null);
  const [historyFlagKey, setHistoryFlagKey] = useState<string | null>(null);

  // "Pin Environment" dropdown / mobile bottom-sheet anchor
  const [envPickerAnchor, setEnvPickerAnchor] = useState<'header' | 'table' | null>(null);
  const [envPickerSearch, setEnvPickerSearch] = useState('');

  // Quick Create Environment modal
  const [createEnvOpen, setCreateEnvOpen] = useState(false);
  const [envName, setEnvName] = useState('');
  const [envKey, setEnvKey] = useState('');
  const [envKeyManual, setEnvKeyManual] = useState(false);
  const [envColor, setEnvColor] = useState('#38BDF8');
  const [envCritical, setEnvCritical] = useState(false);
  const [creatingEnv, setCreatingEnv] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement>(null);
  const mobileCardsRef = useRef<HTMLDivElement>(null);
  const headerPinMenuRef = useRef<HTMLDivElement>(null);
  const tablePinMenuRef = useRef<HTMLDivElement>(null);
  const tablePinTriggerRef = useRef<HTMLButtonElement>(null);
  const mobilePinSheetRef = useRef<HTMLDivElement>(null);
  const envSearchInputRef = useRef<HTMLInputElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  // Stale async request guards
  const activeReqSeqRef = useRef(0);
  const archivedReqSeqRef = useRef(0);
  const activeProjectKeyRef = useRef(activeProjectKey);
  activeProjectKeyRef.current = activeProjectKey;

  // Tracks which project + dataVersion + environment keys have been fetched into activeFlags
  const loadedContextRef = useRef<{
    projectKey: string;
    dataVersion: number;
    envKeys: Set<string>;
  }>({
    projectKey: '',
    dataVersion: -1,
    envKeys: new Set(),
  });

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inDesktopTable = menuContainerRef.current?.contains(target) ?? false;
      const inMobileCards = mobileCardsRef.current?.contains(target) ?? false;
      if (!inDesktopTable && !inMobileCards) {
        setOpenMenuFlagKey(null);
      }
      const insideHeaderPin = headerPinMenuRef.current?.contains(target) ?? false;
      const insideTablePin = tablePinMenuRef.current?.contains(target) ?? false;
      const insideTableTrigger = tablePinTriggerRef.current?.contains(target) ?? false;
      const insideMobileSheet = mobilePinSheetRef.current?.contains(target) ?? false;
      if (!insideHeaderPin && !insideTablePin && !insideTableTrigger && !insideMobileSheet) {
        setEnvPickerAnchor(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEnvPickerAnchor(null);
        setOpenMenuFlagKey(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (envPickerAnchor) {
      const timer = window.setTimeout(() => envSearchInputRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    }
    setEnvPickerSearch('');
    return undefined;
  }, [envPickerAnchor]);

  const pinnedSignature = useMemo(() => pinnedEnvKeys.join(','), [pinnedEnvKeys]);

  // Reset progressive list window when search/filters/project change
  useEffect(() => {
    setVisibleLimit(WINDOW_BATCH_SIZE);
  }, [deferredSearch, statusFilter, tagFilter, activeProjectKey]);

  // Full refresh of active flags scoped ONLY to currently pinned environments with SWR in-memory cache
  const loadActiveFlagsFull = useCallback(
    async (envKeysToFetch: string[], forceNetwork = false) => {
      if (!activeProjectKey || envKeysToFetch.length === 0) return;
      const reqSeq = ++activeReqSeqRef.current;
      const targetProjectKey = activeProjectKey;
      const cacheKey = buildFlagsCacheKey(mode, region, targetProjectKey, envKeysToFetch, false);

      const cached = !forceNetwork
        ? queryCache.get<FeatureFlag[]>(cacheKey, FLAGS_CACHE_TTL_MS)
        : null;

      if (cached) {
        // Instant 0ms paint from in-memory SWR cache
        setActiveFlags(cached.data);
        setLoading(false);
        setError(null);
        loadedContextRef.current = {
          projectKey: targetProjectKey,
          dataVersion,
          envKeys: new Set(envKeysToFetch),
        };
        if (cached.isFresh) {
          return;
        }
        setRevalidating(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const list = await queryCache.fetchDeduped(cacheKey, () =>
          client.listFlags(targetProjectKey, envKeysToFetch, {
            archived: false,
            summary: true,
          })
        );
        if (reqSeq !== activeReqSeqRef.current || activeProjectKeyRef.current !== targetProjectKey) {
          return;
        }
        setActiveFlags(list);
        loadedContextRef.current = {
          projectKey: targetProjectKey,
          dataVersion,
          envKeys: new Set(envKeysToFetch),
        };
      } catch (err) {
        if (reqSeq !== activeReqSeqRef.current) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : 'Unable to fetch feature flags.');
        }
      } finally {
        if (reqSeq === activeReqSeqRef.current) {
          setLoading(false);
          setRevalidating(false);
        }
      }
    },
    [client, mode, region, activeProjectKey, dataVersion]
  );

  // Incremental load: fetch ONLY newly pinned environment(s) and merge into existing rows without full reload
  const loadMissingEnvsIncremental = useCallback(
    async (missingEnvs: string[], allTargetEnvs: string[]) => {
      if (!activeProjectKey || missingEnvs.length === 0) return;
      const targetProjectKey = activeProjectKey;
      setLoadingEnvKeys((prev) => {
        const next = { ...prev };
        for (const k of missingEnvs) next[k] = true;
        return next;
      });
      try {
        const missingCacheKey = buildFlagsCacheKey(mode, region, targetProjectKey, missingEnvs, false);
        const fetched = await queryCache.fetchDeduped(missingCacheKey, () =>
          client.listFlags(targetProjectKey, missingEnvs, {
            archived: false,
            summary: true,
          })
        );
        if (activeProjectKeyRef.current !== targetProjectKey) return;
        const byKey = new Map(fetched.map((f) => [f.key, f]));
        setActiveFlags((prev) => {
          const nextFlags =
            prev.length === 0
              ? fetched
              : (() => {
                  const merged = prev.map((existing) => {
                    const incoming = byKey.get(existing.key);
                    if (!incoming) return existing;
                    return {
                      ...existing,
                      environments: {
                        ...existing.environments,
                        ...incoming.environments,
                      },
                    };
                  });
                  const seen = new Set(merged.map((f) => f.key));
                  for (const f of fetched) {
                    if (!seen.has(f.key)) merged.push(f);
                  }
                  return merged;
                })();
          // Persist merged snapshot in SWR cache under the combined pinned env key
          const combinedKey = buildFlagsCacheKey(mode, region, targetProjectKey, allTargetEnvs, false);
          queryCache.set(combinedKey, nextFlags);
          return nextFlags;
        });
        for (const k of missingEnvs) {
          loadedContextRef.current.envKeys.add(k);
        }
      } catch (err) {
        if (activeProjectKeyRef.current !== targetProjectKey) return;
        pushToast({
          type: 'error',
          title: 'Failed to load environment column',
          description: err instanceof Error ? err.message : 'Unable to fetch environment data.',
        });
      } finally {
        setLoadingEnvKeys((prev) => {
          const next = { ...prev };
          for (const k of missingEnvs) delete next[k];
          return next;
        });
      }
    },
    [client, mode, region, activeProjectKey, pushToast]
  );

  // Orchestrate initial load (instant SWR hit) vs. incremental column addition
  useEffect(() => {
    if (!activeProjectKey || pinnedEnvKeys.length === 0) return;
    const ctx = loadedContextRef.current;
    const needsFullReload =
      ctx.projectKey !== activeProjectKey || ctx.dataVersion !== dataVersion;

    if (needsFullReload) {
      setArchivedFlags([]);
      setArchivedLoadedFor('');
      void loadActiveFlagsFull(pinnedEnvKeys);
      return;
    }

    const missing = pinnedEnvKeys.filter((k) => !ctx.envKeys.has(k));
    if (missing.length > 0) {
      void loadMissingEnvsIncremental(missing, pinnedEnvKeys);
    }
  }, [
    activeProjectKey,
    dataVersion,
    pinnedEnvKeys,
    loadActiveFlagsFull,
    loadMissingEnvsIncremental,
  ]);

  // Lazy-load archived flags ONLY when the user clicks the "Archived" filter tab
  const loadArchivedFlags = useCallback(
    async (forceNetwork = false) => {
      if (!activeProjectKey || pinnedEnvKeys.length === 0) return;
      const reqSeq = ++archivedReqSeqRef.current;
      const targetProjectKey = activeProjectKey;
      const stateKey = `${targetProjectKey}|${dataVersion}|${pinnedSignature}`;
      const cacheKey = buildFlagsCacheKey(mode, region, targetProjectKey, pinnedEnvKeys, true);

      const cached = !forceNetwork
        ? queryCache.get<FeatureFlag[]>(cacheKey, FLAGS_CACHE_TTL_MS)
        : null;
      if (cached) {
        setArchivedFlags(cached.data);
        setArchivedLoadedFor(stateKey);
        setLoadingArchived(false);
        if (cached.isFresh) return;
      } else {
        setLoadingArchived(true);
        setError(null);
      }

      try {
        const list = await queryCache.fetchDeduped(cacheKey, () =>
          client.listFlags(targetProjectKey, pinnedEnvKeys, {
            archived: true,
            summary: true,
          })
        );
        if (reqSeq !== archivedReqSeqRef.current || activeProjectKeyRef.current !== targetProjectKey) {
          return;
        }
        setArchivedFlags(list);
        setArchivedLoadedFor(stateKey);
      } catch (err) {
        if (reqSeq !== archivedReqSeqRef.current) return;
        if (!cached) {
          setError(err instanceof Error ? err.message : 'Unable to fetch archived feature flags.');
        }
      } finally {
        if (reqSeq === archivedReqSeqRef.current) {
          setLoadingArchived(false);
        }
      }
    },
    [client, mode, region, activeProjectKey, dataVersion, pinnedEnvKeys, pinnedSignature]
  );

  useEffect(() => {
    if (statusFilter !== 'archived' || !activeProjectKey || pinnedEnvKeys.length === 0) return;
    const stateKey = `${activeProjectKey}|${dataVersion}|${pinnedSignature}`;
    if (archivedLoadedFor !== stateKey) {
      void loadArchivedFlags();
    }
  }, [
    statusFilter,
    activeProjectKey,
    dataVersion,
    pinnedEnvKeys.length,
    pinnedSignature,
    archivedLoadedFor,
    loadArchivedFlags,
  ]);

  const handleManualRefresh = () => {
    if (statusFilter === 'archived') {
      void loadArchivedFlags(true);
    } else {
      void loadActiveFlagsFull(pinnedEnvKeys, true);
    }
  };

  const allEnvironments = useMemo(
    () => activeProject?.environments || [],
    [activeProject]
  );

  const filteredPickerEnvs = useMemo(() => {
    const q = envPickerSearch.trim().toLowerCase();
    if (!q) return allEnvironments;
    return allEnvironments.filter(
      (e) => e.name.toLowerCase().includes(q) || e.key.toLowerCase().includes(q)
    );
  }, [allEnvironments, envPickerSearch]);

  const sourceFlags = statusFilter === 'archived' ? archivedFlags : activeFlags;
  const isTableLoading = statusFilter === 'archived' ? loadingArchived : loading;

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const f of sourceFlags) {
      for (const t of f.tags || []) set.add(t);
    }
    return Array.from(set).sort();
  }, [sourceFlags]);

  const filteredFlags = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return sourceFlags.filter((f) => {
      if (statusFilter === 'temporary' && !f.temporary) return false;
      if (tagFilter !== 'all' && !(f.tags || []).includes(tagFilter)) return false;
      if (q) {
        const match =
          f.name.toLowerCase().includes(q) ||
          f.key.toLowerCase().includes(q) ||
          (f.description || '').toLowerCase().includes(q) ||
          (f.tags || []).some((t) => t.toLowerCase().includes(q));
        if (!match) return false;
      }
      return true;
    });
  }, [sourceFlags, statusFilter, tagFilter, deferredSearch]);

  const visibleFlags = useMemo(
    () => filteredFlags.slice(0, visibleLimit),
    [filteredFlags, visibleLimit]
  );
  const remainingCount = Math.max(0, filteredFlags.length - visibleFlags.length);

  // Progressive scroll-window expansion via IntersectionObserver
  useEffect(() => {
    if (remainingCount <= 0) return;
    const node = loadMoreSentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleLimit((prev) => prev + WINDOW_BATCH_SIZE);
        }
      },
      { rootMargin: '320px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [remainingCount]);

  const selectedCount = useMemo(
    () => filteredFlags.filter((f) => selectedKeys[f.key]).length,
    [filteredFlags, selectedKeys]
  );

  const allChecked =
    filteredFlags.length > 0 && filteredFlags.every((f) => Boolean(selectedKeys[f.key]));

  const toggleAllRows = () => {
    if (allChecked) {
      setSelectedKeys({});
    } else {
      const next: Record<string, boolean> = {};
      for (const f of filteredFlags) next[f.key] = true;
      setSelectedKeys(next);
    }
  };

  const handleCopyKey = useCallback(
    (key: string, withToast = false) => {
      void navigator.clipboard.writeText(key);
      setCopiedKey(key);
      setOpenMenuFlagKey(null);
      if (withToast) {
        pushToast({ type: 'info', title: 'Flag key copied', description: key });
      }
      window.setTimeout(() => setCopiedKey(null), 1500);
    },
    [pushToast]
  );

  const handleToggleFlagInEnv = useCallback(
    (flag: FeatureFlag, env: Environment) => {
      if (!activeProject || flag.archived) return;
      const cfg = flag.environments[env.key];
      const nextOn = !(cfg?.on ?? false);
      const instruction = { kind: nextOn ? 'turnFlagOn' : 'turnFlagOff' };
      const cellId = `${flag.key}:${env.key}`;

      const executeToggle = async (comment: string) => {
        setTogglingCell(cellId);
        try {
          await client.semanticPatchFlag(
            activeProject.key,
            flag.key,
            env.key,
            [instruction],
            comment
          );
          pushToast({
            type: 'success',
            title: `${flag.name} turned ${nextOn ? 'On' : 'Off'}`,
            description: `Updated in ${env.name}`,
          });
          bumpDataVersion();
        } finally {
          setTogglingCell(null);
        }
      };

      requestReviewAndSave({
        title: `Turn targeting ${nextOn ? 'On' : 'Off'}`,
        subtitle: `Flag: ${flag.name} (${flag.key})`,
        projectName: activeProject.name,
        environment: env,
        changesSummary: [
          `Set targeting to ${nextOn ? 'ON' : 'OFF'} for "${flag.key}" in ${env.name}`,
        ],
        patchPreview: {
          environmentKey: env.key,
          instructions: [instruction],
        },
        requireComment: env.requireComments,
        confirmLabel: `Turn ${nextOn ? 'On' : 'Off'}`,
        onConfirm: executeToggle,
      });
    },
    [activeProject, client, pushToast, bumpDataVersion, requestReviewAndSave]
  );

  const handleArchiveToggle = useCallback(
    (flag: FeatureFlag) => {
      if (!activeProject) return;
      setOpenMenuFlagKey(null);
      const nextArchived = !flag.archived;
      requestReviewAndSave({
        title: nextArchived ? 'Archive feature flag' : 'Restore feature flag',
        subtitle: `${flag.name} (${flag.key})`,
        projectName: activeProject.name,
        changesSummary: [
          nextArchived
            ? `Archive "${flag.key}" across all environments`
            : `Restore "${flag.key}" from archive`,
        ],
        patchPreview: [{ op: 'replace', path: '/archived', value: nextArchived }],
        confirmLabel: nextArchived ? 'Archive flag' : 'Restore flag',
        onConfirm: async (comment) => {
          await client.jsonPatchFlag(
            activeProject.key,
            flag.key,
            [{ op: 'replace', path: '/archived', value: nextArchived }],
            comment
          );
          pushToast({
            type: 'success',
            title: nextArchived ? 'Flag archived' : 'Flag restored',
            description: flag.name,
          });
          bumpDataVersion();
        },
      });
    },
    [activeProject, client, pushToast, bumpDataVersion, requestReviewAndSave]
  );

  const handleDeleteFlag = useCallback(
    (flag: FeatureFlag) => {
      if (!activeProject) return;
      setOpenMenuFlagKey(null);
      requestReviewAndSave({
        title: 'Permanently delete feature flag',
        subtitle: `${flag.name} (${flag.key})`,
        projectName: activeProject.name,
        changesSummary: [`Permanently delete "${flag.key}" from ${activeProject.name}`],
        confirmLabel: 'Delete flag',
        onConfirm: async () => {
          await client.deleteFlag(activeProject.key, flag.key);
          pushToast({ type: 'success', title: 'Flag deleted', description: flag.name });
          bumpDataVersion();
        },
      });
    },
    [activeProject, client, pushToast, bumpDataVersion, requestReviewAndSave]
  );

  const rowHandlers = useMemo<FlagRowHandlers>(
    () => ({
      onOpenFlag: (flagKey, envKey) => {
        setOpenMenuFlagKey(null);
        openFlag(flagKey, envKey);
      },
      onToggleEnv: handleToggleFlagInEnv,
      onCopyKey: handleCopyKey,
      onToggleSelect: (flagKey, checked) =>
        setSelectedKeys((prev) => ({ ...prev, [flagKey]: checked })),
      onToggleMenu: (flagKey) =>
        setOpenMenuFlagKey((prev) => (prev === flagKey ? null : flagKey)),
      onOpenHistory: (flagKey) => {
        setOpenMenuFlagKey(null);
        setHistoryFlagKey(flagKey);
      },
      onArchiveToggle: handleArchiveToggle,
      onDeleteFlag: handleDeleteFlag,
    }),
    [openFlag, handleToggleFlagInEnv, handleCopyKey, handleArchiveToggle, handleDeleteFlag]
  );

  const handleBulkArchive = () => {
    if (!activeProject) return;
    const targets = filteredFlags.filter((f) => selectedKeys[f.key]);
    if (targets.length === 0) return;
    const archiving = statusFilter !== 'archived';
    requestReviewAndSave({
      title: archiving
        ? `Archive ${targets.length} flag${targets.length === 1 ? '' : 's'}`
        : `Restore ${targets.length} flag${targets.length === 1 ? '' : 's'}`,
      projectName: activeProject.name,
      changesSummary: targets.map((f) => `${archiving ? 'Archive' : 'Restore'} "${f.key}"`),
      confirmLabel: archiving ? 'Archive selected' : 'Restore selected',
      onConfirm: async (comment) => {
        for (const f of targets) {
          await client.jsonPatchFlag(
            activeProject.key,
            f.key,
            [{ op: 'replace', path: '/archived', value: archiving }],
            comment
          );
        }
        setSelectedKeys({});
        pushToast({
          type: 'success',
          title: archiving ? 'Flags archived' : 'Flags restored',
          description: `Updated ${targets.length} flag${targets.length === 1 ? '' : 's'}.`,
        });
        bumpDataVersion();
      },
    });
  };

  const handleCreateEnvironment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !envName.trim() || !envKey.trim()) return;
    setCreatingEnv(true);
    try {
      const created = await client.createEnvironment(activeProject.key, {
        name: envName.trim(),
        key: envKey.trim(),
        color: envColor.replace(/^#/, ''),
        defaultTtl: 0,
        critical: envCritical,
        requireComments: envCritical,
        confirmChanges: envCritical,
      });
      await refreshProjects();
      pinEnvironment(created.key, true);
      bumpDataVersion();
      pushToast({
        type: 'success',
        title: 'Environment created',
        description: `Added and pinned ${envName.trim()} in ${activeProject.name}`,
      });
      setEnvName('');
      setEnvKey('');
      setEnvKeyManual(false);
      setEnvCritical(false);
      setCreateEnvOpen(false);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to create environment',
        description: err instanceof Error ? err.message : 'Unable to create environment.',
      });
    } finally {
      setCreatingEnv(false);
    }
  };

  // Shared Pin Environment menu body used in desktop popover & mobile slide-up bottom sheet
  const renderPinEnvironmentMenuContent = (mobileSheet = false) => (
    <>
      <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-display font-semibold text-sm md:text-xs text-slate-900 dark:text-white flex items-center gap-1.5">
            <Pin className="w-3.5 h-3.5 text-[#405BFF]" />
            Pin Environment
          </span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {pinnedEnvironments.length} of {allEnvironments.length} visible
          </span>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={mobileSheet ? undefined : envSearchInputRef}
            type="text"
            value={envPickerSearch}
            onChange={(e) => setEnvPickerSearch(e.target.value)}
            placeholder="Search environments…"
            className="w-full pl-8 pr-3 py-2 md:py-1.5 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-sm md:text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
          />
        </div>
      </div>

      <div className={mobileSheet ? 'overflow-y-auto py-1.5 flex-1 max-h-[50vh]' : 'max-h-64 overflow-y-auto py-1.5'}>
        {filteredPickerEnvs.length === 0 ? (
          <div className="px-4 py-6 text-center text-slate-500 text-xs">
            No environments match “{envPickerSearch}”
          </div>
        ) : (
          filteredPickerEnvs.map((env) => {
            const isPinned = pinnedEnvKeys.includes(env.key);
            const isOnlyPinned = isPinned && pinnedEnvKeys.length <= 1;
            return (
              <button
                key={env.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isPinned}
                disabled={isOnlyPinned}
                onClick={() => togglePinnedEnvironment(env.key)}
                className={`w-full px-4 md:px-3.5 ${
                  mobileSheet ? 'min-h-[50px] py-2.5' : 'py-2'
                } text-left flex items-center justify-between gap-2.5 transition-colors ${
                  isOnlyPinned
                    ? 'opacity-70 cursor-not-allowed'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/70 active:bg-slate-100 dark:active:bg-slate-800'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-4.5 h-4.5 md:w-4 md:h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                      isPinned
                        ? 'bg-[#405BFF] border-[#405BFF] text-white'
                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                    }`}
                  >
                    {isPinned && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </span>
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                    style={{ backgroundColor: normalizeHexColor(env.color) }}
                  />
                  <div className="min-w-0">
                    <div className="font-medium text-sm md:text-xs text-slate-900 dark:text-white truncate">
                      {env.name}
                    </div>
                    <div className="text-[11px] md:text-[10.5px] font-mono text-slate-400 truncate">
                      {env.key}
                    </div>
                  </div>
                </div>
                {isOnlyPinned ? (
                  <span className="text-[10.5px] text-slate-400 shrink-0">Min 1</span>
                ) : env.critical ? (
                  <span className="text-[10.5px] font-medium text-amber-600 dark:text-amber-400 shrink-0">
                    Critical
                  </span>
                ) : null}
              </button>
            );
          })
        )}
      </div>

      <div className="px-4 md:px-3 py-3 md:py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            setEnvPickerAnchor(null);
            setCreateEnvOpen(true);
          }}
          className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 text-xs font-semibold text-[#405BFF] dark:text-[#8CA0FF] hover:underline"
        >
          <Plus className="w-3.5 h-3.5" />
          Create env
        </button>

        <div className="flex items-center gap-3">
          {pinnedEnvironments.length < allEnvironments.length && (
            <button
              type="button"
              onClick={pinAllEnvironments}
              className="min-h-[36px] md:min-h-0 text-xs md:text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              Show all
            </button>
          )}
          {pinnedEnvironments.length > 1 && (
            <button
              type="button"
              onClick={() => {
                resetPinnedEnvironments();
                setEnvPickerAnchor(null);
              }}
              className="min-h-[36px] md:min-h-0 inline-flex items-center gap-1 text-xs md:text-[11px] font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <RotateCcw className="w-3 h-3" />
              Reset to 1
            </button>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className="px-4 py-4 md:p-6 w-full max-w-[1600px] mx-auto space-y-4 md:space-y-5">
      {/* Top SDK Not Connected Banner in Sandbox Mode */}
      {mode === 'sandbox' && (
        <div className="rounded-2xl md:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-4 py-3.5 md:px-5 md:py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <CircleDashed className="w-5 h-5 text-slate-600 dark:text-slate-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">
                SDK not connected
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Connect your LaunchDarkly API token or install your SDK to evaluate live flags.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openConnectionModal('sdk')}
            className="min-h-[40px] md:min-h-0 px-4 py-2 rounded-xl md:rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            Set up SDK
          </button>
        </div>
      )}

      {/* Flags Header: Search, Status Filters, Pin Environment Menu & Create CTA */}
      <div className="flex flex-col md:flex-row md:flex-wrap md:items-center md:justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 flex-1 min-w-0">
          <div className="relative flex-1 min-w-0 sm:min-w-[220px] md:max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search flags by name, description or key"
              className="w-full min-h-[42px] md:min-h-0 pl-9 pr-8 py-2 md:py-1.5 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <div
              className="inline-flex items-center p-0.5 rounded-xl md:rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 shrink-0"
              role="group"
              aria-label="Filter flags"
            >
              {(
                [
                  ['active', 'Active'],
                  ['temporary', 'Temporary'],
                  ['archived', 'Archived'],
                ] as [StatusFilter, string][]
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => {
                    setStatusFilter(val);
                    setSelectedKeys({});
                  }}
                  className={`min-h-[34px] md:min-h-0 px-3 md:px-2.5 py-1 text-xs font-medium rounded-lg md:rounded-md transition-colors whitespace-nowrap ${
                    statusFilter === val
                      ? 'bg-white dark:bg-[#0D1117] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {allTags.length > 0 && (
              <select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                aria-label="Filter by tag"
                className="min-h-[38px] md:min-h-0 px-2.5 py-1.5 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#405BFF] shrink-0"
              >
                <option value="all">All tags</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    Tag: {t}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between md:justify-end gap-2 shrink-0">
          {/* Dedicated "Pin Environment" Menu Trigger in Flags List View Header */}
          {allEnvironments.length > 0 && (
            <div className="relative" ref={headerPinMenuRef}>
              <button
                type="button"
                onClick={() =>
                  setEnvPickerAnchor((prev) => (prev === 'header' ? null : 'header'))
                }
                aria-haspopup="menu"
                aria-expanded={envPickerAnchor === 'header'}
                className={`min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-xl md:rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  envPickerAnchor === 'header'
                    ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:bg-[#405BFF]/20 dark:text-[#8CA0FF]'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
                title="Pin or hide environment columns for this project"
              >
                <Pin className="w-3.5 h-3.5 shrink-0" />
                <span>Pin Environment</span>
                <span className="ml-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {pinnedEnvironments.length}/{allEnvironments.length}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    envPickerAnchor === 'header' ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {/* Desktop Dropdown Popover (md+) */}
              {envPickerAnchor === 'header' && (
                <div
                  role="menu"
                  aria-label="Pin Environment"
                  className="hidden md:block absolute right-0 top-full mt-1.5 z-40 w-80 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs"
                >
                  {renderPinEnvironmentMenuContent(false)}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2">
            {selectedCount > 0 && (
              <button
                type="button"
                onClick={handleBulkArchive}
                className="min-h-[40px] md:min-h-0 px-3 py-1.5 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {statusFilter === 'archived' ? (
                  <ArchiveRestore className="w-3.5 h-3.5" />
                ) : (
                  <Archive className="w-3.5 h-3.5" />
                )}
                <span>
                  {statusFilter === 'archived' ? 'Restore' : 'Archive'} ({selectedCount})
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleManualRefresh}
              title="Refresh flags"
              aria-label="Refresh flags"
              className="min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 p-2 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition-colors"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isTableLoading || revalidating ? 'animate-spin' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={onOpenCreateFlag}
              className="hidden lg:inline-flex px-3.5 py-1.5 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create flag</span>
            </button>
          </div>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="p-4 rounded-2xl md:rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-sm text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={handleManualRefresh}
            className="min-h-[38px] md:min-h-0 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* Loading / Empty / Responsive Matrix + Mobile Stacked Cards */}
      {isTableLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl md:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-4 py-4 md:px-5 md:py-5 flex flex-col md:flex-row md:items-center gap-4 animate-pulse"
            >
              <div className="space-y-2 md:w-64">
                <div className="h-4 w-44 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-3 w-32 bg-slate-100 dark:bg-slate-800/60 rounded" />
              </div>
              <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-6">
                <div className="h-9 bg-slate-100 dark:bg-slate-800/60 rounded-lg" />
                <div className="hidden sm:block h-9 bg-slate-100 dark:bg-slate-800/60 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredFlags.length === 0 ? (
        <div className="rounded-2xl md:rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] py-14 px-6 text-center">
          <Flag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
          <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
            {sourceFlags.length === 0
              ? statusFilter === 'archived'
                ? 'No archived feature flags'
                : 'No feature flags yet'
              : 'No matching feature flags'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
            {sourceFlags.length === 0
              ? statusFilter === 'archived'
                ? 'Archived flags in this project will appear here.'
                : 'Create your first feature flag to manage rollouts, targeting rules, and variations across environments.'
              : 'Try adjusting your search query or filter settings.'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5 flex-wrap">
            {(sourceFlags.length > 0 || statusFilter !== 'active') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('active');
                  setTagFilter('all');
                }}
                className="min-h-[42px] md:min-h-0 px-4 py-2 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {statusFilter === 'archived' ? 'Back to active flags' : 'Clear filters'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenCreateFlag}
              className="min-h-[42px] md:min-h-0 px-4 py-2 rounded-xl md:rounded-lg bg-[#18181B] dark:bg-white text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Create flag
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* MOBILE VIEW (< md): Native Stacked Flag Cards with Direct Switches */}
          <div ref={mobileCardsRef} className="md:hidden space-y-3">
            <div className="flex items-center justify-between px-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono tabular-nums">
                {filteredFlags.length} flag{filteredFlags.length === 1 ? '' : 's'}
              </span>
              <span className="truncate max-w-[65%]">
                Showing {pinnedEnvironments.map((e) => e.name).join(', ')}
              </span>
            </div>

            {visibleFlags.map((flag) => (
              <MemoizedMobileFlagCard
                key={flag.key}
                flag={flag}
                pinnedEnvironments={pinnedEnvironments}
                loadingEnvKeys={loadingEnvKeys}
                togglingCell={togglingCell}
                copiedKey={copiedKey}
                selected={Boolean(selectedKeys[flag.key])}
                isMenuOpen={openMenuFlagKey === flag.key}
                handlers={rowHandlers}
              />
            ))}
          </div>

          {/* DESKTOP VIEW (md+): Multi-Environment Matrix Table with Pinned Columns */}
          <div className="hidden md:block relative rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
            {/* Table-Header "+" Pin Environment Popover */}
            {envPickerAnchor === 'table' && (
              <div
                ref={tablePinMenuRef}
                role="menu"
                aria-label="Pin Environment"
                className="absolute right-2 top-11 z-40 w-80 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs"
              >
                {renderPinEnvironmentMenuContent(false)}
              </div>
            )}

            <div className="overflow-x-auto rounded-xl" ref={menuContainerRef}>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-[#F9FAFB] dark:bg-[#0D1117]/70 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 pl-4 pr-4 min-w-[280px]">
                      <div className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          checked={allChecked}
                          onChange={toggleAllRows}
                          aria-label="Select all flags"
                          className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 accent-[#405BFF]"
                        />
                        <span>Name</span>
                        <span className="font-mono font-normal text-[11px] text-slate-400 tabular-nums">
                          ({filteredFlags.length})
                        </span>
                      </div>
                    </th>

                    {pinnedEnvironments.map((env) => {
                      const isColumnLoading = Boolean(loadingEnvKeys[env.key]);
                      return (
                        <th key={env.key} className="py-3 px-4 min-w-[185px] group/col">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                                style={{ backgroundColor: normalizeHexColor(env.color) }}
                                aria-hidden="true"
                              />
                              <span className="truncate">{env.name}</span>
                              {isColumnLoading && (
                                <Loader2 className="w-3.5 h-3.5 text-[#405BFF] animate-spin shrink-0" />
                              )}
                            </div>

                            {pinnedEnvironments.length > 1 && (
                              <button
                                type="button"
                                onClick={() => unpinEnvironment(env.key)}
                                title={`Remove ${env.name} column`}
                                aria-label={`Remove ${env.name} column`}
                                className="p-0.5 rounded text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 opacity-60 group-hover/col:opacity-100 transition-all shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </th>
                      );
                    })}

                    <th className="py-2.5 px-3 w-12 text-center border-l border-slate-200/80 dark:border-slate-800">
                      <button
                        ref={tablePinTriggerRef}
                        type="button"
                        onClick={() =>
                          setEnvPickerAnchor((prev) => (prev === 'table' ? null : 'table'))
                        }
                        title="Pin or hide environment columns"
                        aria-label="Pin Environment"
                        aria-haspopup="menu"
                        aria-expanded={envPickerAnchor === 'table'}
                        className={`p-1.5 rounded-md transition-colors ${
                          envPickerAnchor === 'table'
                            ? 'bg-[#405BFF] text-white'
                            : 'text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-200/90 dark:divide-slate-800 text-sm">
                  {visibleFlags.map((flag) => (
                    <MemoizedDesktopFlagRow
                      key={flag.key}
                      flag={flag}
                      pinnedEnvironments={pinnedEnvironments}
                      loadingEnvKeys={loadingEnvKeys}
                      togglingCell={togglingCell}
                      copiedKey={copiedKey}
                      selected={Boolean(selectedKeys[flag.key])}
                      isMenuOpen={openMenuFlagKey === flag.key}
                      handlers={rowHandlers}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Progressive Windowing Sentinel & Explicit Fallback */}
          {remainingCount > 0 && (
            <div ref={loadMoreSentinelRef} className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + WINDOW_BATCH_SIZE)}
                className="min-h-[42px] md:min-h-0 px-4 py-2 rounded-xl md:rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums transition-colors"
              >
                Show more flags ({remainingCount} remaining)
              </button>
            </div>
          )}
        </>
      )}

      {/* Mobile Slide-Up Bottom Sheet for "Pin Environment" (< md) */}
      {envPickerAnchor && (
        <div
          className="md:hidden fixed inset-0 z-50 flex items-end bg-slate-950/50 backdrop-blur-[2px] animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="Pin Environment"
          onClick={() => setEnvPickerAnchor(null)}
        >
          <div
            ref={mobilePinSheetRef}
            className="w-full bg-white dark:bg-[#161B22] rounded-t-3xl border-t border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[82vh] animate-sheet-up pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-3 pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>
            {renderPinEnvironmentMenuContent(true)}
          </div>
        </div>
      )}

      {/* Inline Add Environment Modal (Bottom Sheet on mobile, Centered Modal on desktop) */}
      {createEnvOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[1px] sm:p-4 animate-fade-in"
          role="dialog"
          aria-modal="true"
          onClick={() => setCreateEnvOpen(false)}
        >
          <div
            className="w-full sm:max-w-md bg-white dark:bg-[#111827] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-3xl sm:rounded-xl shadow-2xl overflow-hidden animate-sheet-up pb-safe sm:pb-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden pt-3 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                Add environment to {activeProject?.name}
              </h2>
              <button
                type="button"
                onClick={() => setCreateEnvOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateEnvironment} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Environment name
                </label>
                <input
                  type="text"
                  required
                  value={envName}
                  onChange={(e) => {
                    setEnvName(e.target.value);
                    if (!envKeyManual) setEnvKey(slugifyKey(e.target.value));
                  }}
                  placeholder="e.g. Integration"
                  className="w-full min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Key
                </label>
                <input
                  type="text"
                  required
                  value={envKey}
                  onChange={(e) => {
                    setEnvKeyManual(true);
                    setEnvKey(slugifyKey(e.target.value));
                  }}
                  placeholder="integration"
                  className="w-full min-h-[42px] sm:min-h-0 px-3 py-2 rounded-xl sm:rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Color swatch
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={envColor}
                      onChange={(e) => setEnvColor(e.target.value)}
                      className="w-9 h-9 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                    />
                    <span className="font-mono text-slate-500">{envColor}</span>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 pt-4 cursor-pointer min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={envCritical}
                    onChange={(e) => setEnvCritical(e.target.checked)}
                    className="w-4 h-4 rounded accent-[#405BFF]"
                  />
                  <span>Mark as critical</span>
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCreateEnvOpen(false)}
                  className="min-h-[42px] sm:min-h-0 px-4 py-2 rounded-xl sm:rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingEnv}
                  className="min-h-[42px] sm:min-h-0 px-4 py-2 rounded-xl sm:rounded-lg bg-[#18181B] dark:bg-white text-white dark:text-slate-900 font-semibold disabled:opacity-50"
                >
                  {creatingEnv ? 'Creating…' : 'Create environment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Flag-Scoped Change History Slide-Over Drawer */}
      {historyFlagKey && (
        <Suspense fallback={null}>
          <ChangeHistoryDrawer
            open={Boolean(historyFlagKey)}
            onClose={() => setHistoryFlagKey(null)}
            projectKey={activeProjectKey}
            envKey="all"
            flagKey={historyFlagKey}
          />
        </Suspense>
      )}
    </div>
  );
}
