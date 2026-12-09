import {
  AlertCircle,
  Calendar,
  Check,
  ChevronDown,
  ClipboardCopy,
  Flag,
  History,
  Link2,
  Mail,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { AuditLogEntry, FeatureFlag } from '../types/featureFlags';
import {
  formatDateGroupHeading,
  formatExactTimestamp,
  formatTimeOfDay,
  getInitials,
  normalizeHexColor,
} from '../utils/formatters';
import { extractEntrySnapshots } from '../utils/auditDiff';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import { AuditDiffPanel } from './AuditDiffPanel';

export type AuditKindFilter = 'all' | 'flag' | 'segment' | 'project' | 'environment';
type ActionFilter = 'all' | 'toggled' | 'targeting' | 'created' | 'deleted';

const MIN_AUDIT_LIMIT = 0;
const MAX_AUDIT_LIMIT = 20;

function clampAuditLimit(value: number): number {
  if (!Number.isFinite(value)) return MAX_AUDIT_LIMIT;
  return Math.min(MAX_AUDIT_LIMIT, Math.max(MIN_AUDIT_LIMIT, Math.trunc(value)));
}

interface ParsedResourceRef {
  projectKey?: string;
  envKey?: string;
  flagKey?: string;
  segmentKey?: string;
}

function parseResourceSpecifier(resources?: string[]): ParsedResourceRef {
  if (!resources || resources.length === 0) return {};
  const first = resources[0];
  const projMatch = first.match(/proj\/([^:;]+)/);
  const envMatch = first.match(/env\/([^:;]+)/);
  const flagMatch = first.match(/flag\/([^:;]+)/);
  const segMatch = first.match(/segment\/([^:;]+)/);
  return {
    projectKey: projMatch?.[1],
    envKey: envMatch?.[1],
    flagKey: flagMatch?.[1],
    segmentKey: segMatch?.[1],
  };
}

function matchesSameAuditResource(target: AuditLogEntry, candidate: AuditLogEntry): boolean {
  if (!candidate || candidate._id === target._id) return false;
  if (candidate.date > target.date) return false;
  if (target.kind && candidate.kind && candidate.kind !== target.kind) return false;

  const tRef = parseResourceSpecifier(target.target?.resources);
  const cRef = parseResourceSpecifier(candidate.target?.resources);

  if (tRef.flagKey) {
    if (cRef.flagKey !== tRef.flagKey) return false;
    if (tRef.projectKey && cRef.projectKey && cRef.projectKey !== tRef.projectKey) return false;
    return true;
  }
  if (tRef.segmentKey) {
    if (cRef.segmentKey !== tRef.segmentKey) return false;
    if (tRef.projectKey && cRef.projectKey && cRef.projectKey !== tRef.projectKey) return false;
    if (tRef.envKey && cRef.envKey && cRef.envKey !== tRef.envKey) return false;
    return true;
  }
  if (tRef.envKey) {
    if (cRef.envKey !== tRef.envKey) return false;
    if (tRef.projectKey && cRef.projectKey && cRef.projectKey !== tRef.projectKey) return false;
    return true;
  }
  if (tRef.projectKey) {
    return cRef.projectKey === tRef.projectKey;
  }
  return Boolean(target.name && candidate.name === target.name);
}

export interface AuditLogViewProps {
  drawerMode?: boolean;
  onClose?: () => void;
  initialResource?: AuditKindFilter;
  initialProjectKey?: string;
  initialEnvKey?: string;
  initialFlagKey?: string;
}

export function AuditLogView({
  drawerMode = false,
  onClose,
  initialResource,
  initialProjectKey,
  initialEnvKey,
  initialFlagKey,
}: AuditLogViewProps) {
  const {
    client,
    projects,
    activeProjectKey,
    activeEnvKey,
    openFlag,
    pushToast,
    dataVersion,
  } = useWorkspace();

  const [resourceFilter, setResourceFilter] = useState<AuditKindFilter>(
    initialResource ?? (initialFlagKey ? 'flag' : 'all')
  );
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>(
    initialProjectKey ?? activeProjectKey ?? 'all'
  );
  const [selectedEnvKey, setSelectedEnvKey] = useState<string>(
    initialEnvKey ?? activeEnvKey ?? 'all'
  );
  const [selectedFlagKey, setSelectedFlagKey] = useState<string>(initialFlagKey ?? 'all');
  const [actionFilter, setActionFilter] = useState<ActionFilter>('all');
  const [memberFilter, setMemberFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [flagKeyQuery, setFlagKeyQuery] = useState(initialFlagKey ?? '');
  const [emailQuery, setEmailQuery] = useState('');
  const [pageSize, setPageSize] = useState<number>(MAX_AUDIT_LIMIT);

  const flagDatalistId = useId();
  const emailDatalistId = useId();

  const [projectFlags, setProjectFlags] = useState<FeatureFlag[]>([]);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [fullEntries, setFullEntries] = useState<Record<string, AuditLogEntry>>({});
  const [loadingDetailIds, setLoadingDetailIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { schedule: scheduleCopyReset } = useSafeTimeout();
  const loadSeqRef = useRef(0);
  const entriesRef = useRef<AuditLogEntry[]>([]);
  const fullEntriesRef = useRef<Record<string, AuditLogEntry>>({});
  const rawEntryCacheRef = useRef<Record<string, AuditLogEntry>>({});
  const inFlightDetailIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    fullEntriesRef.current = fullEntries;
  }, [fullEntries]);

  // Debounce server-side query text so typing doesn't trigger an API call per keystroke
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 350);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Sync defaults when switching active project/env in full-page mode (unless locked to initialFlagKey)
  useEffect(() => {
    if (!drawerMode && !initialFlagKey) {
      if (activeProjectKey) setSelectedProjectKey(activeProjectKey);
      if (activeEnvKey) setSelectedEnvKey(activeEnvKey);
      setSelectedFlagKey('all');
    }
  }, [drawerMode, initialFlagKey, activeProjectKey, activeEnvKey]);

  const currentProjectObj = useMemo(
    () => projects.find((p) => p.key === selectedProjectKey) || null,
    [projects, selectedProjectKey]
  );

  // Load flags for the selected project so Flag dropdown is populated with real flags (lightweight summary)
  useEffect(() => {
    if (!selectedProjectKey || selectedProjectKey === 'all') {
      setProjectFlags([]);
      return;
    }
    let cancelled = false;
    const envForList =
      selectedEnvKey && selectedEnvKey !== 'all'
        ? selectedEnvKey
        : currentProjectObj?.environments[0]?.key;
    void client
      .listFlags(selectedProjectKey, envForList, { archived: false, summary: true })
      .then((list) => {
        if (!cancelled) setProjectFlags(list);
      })
      .catch(() => {
        if (!cancelled) setProjectFlags([]);
      });
    return () => {
      cancelled = true;
    };
  }, [client, selectedProjectKey, selectedEnvKey, currentProjectObj, dataVersion]);

  const effectiveScope: 'environment' | 'project' | 'all' = useMemo(() => {
    if (!selectedProjectKey || selectedProjectKey === 'all') return 'all';
    if (selectedEnvKey && selectedEnvKey !== 'all') return 'environment';
    return 'project';
  }, [selectedProjectKey, selectedEnvKey]);

  // Only forward plain-text search (not structured prefixes) to the server API
  const serverQueryParam = useMemo(() => {
    const cleaned = debouncedSearch
      .split(/\s+/)
      .filter((t) => t && !/^(flag|email|user):/i.test(t))
      .join(' ')
      .trim();
    return cleaned || undefined;
  }, [debouncedSearch]);

  const loadLogs = useCallback(async () => {
    if (effectiveScope !== 'all' && (!selectedProjectKey || selectedProjectKey === 'all')) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    const limit = clampAuditLimit(pageSize);
    try {
      const list = await client.listAuditLogs({
        q: serverQueryParam,
        kind: resourceFilter,
        projectKey: selectedProjectKey !== 'all' ? selectedProjectKey : undefined,
        environmentKey: selectedEnvKey !== 'all' ? selectedEnvKey : undefined,
        flagKey: selectedFlagKey !== 'all' ? selectedFlagKey : undefined,
        scope: effectiveScope,
        limit,
      });
      if (seq !== loadSeqRef.current) return;
      setEntries(list);
      setHasMore(limit > 0 && list.length === limit);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to load change history.');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    client,
    serverQueryParam,
    resourceFilter,
    selectedProjectKey,
    selectedEnvKey,
    selectedFlagKey,
    effectiveScope,
    pageSize,
  ]);

  const loadOlderLogs = async () => {
    if (entries.length === 0 || loadingMore) return;
    const seq = loadSeqRef.current;
    const oldestDate = entries[entries.length - 1].date;
    const limit = clampAuditLimit(pageSize);
    setLoadingMore(true);
    try {
      const older = await client.listAuditLogs({
        q: serverQueryParam,
        kind: resourceFilter,
        projectKey: selectedProjectKey !== 'all' ? selectedProjectKey : undefined,
        environmentKey: selectedEnvKey !== 'all' ? selectedEnvKey : undefined,
        flagKey: selectedFlagKey !== 'all' ? selectedFlagKey : undefined,
        scope: effectiveScope,
        limit,
        before: oldestDate - 1,
      });
      if (seq !== loadSeqRef.current) return;
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => e._id));
        return [...prev, ...older.filter((e) => !seen.has(e._id))];
      });
      setHasMore(limit > 0 && older.length === limit);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Unable to load older entries.');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    void loadLogs();
  }, [loadLogs, dataVersion]);

  const members = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of entries) {
      if (e.member?.email) {
        const name = `${e.member.firstName || ''} ${e.member.lastName || ''}`.trim() || e.member.email;
        map.set(e.member.email, name);
      }
    }
    return Array.from(map.entries());
  }, [entries]);

  const suggestedFlagKeys = useMemo(() => {
    const set = new Set<string>();
    for (const f of projectFlags) {
      if (f.key) set.add(f.key);
    }
    for (const e of entries) {
      const parsed = parseResourceSpecifier(e.target?.resources);
      if (parsed.flagKey) set.add(parsed.flagKey);
    }
    return Array.from(set).sort();
  }, [projectFlags, entries]);

  const filteredEntries = useMemo(() => {
    const trimmedFlagQuery = flagKeyQuery.trim().toLowerCase();
    const trimmedEmailQuery = emailQuery.trim().toLowerCase();
    const searchTokens = search
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    return entries.filter((entry) => {
      const parsed = parseResourceSpecifier(entry.target?.resources);
      const entryFlagKey = (parsed.flagKey || '').toLowerCase();
      const entryEmail = (entry.member?.email || '').toLowerCase();
      const entryActorName = `${entry.member?.firstName || ''} ${entry.member?.lastName || ''}`
        .trim()
        .toLowerCase();
      const entryResources = (entry.target?.resources || []).join(' ').toLowerCase();
      const entryName = (entry.name || '').toLowerCase();
      const entryTextBlob = `${entry.titleVerb || ''} ${entry.shortDescription || ''} ${entry.description || ''} ${entry.comment || ''}`.toLowerCase();

      if (memberFilter !== 'all' && (entry.member?.email || '') !== memberFilter) {
        return false;
      }

      if (trimmedFlagQuery) {
        const matchesFlag =
          entryFlagKey.includes(trimmedFlagQuery) ||
          entryResources.includes(`flag/${trimmedFlagQuery}`) ||
          (entry.kind === 'flag' && entryName.includes(trimmedFlagQuery));
        if (!matchesFlag) return false;
      }

      if (trimmedEmailQuery) {
        const matchesEmail =
          entryEmail.includes(trimmedEmailQuery) || entryActorName.includes(trimmedEmailQuery);
        if (!matchesEmail) return false;
      }

      if (searchTokens.length > 0) {
        for (const token of searchTokens) {
          if (token.startsWith('flag:')) {
            const val = token.slice(5);
            if (
              val &&
              !entryFlagKey.includes(val) &&
              !entryResources.includes(val) &&
              !(entry.kind === 'flag' && entryName.includes(val))
            ) {
              return false;
            }
          } else if (token.startsWith('email:') || token.startsWith('user:')) {
            const val = token.slice(token.indexOf(':') + 1);
            if (val && !entryEmail.includes(val) && !entryActorName.includes(val)) {
              return false;
            }
          } else {
            const matchesAny =
              entryFlagKey.includes(token) ||
              entryEmail.includes(token) ||
              entryActorName.includes(token) ||
              entryName.includes(token) ||
              entryResources.includes(token) ||
              entryTextBlob.includes(token);
            if (!matchesAny) return false;
          }
        }
      }

      if (actionFilter !== 'all') {
        if (actionFilter === 'toggled' && !/(turned on|turned off|turn flag|toggle)/.test(entryTextBlob)) {
          return false;
        }
        if (actionFilter === 'targeting' && !/(target|rule|fallthrough|rollout|variation|prerequisite|segment)/.test(entryTextBlob)) {
          return false;
        }
        if (actionFilter === 'created' && !/(created|added)/.test(entryTextBlob)) {
          return false;
        }
        if (actionFilter === 'deleted' && !/(deleted|removed|archived)/.test(entryTextBlob)) {
          return false;
        }
      }
      return true;
    });
  }, [entries, memberFilter, actionFilter, flagKeyQuery, emailQuery, search]);

  const hasActiveFilters = Boolean(
    search.trim() ||
      flagKeyQuery.trim() ||
      emailQuery.trim() ||
      memberFilter !== 'all' ||
      actionFilter !== 'all' ||
      (!initialFlagKey && selectedFlagKey !== 'all') ||
      (!initialResource && resourceFilter !== 'all')
  );

  const resetAllFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setFlagKeyQuery(initialFlagKey ?? '');
    setEmailQuery('');
    setMemberFilter('all');
    setActionFilter('all');
    if (!initialFlagKey) setSelectedFlagKey('all');
    if (!initialResource) setResourceFilter('all');
  };

  // Group entries by date heading (e.g. "Nov 28, 2026")
  const groupedByDate = useMemo(() => {
    const groups: { heading: string; items: AuditLogEntry[] }[] = [];
    const map = new Map<string, AuditLogEntry[]>();
    for (const entry of filteredEntries) {
      const heading = formatDateGroupHeading(entry.date);
      const list = map.get(heading) || [];
      list.push(entry);
      if (!map.has(heading)) {
        map.set(heading, list);
        groups.push({ heading, items: list });
      }
    }
    return groups;
  }, [filteredEntries]);

  const allExpanded =
    filteredEntries.length > 0 && filteredEntries.every((e) => Boolean(expandedIds[e._id]));

  const fetchFullEntryIfNeeded = useCallback(
    async (entry: AuditLogEntry) => {
      const existing = fullEntriesRef.current[entry._id];
      if (existing || inFlightDetailIdsRef.current.has(entry._id)) return;
      inFlightDetailIdsRef.current.add(entry._id);
      setLoadingDetailIds((prev) => ({ ...prev, [entry._id]: true }));
      try {
        const fetched =
          rawEntryCacheRef.current[entry._id] || (await client.getAuditLogEntry(entry._id));
        if (fetched) {
          rawEntryCacheRef.current[entry._id] = fetched;
        }
        let resolved: AuditLogEntry = fetched || entry;

        // If the API returns `currentVersion` without `previousVersion`, resolve the immediately
        // preceding snapshot for this resource so the split diff highlights ONLY the lines that changed.
        const { previous, current } = extractEntrySnapshots(resolved);
        const isCreationEvent = /^created\b/i.test((resolved.titleVerb || '').trim());

        if (current !== undefined && previous === undefined && !isCreationEvent) {
          const parsed = parseResourceSpecifier(
            resolved.target?.resources || entry.target?.resources
          );
          const localList = entriesRef.current;
          const targetIdxInLocal = localList.findIndex((e) => e._id === resolved._id);
          const candidateMap = new Map<string, AuditLogEntry>();

          for (let i = 0; i < localList.length; i += 1) {
            const cand = localList[i];
            if (!matchesSameAuditResource(resolved, cand)) continue;
            if (cand.date === resolved.date && targetIdxInLocal !== -1 && i <= targetIdxInLocal) {
              continue;
            }
            candidateMap.set(cand._id, cand);
          }

          const needProjectWideLookup =
            candidateMap.size === 0 ||
            hasActiveFilters ||
            (resolved.kind === 'flag' && selectedEnvKey !== 'all');

          if (needProjectWideLookup && (parsed.projectKey || parsed.flagKey)) {
            try {
              const olderRemote = await client.listAuditLogs({
                kind:
                  resolved.kind === 'flag' ||
                  resolved.kind === 'segment' ||
                  resolved.kind === 'project' ||
                  resolved.kind === 'environment'
                    ? (resolved.kind as AuditKindFilter)
                    : 'all',
                projectKey: parsed.projectKey,
                environmentKey: resolved.kind === 'flag' ? undefined : parsed.envKey,
                flagKey: parsed.flagKey,
                scope:
                  resolved.kind === 'flag'
                    ? parsed.projectKey
                      ? 'project'
                      : 'all'
                    : parsed.envKey && parsed.projectKey
                      ? 'environment'
                      : parsed.projectKey
                        ? 'project'
                        : 'all',
                before: resolved.date + 1,
                limit: 10,
              });
              for (const cand of olderRemote) {
                if (matchesSameAuditResource(resolved, cand)) {
                  if (cand.date === resolved.date && targetIdxInLocal !== -1) {
                    const candIdx = localList.findIndex((e) => e._id === cand._id);
                    if (candIdx !== -1 && candIdx <= targetIdxInLocal) continue;
                  }
                  candidateMap.set(cand._id, cand);
                }
              }
            } catch {
              // Best-effort lookup
            }
          }

          const sortedCandidates = Array.from(candidateMap.values()).sort((a, b) => {
            if (b.date !== a.date) return b.date - a.date;
            const idxA = localList.findIndex((e) => e._id === a._id);
            const idxB = localList.findIndex((e) => e._id === b._id);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
            return 0;
          });

          for (const prevCand of sortedCandidates.slice(0, 3)) {
            try {
              const prevRaw =
                rawEntryCacheRef.current[prevCand._id] ||
                fullEntriesRef.current[prevCand._id] ||
                (await client.getAuditLogEntry(prevCand._id));
              if (prevRaw) {
                rawEntryCacheRef.current[prevCand._id] = prevRaw;
                const { current: prevSnapshot } = extractEntrySnapshots(prevRaw);
                if (prevSnapshot !== undefined) {
                  resolved = {
                    ...resolved,
                    previousVersion: prevSnapshot,
                  };
                  break;
                }
              }
            } catch {
              // Try next older candidate
            }
          }
        }

        fullEntriesRef.current = {
          ...fullEntriesRef.current,
          [entry._id]: resolved,
        };
        setFullEntries((prev) => ({ ...prev, [entry._id]: resolved }));
      } catch {
        // Fallback to summary entry
      } finally {
        inFlightDetailIdsRef.current.delete(entry._id);
        setLoadingDetailIds((prev) => ({ ...prev, [entry._id]: false }));
      }
    },
    [client, hasActiveFilters, selectedEnvKey]
  );

  const toggleEntryExpanded = async (entry: AuditLogEntry) => {
    const nextOpen = !expandedIds[entry._id];
    setExpandedIds((prev) => ({ ...prev, [entry._id]: nextOpen }));
    if (nextOpen) {
      await fetchFullEntryIfNeeded(entry);
    }
  };

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const e of filteredEntries) next[e._id] = true;
      setExpandedIds(next);
      for (const e of filteredEntries) {
        const { previous, current } = extractEntrySnapshots(e);
        if (!fullEntriesRef.current[e._id] && !(previous !== undefined && current !== undefined)) {
          void fetchFullEntryIfNeeded(e);
        }
      }
    }
  };

  const copyFilterSpec = () => {
    const projPart = selectedProjectKey !== 'all' ? `proj/${selectedProjectKey}` : 'proj/*';
    const envPart = selectedEnvKey !== 'all' ? `env/${selectedEnvKey}` : 'env/*';
    let spec: string;
    if (resourceFilter === 'project') {
      spec = projPart;
    } else if (resourceFilter === 'environment') {
      spec = `${projPart}:${envPart}`;
    } else if (resourceFilter === 'segment') {
      spec = `${projPart}:${envPart}:segment/*`;
    } else {
      const flagPart = selectedFlagKey !== 'all' ? `flag/${selectedFlagKey}` : 'flag/*';
      spec = `${projPart}:${envPart}:${flagPart}`;
    }
    void copyTextToClipboard(spec).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      pushToast({ type: 'info', title: 'Resource filter copied', description: spec });
    });
  };

  const copyEntryLink = (id: string) => {
    void copyTextToClipboard(id).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedId(id);
      pushToast({ type: 'info', title: 'Audit entry ID copied' });
      scheduleCopyReset(() => setCopiedId(null), 1500);
    });
  };

  const getEnvObj = (projKey?: string, envKey?: string) => {
    if (!envKey) return null;
    const p = projects.find((pr) => pr.key === projKey) || currentProjectObj;
    return p?.environments.find((e) => e.key === envKey) || null;
  };

  return (
    <div className={drawerMode ? 'flex flex-col h-full bg-white dark:bg-[#0D1117]' : 'p-6 max-w-[1280px] w-full mx-auto space-y-5'}>
      {/* Header matching Screenshot 2 */}
      <div
        className={
          drawerMode
            ? 'px-6 py-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0'
            : 'flex items-center justify-between gap-4'
        }
      >
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Change history
        </h1>
        {drawerMode && onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label="Close change history"
          >
            <X className="w-5 h-5" />
          </button>
        ) : null}
      </div>

      <div className={drawerMode ? 'flex-1 overflow-y-auto px-6 py-5 space-y-5' : 'space-y-5'}>
        {/* Tinted "Filter by resource" Card matching Screenshot 2 */}
        <section className="rounded-xl bg-[#F6F8FA] dark:bg-[#161B22] border border-slate-200/80 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Filter by resource
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={copyFilterSpec}
                title="Copy resource specifier"
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors"
              >
                <ClipboardCopy className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void loadLogs()}
                title="Refresh change history"
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Interactive Pill Filter Dropdowns */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Resource Filter */}
            <div className="relative inline-flex items-center">
              <span className="pointer-events-none absolute left-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                Resource:
              </span>
              <select
                aria-label="Filter by resource type"
                value={resourceFilter}
                onChange={(e) => {
                  const next = e.target.value as AuditKindFilter;
                  setResourceFilter(next);
                  if (next !== 'flag' && next !== 'all') setSelectedFlagKey('all');
                }}
                className="appearance-none pl-[68px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-900 dark:text-white hover:border-slate-300 dark:hover:border-slate-600 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              >
                <option value="all">All</option>
                <option value="flag">Flag</option>
                <option value="segment">Segment</option>
                <option value="environment">Environment</option>
                <option value="project">Project</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
            </div>

            {/* Project Filter */}
            <div className="relative inline-flex items-center">
              <span className="pointer-events-none absolute left-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                Project:
              </span>
              <select
                aria-label="Filter by project"
                value={selectedProjectKey}
                onChange={(e) => {
                  const nextProj = e.target.value;
                  setSelectedProjectKey(nextProj);
                  setSelectedFlagKey('all');
                  if (nextProj === 'all') {
                    setSelectedEnvKey('all');
                  } else {
                    const p = projects.find((pr) => pr.key === nextProj);
                    if (p && !p.environments.some((env) => env.key === selectedEnvKey)) {
                      setSelectedEnvKey(p.environments[0]?.key || 'all');
                    }
                  }
                }}
                className="appearance-none pl-[58px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-900 dark:text-white hover:border-slate-300 dark:hover:border-slate-600 focus:outline-none focus:ring-2 focus:ring-[#405BFF] max-w-[200px]"
              >
                <option value="all">All</option>
                {projects.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.key}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
            </div>

            {/* Flag Filter */}
            {(resourceFilter === 'all' || resourceFilter === 'flag') && selectedProjectKey !== 'all' && (
              <div className="relative inline-flex items-center">
                <span className="pointer-events-none absolute left-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Flag:
                </span>
                <select
                  aria-label="Filter by flag"
                  value={selectedFlagKey}
                  onChange={(e) => setSelectedFlagKey(e.target.value)}
                  className="appearance-none pl-[44px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-900 dark:text-white hover:border-slate-300 dark:hover:border-slate-600 focus:outline-none focus:ring-2 focus:ring-[#405BFF] max-w-[200px]"
                >
                  <option value="all">All</option>
                  {projectFlags.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.key}
                    </option>
                  ))}
                  {selectedFlagKey !== 'all' && !projectFlags.some((f) => f.key === selectedFlagKey) && (
                    <option value={selectedFlagKey}>{selectedFlagKey}</option>
                  )}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
              </div>
            )}

            {/* Env Filter */}
            {selectedProjectKey !== 'all' && (
              <div className="relative inline-flex items-center">
                <span className="pointer-events-none absolute left-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Env:
                </span>
                <select
                  aria-label="Filter by environment"
                  value={selectedEnvKey}
                  onChange={(e) => setSelectedEnvKey(e.target.value)}
                  className="appearance-none pl-[40px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-900 dark:text-white hover:border-slate-300 dark:hover:border-slate-600 focus:outline-none focus:ring-2 focus:ring-[#405BFF] max-w-[180px]"
                >
                  <option value="all">All</option>
                  {(currentProjectObj?.environments || []).map((env) => (
                    <option key={env.key} value={env.key}>
                      {env.key}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
              </div>
            )}

            {/* Actions Filter */}
            <div className="relative inline-flex items-center">
              <span className="pointer-events-none absolute left-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                Actions:
              </span>
              <select
                aria-label="Filter by action type"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value as ActionFilter)}
                className="appearance-none pl-[60px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-900 dark:text-white hover:border-slate-300 dark:hover:border-slate-600 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              >
                <option value="all">All actions</option>
                <option value="toggled">Flag toggled</option>
                <option value="targeting">Targeting & rules</option>
                <option value="created">Created</option>
                <option value="deleted">Deleted & archived</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
            </div>
          </div>
        </section>

        {/* Search & Filter Bar (Flag Key, User Email, Free-text Search & View Controls) */}
        <section
          aria-label="Search and filter change history"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-3.5 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            {/* General Search */}
            <div className="relative md:col-span-5">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-shortcut-search={drawerMode ? undefined : 'primary'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search changes, comments, flag:key, email:user…"
                aria-label="Search changes"
                className="w-full pl-9 pr-9 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search query"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : !drawerMode ? (
                <kbd
                  title="Press / to search changes"
                  className="hidden sm:inline-flex items-center justify-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded pointer-events-none"
                >
                  /
                </kbd>
              ) : null}
            </div>

            {/* Quick Flag Key Filter */}
            <div className="relative md:col-span-3">
              <Flag className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                list={flagDatalistId}
                value={flagKeyQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setFlagKeyQuery(val);
                  const exactMatch = projectFlags.find(
                    (f) => f.key.toLowerCase() === val.trim().toLowerCase()
                  );
                  if (exactMatch) {
                    setSelectedFlagKey(exactMatch.key);
                  } else if (!val.trim() && !initialFlagKey) {
                    setSelectedFlagKey('all');
                  }
                }}
                placeholder="Filter by flag key…"
                aria-label="Filter by flag key"
                className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] font-mono text-xs text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
              <datalist id={flagDatalistId}>
                {suggestedFlagKeys.map((key) => (
                  <option key={key} value={key} />
                ))}
              </datalist>
              {flagKeyQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setFlagKeyQuery('');
                    if (!initialFlagKey) setSelectedFlagKey('all');
                  }}
                  aria-label="Clear flag key filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Quick User Email Filter */}
            <div className="relative md:col-span-4">
              <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                list={emailDatalistId}
                value={emailQuery}
                onChange={(e) => setEmailQuery(e.target.value)}
                placeholder="Filter by user email…"
                aria-label="Filter by user email"
                className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
              <datalist id={emailDatalistId}>
                {members.map(([email, name]) => (
                  <option key={email} value={email}>
                    {name}
                  </option>
                ))}
              </datalist>
              {emailQuery && (
                <button
                  type="button"
                  onClick={() => setEmailQuery('')}
                  aria-label="Clear user email filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                {loading
                  ? 'Loading changes…'
                  : `Showing ${filteredEntries.length} of ${entries.length} change${entries.length === 1 ? '' : 's'}`}
              </span>

              {flagKeyQuery.trim() && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#405BFF]/10 text-[#405BFF] dark:bg-[#405BFF]/20 dark:text-[#8CA0FF] font-mono text-[11px]">
                  flag:{flagKeyQuery.trim()}
                  <button
                    type="button"
                    onClick={() => {
                      setFlagKeyQuery('');
                      if (!initialFlagKey) setSelectedFlagKey('all');
                    }}
                    aria-label="Remove flag key filter"
                    className="hover:text-slate-900 dark:hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}

              {emailQuery.trim() && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-mono text-[11px]">
                  email:{emailQuery.trim()}
                  <button
                    type="button"
                    onClick={() => setEmailQuery('')}
                    aria-label="Remove email filter"
                    className="hover:text-slate-900 dark:hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset filters
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleExpandAll}
                disabled={filteredEntries.length === 0}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                {allExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                <span>{allExpanded ? 'Collapse all' : 'Expand all details'}</span>
              </button>

              <div className="relative inline-flex items-center">
                <span className="pointer-events-none absolute left-3 text-xs text-slate-500 dark:text-slate-400">
                  Member:
                </span>
                <select
                  aria-label="Filter by member"
                  value={memberFilter}
                  onChange={(e) => setMemberFilter(e.target.value)}
                  className="appearance-none pl-[62px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#405BFF] max-w-[210px]"
                >
                  <option value="all">All</option>
                  {members.map(([email, name]) => (
                    <option key={email} value={email}>
                      {name !== email ? `${name} (${email})` : email}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
              </div>

              <div className="relative inline-flex items-center">
                <select
                  aria-label="Entries per page"
                  value={pageSize}
                  onChange={(e) => setPageSize(clampAuditLimit(Number(e.target.value)))}
                  className="appearance-none pl-3 pr-8 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                >
                  <option value={20}>Most recent (20)</option>
                  <option value={10}>Most recent (10)</option>
                </select>
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 pointer-events-none" />
              </div>
            </div>
          </div>
        </section>

        {/* Error State */}
        {error && (
          <div className="p-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex items-center justify-between gap-4 text-sm text-red-700 dark:text-red-300">
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </span>
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
            >
              Retry
            </button>
          </div>
        )}

        {/* Date-Grouped Entry Cards matching Screenshot 2 */}
        {loading ? (
          <div className="space-y-4">
            <div className="h-4 w-28 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center gap-3.5 animate-pulse"
              >
                <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 shrink-0" />
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-80 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-3 w-40 bg-slate-100 dark:bg-slate-800/60 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : groupedByDate.length === 0 ? (
          <div className="py-16 px-6 text-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117]">
            <History className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
              No changes found
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
              Try broadening your flag key, user email, resource, or environment filters, or make a change to a flag to see it recorded here.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="mt-4 px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {groupedByDate.map((group, groupIdx) => (
              <div key={group.heading} className="space-y-2.5">
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  {group.heading}
                </h3>

                <div className="space-y-2.5">
                  {group.items.map((entry, itemIdx) => {
                    const isExpanded = Boolean(expandedIds[entry._id]);
                    const isLatestEntry = groupIdx === 0 && itemIdx === 0;
                    const detail = fullEntries[entry._id] || entry;
                    const isLoadingDetail = Boolean(loadingDetailIds[entry._id]);
                    const actorName = entry.member
                      ? `${entry.member.firstName || ''} ${entry.member.lastName || ''}`.trim() ||
                        entry.member.email
                      : 'API Access Token';
                    const initials = getInitials(
                      entry.member?.firstName,
                      entry.member?.lastName,
                      actorName
                    );
                    const parsed = parseResourceSpecifier(entry.target?.resources);
                    const envObj = getEnvObj(parsed.projectKey, parsed.envKey);

                    return (
                      <article
                        key={entry._id}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden transition-colors hover:border-slate-300 dark:hover:border-slate-700"
                      >
                        <div className="px-4 py-3.5 flex items-start justify-between gap-3.5 min-w-0">
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            <span className="w-8 h-8 rounded-full bg-[#4D7C0F] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                              {initials}
                            </span>

                            <div className="min-w-0 flex-1 space-y-1">
                              {/* Activity summary sentence with highlighted entities */}
                              <div className="text-[14px] leading-snug text-slate-800 dark:text-slate-200 break-words">
                                <span className="font-semibold text-[#3B5BDB] dark:text-[#7B91FF]">
                                  {actorName}
                                </span>{' '}
                                <span>{entry.titleVerb || 'updated'}</span>{' '}
                                {entry.kind === 'flag'
                                  ? /\bflag\b/i.test(entry.titleVerb || '')
                                    ? ''
                                    : 'the flag '
                                  : `${entry.kind} `}
                                {parsed.flagKey ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      openFlag(parsed.flagKey!, parsed.envKey);
                                      onClose?.();
                                    }}
                                    className="font-semibold text-[#3B5BDB] dark:text-[#7B91FF] hover:underline"
                                  >
                                    {entry.name || parsed.flagKey}
                                  </button>
                                ) : (
                                  <span className="font-semibold text-[#3B5BDB] dark:text-[#7B91FF]">
                                    {entry.name}
                                  </span>
                                )}
                                {parsed.envKey && (
                                  <>
                                    <span> in </span>
                                    <span className="inline-flex items-center gap-1.5 align-baseline">
                                      <span
                                        className="w-2.5 h-2.5 rounded-full border border-black/15 inline-block translate-y-[1px]"
                                        style={{
                                          backgroundColor: normalizeHexColor(envObj?.color || '#CBD5E1'),
                                        }}
                                      />
                                      <span className="font-semibold text-[#3B5BDB] dark:text-[#7B91FF]">
                                        {envObj?.name || parsed.envKey}
                                      </span>
                                    </span>
                                  </>
                                )}
                              </div>

                              {/* Timestamp · View/Hide details · Copy link (clean & minimal until expanded) */}
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                                <span
                                  className="font-mono tabular-nums"
                                  title={formatExactTimestamp(entry.date)}
                                >
                                  {formatTimeOfDay(entry.date)}
                                </span>
                                <span aria-hidden="true">•</span>
                                <button
                                  type="button"
                                  onClick={() => void toggleEntryExpanded(entry)}
                                  className="text-[#3B5BDB] dark:text-[#7B91FF] hover:underline font-medium"
                                >
                                  {isExpanded ? 'Hide details' : 'View details'}
                                </button>
                                <span aria-hidden="true">•</span>
                                <button
                                  type="button"
                                  onClick={() => copyEntryLink(entry._id)}
                                  title="Copy entry ID"
                                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 inline-flex items-center"
                                >
                                  {copiedId === entry._id ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Link2 className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isLatestEntry && (
                              <span className="px-2 py-0.5 rounded bg-[#E0E7FF] dark:bg-[#405BFF]/20 text-[#3B5BDB] dark:text-[#8CA0FF] text-[11px] font-semibold">
                                Current
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => void toggleEntryExpanded(entry)}
                              aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
                              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
                            >
                              {isExpanded ? (
                                <Minimize2 className="w-4 h-4" />
                              ) : (
                                <Maximize2 className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Inline Expandable LaunchDarkly Side-by-Side Diff */}
                        {isExpanded && (
                          <AuditDiffPanel entry={detail} isLoading={isLoadingDetail} />
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            ))}

            {hasMore && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadOlderLogs()}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors"
                >
                  {loadingMore ? 'Loading older changes…' : 'Load older changes'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface ChangeHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  projectKey?: string;
  envKey?: string;
  flagKey?: string;
}

export function ChangeHistoryDrawer({
  open,
  onClose,
  projectKey,
  envKey,
  flagKey,
}: ChangeHistoryDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Change history"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-full bg-white dark:bg-[#0D1117] border-l border-slate-200 dark:border-slate-800 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <AuditLogView
          drawerMode
          onClose={onClose}
          initialResource={flagKey ? 'flag' : 'all'}
          initialProjectKey={projectKey}
          initialEnvKey={envKey}
          initialFlagKey={flagKey}
        />
      </div>
    </div>
  );
}
