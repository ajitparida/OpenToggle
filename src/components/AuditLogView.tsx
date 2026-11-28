import {
  AlertCircle,
  Calendar,
  Check,
  ChevronDown,
  ClipboardCopy,
  History,
  Link2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { AuditLogEntry, FeatureFlag } from '../types/launchdarkly';
import {
  formatDateGroupHeading,
  formatExactTimestamp,
  formatTimeOfDay,
  getInitials,
  normalizeHexColor,
} from '../utils/formatters';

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
  const [pageSize, setPageSize] = useState<number>(MAX_AUDIT_LIMIT);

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
  const loadSeqRef = useRef(0);

  // Sync defaults when switching active project/env in full-page mode
  useEffect(() => {
    if (!drawerMode) {
      if (activeProjectKey) setSelectedProjectKey(activeProjectKey);
      if (activeEnvKey) setSelectedEnvKey(activeEnvKey);
      setSelectedFlagKey('all');
    }
  }, [drawerMode, activeProjectKey, activeEnvKey]);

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

  const loadLogs = useCallback(async () => {
    if (effectiveScope !== 'all' && (!selectedProjectKey || selectedProjectKey === 'all')) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    const limit = clampAuditLimit(pageSize);
    try {
      const list = await client.listAuditLogs({
        q: search.trim() || undefined,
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
    search,
    resourceFilter,
    selectedProjectKey,
    selectedEnvKey,
    selectedFlagKey,
    effectiveScope,
    pageSize,
  ]);

  const loadOlderLogs = async () => {
    if (entries.length === 0 || loadingMore) return;
    const oldestDate = entries[entries.length - 1].date;
    const limit = clampAuditLimit(pageSize);
    setLoadingMore(true);
    try {
      const older = await client.listAuditLogs({
        q: search.trim() || undefined,
        kind: resourceFilter,
        projectKey: selectedProjectKey !== 'all' ? selectedProjectKey : undefined,
        environmentKey: selectedEnvKey !== 'all' ? selectedEnvKey : undefined,
        flagKey: selectedFlagKey !== 'all' ? selectedFlagKey : undefined,
        scope: effectiveScope,
        limit,
        before: oldestDate - 1,
      });
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => e._id));
        return [...prev, ...older.filter((e) => !seen.has(e._id))];
      });
      setHasMore(limit > 0 && older.length === limit);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load older entries.');
    } finally {
      setLoadingMore(false);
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

  const filteredEntries = useMemo(() => {
    return entries.filter((entry) => {
      if (memberFilter !== 'all') {
        if ((entry.member?.email || '') !== memberFilter) return false;
      }
      if (actionFilter !== 'all') {
        const blob = `${entry.titleVerb || ''} ${entry.shortDescription || ''} ${entry.description || ''}`.toLowerCase();
        if (actionFilter === 'toggled' && !/(turned on|turned off|turn flag|toggle)/.test(blob)) {
          return false;
        }
        if (actionFilter === 'targeting' && !/(target|rule|fallthrough|rollout|variation|prerequisite|segment)/.test(blob)) {
          return false;
        }
        if (actionFilter === 'created' && !/(created|added)/.test(blob)) {
          return false;
        }
        if (actionFilter === 'deleted' && !/(deleted|removed|archived)/.test(blob)) {
          return false;
        }
      }
      return true;
    });
  }, [entries, memberFilter, actionFilter]);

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

  const toggleEntryExpanded = async (entry: AuditLogEntry) => {
    const nextOpen = !expandedIds[entry._id];
    setExpandedIds((prev) => ({ ...prev, [entry._id]: nextOpen }));
    if (nextOpen && !fullEntries[entry._id]) {
      setLoadingDetailIds((prev) => ({ ...prev, [entry._id]: true }));
      try {
        const full = await client.getAuditLogEntry(entry._id);
        if (full) {
          setFullEntries((prev) => ({ ...prev, [entry._id]: full }));
        }
      } catch {
        // Fallback to summary entry
      } finally {
        setLoadingDetailIds((prev) => ({ ...prev, [entry._id]: false }));
      }
    }
  };

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const e of filteredEntries) next[e._id] = true;
      setExpandedIds(next);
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
    void navigator.clipboard.writeText(spec);
    pushToast({ type: 'info', title: 'Resource filter copied', description: spec });
  };

  const copyEntryLink = (id: string) => {
    void navigator.clipboard.writeText(id);
    setCopiedId(id);
    pushToast({ type: 'info', title: 'Audit entry ID copied' });
    window.setTimeout(() => setCopiedId(null), 1500);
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

        {/* Secondary Toolbar Row matching Screenshot 2 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search changes"
              className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            />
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
                className="appearance-none pl-[62px] pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-xs font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#405BFF] max-w-[180px]"
              >
                <option value="all">All</option>
                {members.map(([email, name]) => (
                  <option key={email} value={email}>
                    {name}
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
              Try broadening your resource, project, or environment filters, or make a change to a flag to see it recorded here.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {groupedByDate.map((group) => (
              <div key={group.heading} className="space-y-2.5">
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  {group.heading}
                </h3>

                <div className="space-y-2.5">
                  {group.items.map((entry) => {
                    const isExpanded = Boolean(expandedIds[entry._id]);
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
                        <div className="px-4 py-3.5 flex items-start justify-between gap-4">
                          <div className="flex items-start gap-3.5 min-w-0">
                            <span className="w-8 h-8 rounded-full bg-[#4D7C0F] text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                              {initials}
                            </span>

                            <div className="min-w-0 space-y-1">
                              {/* Sentence with LaunchDarkly blue highlights matching Screenshot 2 */}
                              <div className="text-[14px] leading-snug text-slate-800 dark:text-slate-200">
                                <span className="font-semibold text-[#3B5BDB] dark:text-[#7B91FF]">
                                  {actorName}
                                </span>{' '}
                                <span>{entry.titleVerb || 'updated'}</span>{' '}
                                {entry.kind === 'flag' ? 'the flag ' : `${entry.kind} `}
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

                              {/* Optional short description if informative */}
                              {entry.shortDescription && (
                                <p className="text-xs text-slate-600 dark:text-slate-400">
                                  {entry.shortDescription}
                                </p>
                              )}

                              {entry.comment && (
                                <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-md px-2.5 py-1.5 inline-block">
                                  “{entry.comment}”
                                </div>
                              )}

                              {/* Timestamp · View details · Copy link */}
                              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 pt-0.5">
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

                        {/* Inline Expandable Details / JSON Diff */}
                        {isExpanded && (
                          <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#0B1018] space-y-3 text-xs">
                            {detail.target?.resources && detail.target.resources.length > 0 && (
                              <div className="space-y-1">
                                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                  Affected resource specifiers
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {detail.target.resources.map((res) => (
                                    <code
                                      key={res}
                                      className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] text-slate-700 dark:text-slate-300"
                                    >
                                      {res}
                                    </code>
                                  ))}
                                </div>
                              </div>
                            )}

                            <div className="space-y-1">
                              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                {isLoadingDetail ? 'Loading full audit payload…' : 'Audit entry JSON payload'}
                              </div>
                              <pre className="p-3 rounded-lg bg-[#18181B] text-slate-100 font-mono text-[11px] overflow-x-auto leading-relaxed max-h-72">
                                {JSON.stringify(detail, null, 2)}
                              </pre>
                            </div>
                          </div>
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
