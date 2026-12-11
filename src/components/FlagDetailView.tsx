import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  Link2,
  MoreVertical,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { FeatureFlag } from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import { formatRelativeTime, getInitials } from '../utils/formatters';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import {
  buildFlagDetailCacheKey,
  buildFlagsCacheKey,
  queryCache,
} from '../utils/queryCache';
import { FlagSettingsTab } from './FlagSettingsTab';
import { FlagTargetingTab } from './FlagTargetingTab';
import { FlagVariationsTab } from './FlagVariationsTab';

const AuditLogView = lazyWithRetry(() =>
  import('./AuditLogView').then((m) => ({ default: m.AuditLogView }))
);
const ChangeHistoryDrawer = lazyWithRetry(() =>
  import('./AuditLogView').then((m) => ({ default: m.ChangeHistoryDrawer }))
);

type FlagTab = 'targeting' | 'variations' | 'settings' | 'history';

function LDToggle({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex items-center h-6 w-12 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF] disabled:opacity-45 shrink-0 ${
        checked ? 'bg-[#058240]' : 'bg-slate-300 dark:bg-slate-700'
      }`}
    >
      <span
        className={`text-[10px] font-bold select-none transition-opacity ${
          checked
            ? 'text-white pl-2 pr-5'
            : 'text-slate-600 dark:text-slate-300 pl-6 pr-1.5'
        }`}
      >
        {checked ? 'On' : 'Off'}
      </span>
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-[26px]' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

export function FlagDetailView() {
  const {
    mode,
    region,
    providerConfig,
    sessionVersion,
    client,
    activeProject,
    activeProjectKey,
    projectsLoading,
    activeEnvKey,
    pinnedEnvKeys,
    selectedFlagKey,
    setSelectedFlagKey,
    requestReviewAndSave,
    pushToast,
    dataVersion,
    bumpDataVersion,
  } = useWorkspace();

  const [flag, setFlag] = useState<FeatureFlag | null>(null);
  const [allFlags, setAllFlags] = useState<FeatureFlag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<FlagTab>('targeting');

  // Right Inspector & Drawer states
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const { schedule: scheduleCopyReset } = useSafeTimeout();
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [hasPendingTargeting, setHasPendingTargeting] = useState(false);

  // Inline inspector editors
  const [editingDesc, setEditingDesc] = useState(false);
  const [descInput, setDescInput] = useState('');
  const [editingTags, setEditingTags] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [patchingInspector, setPatchingInspector] = useState(false);

  const moreMenuRef = useRef<HTMLDivElement>(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setMobileInspectorOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const loadFlag = useCallback(async () => {
    if (!activeProjectKey || !selectedFlagKey) {
      if (!projectsLoading) {
        setFlag(null);
        setLoading(false);
      }
      return;
    }
    const reqSeq = ++loadSeqRef.current;
    const detailCacheKey = buildFlagDetailCacheKey(mode, region, activeProjectKey, selectedFlagKey);
    const pinnedListCacheKey = buildFlagsCacheKey(
      mode,
      region,
      activeProjectKey,
      pinnedEnvKeys.length > 0 ? pinnedEnvKeys : [activeEnvKey].filter(Boolean),
      false
    );
    const singleEnv = pinnedEnvKeys[0] || activeEnvKey || '';
    const singleEnvCacheKey = buildFlagsCacheKey(
      mode,
      region,
      activeProjectKey,
      singleEnv ? [singleEnv] : [],
      false
    );

    const cachedDetail = queryCache.get<FeatureFlag>(detailCacheKey, 20_000);
    const cachedList =
      queryCache.get<FeatureFlag[]>(pinnedListCacheKey, 60_000) ||
      queryCache.get<FeatureFlag[]>(singleEnvCacheKey, 60_000);

    if (cachedDetail) {
      setFlag(cachedDetail.data);
      setDescInput(cachedDetail.data.description || '');
      if (cachedList) setAllFlags(cachedList.data);
      setLoading(false);
      setError(null);
      if (cachedDetail.isFresh && cachedList) {
        return;
      }
    } else {
      setLoading(true);
      setError(null);
    }

    try {
      const [detail, list] = await Promise.all([
        queryCache.fetchDeduped(detailCacheKey, () =>
          client.getFlag(activeProjectKey, selectedFlagKey)
        ),
        (cachedList
          ? Promise.resolve(cachedList.data)
          : queryCache.fetchDeduped(singleEnvCacheKey, () =>
              client.listFlags(activeProjectKey, singleEnv || undefined, {
                archived: false,
                summary: true,
              })
            )
        ).catch(() => []),
      ]);
      if (reqSeq !== loadSeqRef.current) return;
      setFlag(detail);
      setAllFlags(list);
      setDescInput(detail.description || '');
      setError(null);
    } catch (err) {
      if (reqSeq !== loadSeqRef.current) return;
      if (!cachedDetail) {
        setError(err instanceof Error ? err.message : 'Unable to load feature flag.');
      }
    } finally {
      if (reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    client,
    mode,
    region,
    providerConfig.providerId,
    providerConfig.apiBaseUrl,
    sessionVersion,
    activeProjectKey,
    projectsLoading,
    selectedFlagKey,
    pinnedEnvKeys,
    activeEnvKey,
  ]);

  useEffect(() => {
    void loadFlag();
  }, [loadFlag, dataVersion]);

  const copyKey = () => {
    if (!flag) return;
    void copyTextToClipboard(flag.key).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedKey(true);
      pushToast({ type: 'info', title: 'Flag key copied', description: flag.key });
      scheduleCopyReset(() => setCopiedKey(false), 1500);
    });
  };

  const copyDeepLink = () => {
    if (!flag) return;
    const text = `${activeProjectKey}/${activeEnvKey}/${flag.key}`;
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      pushToast({ type: 'info', title: 'Flag reference copied', description: text });
    });
  };

  const patchFlagField = async (
    ops: { op: 'replace' | 'add' | 'remove'; path: string; value?: unknown }[],
    successTitle: string
  ) => {
    if (!flag || !activeProjectKey) return;
    setPatchingInspector(true);
    try {
      const updated = await client.jsonPatchFlag(activeProjectKey, flag.key, ops);
      setFlag(updated);
      bumpDataVersion();
      pushToast({ type: 'success', title: successTitle });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Unable to update flag.',
      });
    } finally {
      setPatchingInspector(false);
    }
  };

  const saveDescription = async () => {
    if (!flag) return;
    await patchFlagField(
      [{ op: 'replace', path: '/description', value: descInput.trim() }],
      'Description updated'
    );
    setEditingDesc(false);
  };

  const addTag = async () => {
    if (!flag) return;
    const clean = tagInput.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-');
    if (!clean) return;
    const nextTags = Array.from(new Set([...(flag.tags || []), clean]));
    await patchFlagField([{ op: 'replace', path: '/tags', value: nextTags }], `Added tag "${clean}"`);
    setTagInput('');
  };

  const removeTag = async (tagToRemove: string) => {
    if (!flag) return;
    const nextTags = (flag.tags || []).filter((t) => t !== tagToRemove);
    await patchFlagField(
      [{ op: 'replace', path: '/tags', value: nextTags }],
      `Removed tag "${tagToRemove}"`
    );
  };

  const toggleClientSideEnvId = () => {
    if (!flag) return;
    const curr = flag.clientSideAvailability || {
      usingEnvironmentId: Boolean(flag.includeInSnippet),
      usingMobileKey: false,
    };
    void patchFlagField(
      [
        {
          op: 'replace',
          path: '/clientSideAvailability',
          value: { ...curr, usingEnvironmentId: !curr.usingEnvironmentId },
        },
      ],
      !curr.usingEnvironmentId
        ? 'Enabled for client-side SDKs'
        : 'Disabled for client-side SDKs'
    );
  };

  const toggleMobileSdk = () => {
    if (!flag) return;
    const curr = flag.clientSideAvailability || {
      usingEnvironmentId: Boolean(flag.includeInSnippet),
      usingMobileKey: false,
    };
    void patchFlagField(
      [
        {
          op: 'replace',
          path: '/clientSideAvailability',
          value: { ...curr, usingMobileKey: !curr.usingMobileKey },
        },
      ],
      !curr.usingMobileKey ? 'Enabled for mobile SDKs' : 'Disabled for mobile SDKs'
    );
  };

  const togglePermanentFlag = () => {
    if (!flag) return;
    const nextTemporary = !flag.temporary;
    void patchFlagField(
      [{ op: 'replace', path: '/temporary', value: nextTemporary }],
      nextTemporary ? 'Marked as temporary flag' : 'Marked as permanent flag'
    );
  };

  const handleArchiveToggle = () => {
    if (!flag || !activeProject) return;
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
        const updated = await client.jsonPatchFlag(
          activeProject.key,
          flag.key,
          [{ op: 'replace', path: '/archived', value: nextArchived }],
          comment
        );
        setFlag(updated);
        bumpDataVersion();
        pushToast({
          type: 'success',
          title: nextArchived ? 'Flag archived' : 'Flag restored',
          description: flag.name,
        });
      },
    });
  };

  const handleDeleteFlag = () => {
    if (!flag || !activeProject) return;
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
        setSelectedFlagKey(null);
      },
    });
  };

  if (loading) {
    return (
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 p-6 space-y-5 animate-pulse">
          <div className="h-6 w-48 bg-slate-200 dark:bg-slate-800 rounded" />
          <div className="h-10 w-full bg-slate-100 dark:bg-slate-800/60 rounded-lg" />
          <div className="h-72 w-full bg-slate-100 dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800" />
        </div>
        <div className="w-[280px] hidden lg:block border-l border-slate-200 dark:border-slate-800 p-5 space-y-4 animate-pulse">
          <div className="h-5 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
          <div className="h-4 w-48 bg-slate-100 dark:bg-slate-800/60 rounded" />
          <div className="h-4 w-40 bg-slate-100 dark:bg-slate-800/60 rounded" />
        </div>
      </div>
    );
  }

  if (error || !flag) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="p-5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-sm text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error || 'Feature flag not found.'}</span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedFlagKey(null)}
            className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium text-red-800 dark:text-red-200"
          >
            Back to flags
          </button>
        </div>
      </div>
    );
  }

  const maintainerObj = flag._maintainer || flag.maintainer;
  const maintainerTeam = flag._maintainerTeam;
  const maintainerName = maintainerObj
    ? `${maintainerObj.firstName || ''} ${maintainerObj.lastName || ''}`.trim() ||
      maintainerObj.email ||
      'Maintainer'
    : maintainerTeam?.name || null;
  const maintainerInitials = maintainerObj
    ? getInitials(maintainerObj.firstName, maintainerObj.lastName, maintainerObj.email)
    : maintainerTeam?.name
      ? getInitials(maintainerTeam.name)
      : null;

  const clientSideEnabled =
    flag.clientSideAvailability?.usingEnvironmentId ?? Boolean(flag.includeInSnippet);
  const mobileEnabled = Boolean(flag.clientSideAvailability?.usingMobileKey);
  const permanentEnabled = !flag.temporary;

  return (
    <div className="flex-1 flex min-w-0 min-h-0 bg-white dark:bg-[#0D1117]">
      {/* Center Primary Canvas */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Breadcrumb + Underline Tabs */}
        <header className="px-4 lg:px-6 pt-3.5 lg:pt-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117]">
          <div className="flex items-center justify-between gap-3 pb-3">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSelectedFlagKey(null)}
                className="hidden lg:inline font-display text-xl font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                Flags
              </button>
              <span className="hidden lg:inline text-xl text-slate-300 dark:text-slate-600" aria-hidden="true">
                /
              </span>
              <h1 className="font-display text-lg lg:text-xl font-bold tracking-tight text-slate-900 dark:text-white truncate">
                {flag.name}
              </h1>
              {flag.archived && (
                <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-semibold shrink-0">
                  Archived
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {/* Mobile Quick History & Inspector Sheet Triggers (< lg) */}
              <button
                type="button"
                onClick={() => setHistoryDrawerOpen(true)}
                title="Change history"
                aria-label="Open change history"
                className={`${
                  inspectorOpen ? 'lg:hidden' : ''
                } min-h-[40px] min-w-[40px] lg:min-h-0 lg:min-w-0 p-2 lg:p-1.5 rounded-lg lg:rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center`}
              >
                <History className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setMobileInspectorOpen(true)}
                title="Flag details & SDK settings"
                aria-label="Open flag inspector"
                className="lg:hidden min-h-[40px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 active:bg-slate-100 dark:active:bg-slate-800"
              >
                <PanelRightOpen className="w-3.5 h-3.5" />
                <span>Details</span>
              </button>

              {!inspectorOpen && (
                <button
                  type="button"
                  onClick={() => setInspectorOpen(true)}
                  title="Show flag inspector"
                  className="hidden lg:inline-flex p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <PanelRightOpen className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Horizontal Scrollable Underline Tabs */}
          <nav className="flex items-center gap-5 lg:gap-6 overflow-x-auto no-scrollbar" aria-label="Flag detail sections">
            {(
              [
                ['targeting', 'Targeting'],
                ['variations', `Variations (${(flag.variations || []).length})`],
                ['settings', 'Settings'],
                ['history', 'Change history'],
              ] as [FlagTab, string][]
            ).map(([id, label]) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`pb-2.5 text-[13.5px] font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#405BFF] text-slate-900 dark:text-white font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </nav>
        </header>

        {/* Tab Viewport */}
        <div className="flex-1 min-w-0 px-4 lg:px-6 py-4 lg:py-5">
          {activeTab === 'targeting' && (
            <FlagTargetingTab
              flag={flag}
              allFlags={allFlags}
              onFlagUpdated={setFlag}
              onDirtyChange={setHasPendingTargeting}
            />
          )}
          {activeTab === 'variations' && (
            <FlagVariationsTab flag={flag} onFlagUpdated={setFlag} />
          )}
          {activeTab === 'settings' && (
            <FlagSettingsTab
              flag={flag}
              onFlagUpdated={setFlag}
              onFlagDeleted={() => setSelectedFlagKey(null)}
            />
          )}
          {activeTab === 'history' && (
            <Suspense
              fallback={
                <div className="py-12 text-center text-xs text-slate-400">
                  Loading flag history…
                </div>
              }
            >
              <AuditLogView
                initialResource="flag"
                initialProjectKey={activeProjectKey}
                initialEnvKey={activeEnvKey}
                initialFlagKey={flag.key}
              />
            </Suspense>
          )}
        </div>
      </div>

      {/* Right-Hand Collapsible Inspector Sidebar */}
      {inspectorOpen && (
        <aside className="w-[280px] shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117] hidden lg:flex flex-col h-[calc(100vh-48px)] sticky top-[48px]">
          {/* Top Utility Icon Strip */}
          <div className="h-12 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-slate-500 dark:text-slate-400">
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              title="Collapse inspector"
              className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={copyDeepLink}
              title="Copy flag reference"
              className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              <Link2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setHistoryDrawerOpen(true)}
              title="Open Change history drawer"
              className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-[#405BFF] dark:hover:text-[#8CA0FF] transition-colors"
            >
              <History className="w-4 h-4" />
            </button>

            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((v) => !v)}
                title="More actions"
                className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 top-9 z-40 w-44 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl py-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleArchiveToggle();
                    }}
                    className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                  >
                    {flag.archived ? (
                      <ArchiveRestore className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <Archive className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    {flag.archived ? 'Restore flag' : 'Archive flag'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleDeleteFlag();
                    }}
                    className="w-full px-3 py-2 text-left text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete flag
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Inspector Metadata Fields */}
          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5 text-xs">
            {/* Key */}
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">Key</div>
              <button
                type="button"
                onClick={copyKey}
                className="inline-flex items-center gap-1.5 font-mono text-slate-700 dark:text-slate-300 hover:text-[#405BFF] dark:hover:text-[#8CA0FF] transition-colors"
              >
                <span className="break-all text-left">{flag.key}</span>
                {copiedKey ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                ) : (
                  <Copy className="w-3.5 h-3.5 opacity-60 shrink-0" />
                )}
              </button>
            </div>

            {/* Description */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900 dark:text-white">Description</span>
                {!editingDesc && (
                  <button
                    type="button"
                    onClick={() => {
                      setDescInput(flag.description || '');
                      setEditingDesc(true);
                    }}
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5"
                    aria-label="Edit description"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
              </div>
              {editingDesc ? (
                <div className="space-y-2 pt-0.5">
                  <textarea
                    rows={3}
                    value={descInput}
                    onChange={(e) => setDescInput(e.target.value)}
                    placeholder="Describe what this flag controls…"
                    className="w-full p-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={patchingInspector}
                      onClick={() => void saveDescription()}
                      className="px-2.5 py-1 rounded bg-[#18181B] dark:bg-white text-white dark:text-slate-900 font-semibold text-[11px]"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingDesc(false)}
                      className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : flag.description ? (
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{flag.description}</p>
              ) : (
                <div className="text-slate-500 dark:text-slate-400">
                  None ·{' '}
                  <button
                    type="button"
                    onClick={() => setEditingDesc(true)}
                    className="underline hover:text-slate-900 dark:hover:text-white"
                  >
                    Add description
                  </button>
                </div>
              )}
            </div>

            {/* Created */}
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">Created</div>
              <div className="text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                {formatRelativeTime(flag.creationDate)}
              </div>
            </div>

            {/* Maintainer */}
            <div className="space-y-1.5">
              <div className="font-semibold text-slate-900 dark:text-white">Maintainer</div>
              {maintainerName && maintainerInitials ? (
                <div
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200"
                  title={maintainerObj?.email || maintainerName}
                >
                  <span className="w-4 h-4 rounded-full bg-[#4D7C0F] text-white text-[9px] font-bold flex items-center justify-center shrink-0">
                    {maintainerInitials}
                  </span>
                  <span className="font-medium truncate max-w-[180px]">{maintainerName}</span>
                </div>
              ) : (
                <div className="text-slate-500 dark:text-slate-400">Unassigned</div>
              )}
            </div>

            {/* Pending changes */}
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 dark:text-white">Pending changes</div>
              {hasPendingTargeting ? (
                <div className="text-[#405BFF] dark:text-[#8CA0FF] font-medium">
                  Unsaved targeting draft in {activeEnvKey}
                </div>
              ) : (
                <div className="text-slate-500 dark:text-slate-400">None</div>
              )}
            </div>

            {/* Tags */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900 dark:text-white">Tags</span>
                <button
                  type="button"
                  onClick={() => setEditingTags((v) => !v)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5"
                  aria-label="Edit tags"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              </div>

              {(flag.tags || []).length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {(flag.tags || []).map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono text-[11px]"
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        disabled={patchingInspector}
                        onClick={() => void removeTag(tag)}
                        className="text-slate-400 hover:text-red-600"
                        aria-label={`Remove tag ${tag}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : !editingTags ? (
                <div className="text-slate-500 dark:text-slate-400">
                  None ·{' '}
                  <button
                    type="button"
                    onClick={() => setEditingTags(true)}
                    className="underline hover:text-slate-900 dark:hover:text-white"
                  >
                    Add tag(s)
                  </button>
                </div>
              ) : null}

              {editingTags && (
                <div className="flex items-center gap-1.5 pt-1">
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void addTag();
                      }
                    }}
                    placeholder="Add tag…"
                    className="flex-1 min-w-0 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={patchingInspector || !tagInput.trim()}
                    onClick={() => void addTag()}
                    className="px-2 py-1 rounded bg-[#18181B] dark:bg-white text-white dark:text-slate-900 font-semibold text-[11px] disabled:opacity-40"
                  >
                    Add
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Advanced Controls Footer matching Screenshot 3 */}
          <div className="border-t border-slate-200 dark:border-slate-800 px-5 py-4 space-y-3.5 text-xs shrink-0">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              className="w-full flex items-center justify-between font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              <span>Advanced controls</span>
              {advancedOpen ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {advancedOpen && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-700 dark:text-slate-300">
                    Available on client-side SDKs
                  </span>
                  <LDToggle
                    checked={clientSideEnabled}
                    disabled={patchingInspector}
                    onChange={toggleClientSideEnvId}
                    label="Available on client-side SDKs"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-700 dark:text-slate-300">
                    Available on mobile SDKs
                  </span>
                  <LDToggle
                    checked={mobileEnabled}
                    disabled={patchingInspector}
                    onChange={toggleMobileSdk}
                    label="Available on mobile SDKs"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-700 dark:text-slate-300">Permanent flag</span>
                  <LDToggle
                    checked={permanentEnabled}
                    disabled={patchingInspector}
                    onChange={togglePermanentFlag}
                    label="Permanent flag"
                  />
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Mobile Slide-Up Inspector Bottom Sheet (< lg) */}
      {mobileInspectorOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/50 backdrop-blur-[2px] animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="Flag inspector details"
          onClick={() => setMobileInspectorOpen(false)}
        >
          <div
            className="w-full bg-white dark:bg-[#161B22] rounded-t-3xl border-t border-slate-200 dark:border-slate-800 shadow-2xl max-h-[84vh] flex flex-col animate-sheet-up pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-3 pb-2.5 px-5 flex flex-col items-center border-b border-slate-200 dark:border-slate-800">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mb-2.5" />
              <div className="w-full flex items-center justify-between">
                <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                  Flag details
                </h2>
                <button
                  type="button"
                  onClick={() => setMobileInspectorOpen(false)}
                  aria-label="Close flag details"
                  className="min-h-[40px] min-w-[40px] -mr-2 rounded-full flex items-center justify-center text-slate-400"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto px-5 py-4 space-y-5 text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-slate-900 dark:text-white">Key</div>
                <button
                  type="button"
                  onClick={copyKey}
                  className="inline-flex items-center gap-1.5 font-mono text-slate-700 dark:text-slate-300"
                >
                  <span className="break-all">{flag.key}</span>
                  {copiedKey ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  )}
                </button>
              </div>

              <div className="space-y-1">
                <div className="font-semibold text-slate-900 dark:text-white">Description</div>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                  {flag.description || 'No description'}
                </p>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">Maintainer</div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {maintainerName || 'Unassigned'}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-semibold text-slate-900 dark:text-white">Created</div>
                  <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                    {formatRelativeTime(flag.creationDate)}
                  </div>
                </div>
              </div>

              <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between gap-3 min-h-[36px]">
                  <span className="text-slate-700 dark:text-slate-200 font-medium">
                    Available on client-side SDKs
                  </span>
                  <LDToggle
                    checked={clientSideEnabled}
                    disabled={patchingInspector}
                    onChange={toggleClientSideEnvId}
                    label="Available on client-side SDKs"
                  />
                </div>
                <div className="flex items-center justify-between gap-3 min-h-[36px]">
                  <span className="text-slate-700 dark:text-slate-200 font-medium">
                    Available on mobile SDKs
                  </span>
                  <LDToggle
                    checked={mobileEnabled}
                    disabled={patchingInspector}
                    onChange={toggleMobileSdk}
                    label="Available on mobile SDKs"
                  />
                </div>
                <div className="flex items-center justify-between gap-3 min-h-[36px]">
                  <span className="text-slate-700 dark:text-slate-200 font-medium">
                    Permanent flag
                  </span>
                  <LDToggle
                    checked={permanentEnabled}
                    disabled={patchingInspector}
                    onChange={togglePermanentFlag}
                    label="Permanent flag"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileInspectorOpen(false);
                    handleArchiveToggle();
                  }}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200"
                >
                  {flag.archived ? 'Restore flag' : 'Archive flag'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileInspectorOpen(false);
                    handleDeleteFlag();
                  }}
                  className="flex-1 min-h-[44px] rounded-xl border border-red-200 dark:border-red-900/60 font-semibold text-red-600 dark:text-red-400"
                >
                  Delete flag
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Change History Drawer triggered by Inspector Clock Icon */}
      {historyDrawerOpen && (
        <Suspense fallback={null}>
          <ChangeHistoryDrawer
            open={historyDrawerOpen}
            onClose={() => setHistoryDrawerOpen(false)}
            projectKey={activeProjectKey}
            envKey={activeEnvKey}
            flagKey={flag.key}
          />
        </Suspense>
      )}
    </div>
  );
}
