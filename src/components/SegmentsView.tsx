import {
  AlertCircle,
  Check,
  Copy,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { Clause, ClauseOperator, Segment, SegmentRule } from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import { formatRelativeTime, slugifyKey } from '../utils/formatters';

interface SegmentsViewProps {
  createOpen: boolean;
  onCloseCreate: () => void;
  onOpenCreate: () => void;
}

const SEG_OPERATORS: { value: ClauseOperator; label: string }[] = [
  { value: 'in', label: 'is one of' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'endsWith', label: 'ends with' },
  { value: 'contains', label: 'contains' },
  { value: 'matches', label: 'matches regex' },
  { value: 'greaterThan', label: 'greater than' },
  { value: 'lessThan', label: 'less than' },
];

export function SegmentsView({ createOpen, onCloseCreate, onOpenCreate }: SegmentsViewProps) {
  const {
    client,
    activeProject,
    activeEnvironment,
    activeProjectKey,
    activeEnvKey,
    requestReviewAndSave,
    pushToast,
    dataVersion,
    bumpDataVersion,
  } = useWorkspace();

  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { schedule: scheduleCopyReset } = useSafeTimeout();

  // Selected segment editor state
  const [selectedSegment, setSelectedSegment] = useState<Segment | null>(null);
  const [draftSegment, setDraftSegment] = useState<Segment | null>(null);
  const [includeInput, setIncludeInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');

  // Create segment form state
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newKeyEdited, setNewKeyEdited] = useState(false);
  const [newDesc, setNewDesc] = useState('');
  const [newTags, setNewTags] = useState('');
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  const loadSegments = useCallback(async () => {
    if (!activeProjectKey || !activeEnvKey) return;
    setLoading(true);
    setError(null);
    try {
      const list = await client.listSegments(activeProjectKey, activeEnvKey);
      setSegments(list);
      setSelectedSegment((prev) => {
        if (!prev) return null;
        const fresh = list.find((s) => s.key === prev.key) || null;
        setDraftSegment(fresh ? structuredClone(fresh) : null);
        return fresh;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load segments.');
    } finally {
      setLoading(false);
    }
  }, [client, activeProjectKey, activeEnvKey]);

  useEffect(() => {
    void loadSegments();
  }, [loadSegments, dataVersion]);

  useEffect(() => {
    if (!createOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !creating) {
        e.preventDefault();
        onCloseCreate();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [createOpen, creating, onCloseCreate]);

  const filteredSegments = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.key.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }, [segments, search]);

  const openEditor = (seg: Segment) => {
    setSelectedSegment(seg);
    setDraftSegment(structuredClone(seg));
    setIncludeInput('');
    setExcludeInput('');
  };

  const handleCreateSegment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !activeEnvironment) return;
    setCreateErr(null);
    if (!newName.trim() || !newKey.trim()) {
      setCreateErr('Segment name and key are required.');
      return;
    }
    setCreating(true);
    try {
      const created = await client.createSegment(activeProject.key, activeEnvironment.key, {
        name: newName.trim(),
        key: newKey.trim(),
        description: newDesc.trim(),
        tags: newTags
          .split(',')
          .map((t) => slugifyKey(t))
          .filter(Boolean),
      });
      pushToast({ type: 'success', title: 'Segment created', description: created.name });
      setNewName('');
      setNewKey('');
      setNewKeyEdited(false);
      setNewDesc('');
      setNewTags('');
      onCloseCreate();
      bumpDataVersion();
      openEditor(created);
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : 'Failed to create segment.');
    } finally {
      setCreating(false);
    }
  };

  const isDraftDirty = useMemo(() => {
    if (!selectedSegment || !draftSegment) return false;
    return JSON.stringify(selectedSegment) !== JSON.stringify(draftSegment);
  }, [selectedSegment, draftSegment]);

  const handleSaveDraft = () => {
    if (!activeProject || !activeEnvironment || !selectedSegment || !draftSegment) return;
    requestReviewAndSave({
      title: 'Save segment changes',
      subtitle: `Segment: ${draftSegment.name} (${draftSegment.key})`,
      projectName: activeProject.name,
      environment: activeEnvironment,
      changesSummary: [
        `Update segment "${draftSegment.key}" (${draftSegment.included.length} included, ${draftSegment.excluded.length} excluded, ${draftSegment.rules.length} rule${draftSegment.rules.length === 1 ? '' : 's'})`,
      ],
      patchPreview: {
        name: draftSegment.name,
        description: draftSegment.description,
        included: draftSegment.included,
        excluded: draftSegment.excluded,
        rules: draftSegment.rules,
      },
      requireComment: activeEnvironment.requireComments,
      confirmLabel: 'Save segment',
      onConfirm: async (comment) => {
        const updated = await client.updateSegment(
          activeProject.key,
          activeEnvironment.key,
          draftSegment.key,
          {
            name: draftSegment.name,
            description: draftSegment.description,
            tags: draftSegment.tags,
            included: draftSegment.included,
            excluded: draftSegment.excluded,
            rules: draftSegment.rules,
          },
          comment
        );
        setSelectedSegment(updated);
        setDraftSegment(structuredClone(updated));
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Segment updated', description: updated.name });
      },
    });
  };

  const handleDeleteSegment = (seg: Segment) => {
    if (!activeProject || !activeEnvironment) return;
    requestReviewAndSave({
      title: 'Delete segment',
      subtitle: `${seg.name} (${seg.key})`,
      projectName: activeProject.name,
      environment: activeEnvironment,
      changesSummary: [`Permanently delete segment "${seg.key}" in ${activeEnvironment.name}`],
      confirmLabel: 'Delete segment',
      onConfirm: async () => {
        await client.deleteSegment(activeProject.key, activeEnvironment.key, seg.key);
        if (selectedSegment?.key === seg.key) {
          setSelectedSegment(null);
          setDraftSegment(null);
        }
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Segment deleted', description: seg.name });
      },
    });
  };

  const addKeysToList = (field: 'included' | 'excluded', raw: string) => {
    if (!draftSegment || !raw.trim()) return;
    const keys = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setDraftSegment({
      ...draftSegment,
      [field]: Array.from(new Set([...draftSegment[field], ...keys])),
    });
    if (field === 'included') setIncludeInput('');
    else setExcludeInput('');
  };

  const addSegmentRule = () => {
    if (!draftSegment) return;
    const newRule: SegmentRule = {
      _id: `srule_${Date.now()}`,
      clauses: [
        {
          _id: `sc_${Date.now()}`,
          contextKind: 'user',
          attribute: 'email',
          op: 'endsWith',
          values: ['@company.com'],
          negate: false,
        },
      ],
    };
    setDraftSegment({ ...draftSegment, rules: [...draftSegment.rules, newRule] });
  };

  const copyKey = (key: string) => {
    void copyTextToClipboard(key).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedKey(key);
      scheduleCopyReset(() => setCopiedKey(null), 1500);
    });
  };

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Segments
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Reusable context groups targeted by flags in{' '}
            <span className="font-medium text-slate-900 dark:text-slate-200">
              {activeEnvironment?.name}
            </span>
            .
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-shortcut-search="primary"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search segments…"
              aria-label="Search segments"
              className="w-full pl-9 pr-8 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear segment search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd
                title="Press / to search segments"
                className="hidden sm:inline-flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded pointer-events-none"
              >
                /
              </kbd>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadSegments()}
            className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex items-center justify-between text-sm text-red-700 dark:text-red-300">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadSegments()}
            className="px-3 py-1 rounded bg-red-600 text-white text-xs font-medium"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Segments Directory */}
        <div
          className={`${
            draftSegment ? 'lg:col-span-5' : 'lg:col-span-12'
          } bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden`}
        >
          {loading ? (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="p-4 space-y-2 animate-pulse">
                  <div className="h-4 w-44 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-3 w-64 bg-slate-100 dark:bg-slate-800/60 rounded" />
                </div>
              ))}
            </div>
          ) : filteredSegments.length === 0 ? (
            <div className="py-14 px-6 text-center">
              <Layers className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                No segments found
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Create a segment to target groups of users or organizations consistently across multiple flags.
              </p>
              <button
                type="button"
                onClick={onOpenCreate}
                className="mt-4 px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Create segment
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredSegments.map((seg) => {
                const isSelected = selectedSegment?.key === seg.key;
                return (
                  <li
                    key={seg.key}
                    className={`p-4 transition-colors ${
                      isSelected
                        ? 'bg-[#405BFF]/6 dark:bg-[#405BFF]/15'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => openEditor(seg)}
                          className="font-display font-semibold text-sm text-slate-900 dark:text-white hover:text-[#405BFF] dark:hover:text-[#7B91FF] text-left"
                        >
                          {seg.name}
                        </button>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          <button
                            type="button"
                            onClick={() => copyKey(seg.key)}
                            className="inline-flex items-center gap-1 font-mono text-[11px] hover:text-slate-900 dark:hover:text-white"
                          >
                            <span>{seg.key}</span>
                            {copiedKey === seg.key ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3 opacity-60" />
                            )}
                          </button>
                          <span aria-hidden="true">·</span>
                          <span>{seg.included.length} included</span>
                          <span aria-hidden="true">·</span>
                          <span>{seg.rules.length} rule{seg.rules.length === 1 ? '' : 's'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{formatRelativeTime(seg.creationDate)}</span>
                        </div>
                        {seg.description && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                            {seg.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditor(seg)}
                          className="px-2.5 py-1 rounded text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Configure
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSegment(seg)}
                          className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                          aria-label={`Delete ${seg.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Segment Detail & Rule Editor */}
        {draftSegment && (
          <div className="lg:col-span-7 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex-1 space-y-2">
                <input
                  type="text"
                  value={draftSegment.name}
                  onChange={(e) => setDraftSegment({ ...draftSegment, name: e.target.value })}
                  className="font-display font-bold text-lg text-slate-900 dark:text-white bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-[#405BFF] focus:outline-none w-full"
                />
                <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {draftSegment.key} · v{draftSegment.version}
                </div>
                <input
                  type="text"
                  value={draftSegment.description}
                  onChange={(e) => setDraftSegment({ ...draftSegment, description: e.target.value })}
                  placeholder="Add description…"
                  className="w-full text-xs text-slate-600 dark:text-slate-300 bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-[#405BFF] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isDraftDirty && (
                  <button
                    type="button"
                    onClick={handleSaveDraft}
                    className="px-3.5 py-1.5 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Review & save
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSegment(null);
                    setDraftSegment(null);
                  }}
                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Close segment editor"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Included & Excluded Targets */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">
                  Included targets ({draftSegment.included.length})
                </div>
                <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                  {draftSegment.included.map((k) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-xs font-mono text-slate-800 dark:text-slate-200"
                    >
                      {k}
                      <button
                        type="button"
                        onClick={() =>
                          setDraftSegment({
                            ...draftSegment,
                            included: draftSegment.included.filter((v) => v !== k),
                          })
                        }
                        className="text-slate-400 hover:text-red-600"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={includeInput}
                    onChange={(e) => setIncludeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addKeysToList('included', includeInput);
                      }
                    }}
                    placeholder="Add context keys…"
                    className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => addKeysToList('included', includeInput)}
                    className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Include
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">
                  Excluded targets ({draftSegment.excluded.length})
                </div>
                <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                  {draftSegment.excluded.map((k) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-xs font-mono text-slate-800 dark:text-slate-200"
                    >
                      {k}
                      <button
                        type="button"
                        onClick={() =>
                          setDraftSegment({
                            ...draftSegment,
                            excluded: draftSegment.excluded.filter((v) => v !== k),
                          })
                        }
                        className="text-slate-400 hover:text-red-600"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={excludeInput}
                    onChange={(e) => setExcludeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addKeysToList('excluded', excludeInput);
                      }
                    }}
                    placeholder="Exclude context keys…"
                    className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => addKeysToList('excluded', excludeInput)}
                    className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Exclude
                  </button>
                </div>
              </div>
            </div>

            {/* Segment Matching Rules */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">
                  Matching rules ({draftSegment.rules.length})
                </div>
                <button
                  type="button"
                  onClick={addSegmentRule}
                  className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add rule
                </button>
              </div>

              {draftSegment.rules.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No attribute rules defined. Only explicitly included target keys belong to this segment.
                </p>
              ) : (
                <div className="space-y-3">
                  {draftSegment.rules.map((rule, rIdx) => (
                    <div
                      key={rule._id}
                      className="p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/40 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-mono font-semibold text-slate-500">
                          Rule {rIdx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftSegment({
                              ...draftSegment,
                              rules: draftSegment.rules.filter((_, i) => i !== rIdx),
                            })
                          }
                          className="text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {rule.clauses.map((cl: Clause, cIdx: number) => (
                        <div key={cl._id || cIdx} className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono text-[11px] text-slate-500 w-7">
                            {cIdx === 0 ? 'IF' : 'AND'}
                          </span>
                          <input
                            type="text"
                            value={cl.attribute}
                            onChange={(e) => {
                              const nextRules = structuredClone(draftSegment.rules);
                              nextRules[rIdx].clauses[cIdx].attribute = e.target.value;
                              setDraftSegment({ ...draftSegment, rules: nextRules });
                            }}
                            placeholder="attribute"
                            className="w-28 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-slate-900 dark:text-white"
                          />
                          <select
                            value={cl.op}
                            onChange={(e) => {
                              const nextRules = structuredClone(draftSegment.rules);
                              nextRules[rIdx].clauses[cIdx].op = e.target.value as ClauseOperator;
                              setDraftSegment({ ...draftSegment, rules: nextRules });
                            }}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                          >
                            {SEG_OPERATORS.map((op) => (
                              <option key={op.value} value={op.value}>
                                {op.label}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={cl.values.join(', ')}
                            onChange={(e) => {
                              const nextRules = structuredClone(draftSegment.rules);
                              nextRules[rIdx].clauses[cIdx].values = e.target.value
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              setDraftSegment({ ...draftSegment, rules: nextRules });
                            }}
                            placeholder="values (comma-separated)"
                            className="flex-1 min-w-[120px] px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-slate-900 dark:text-white"
                          />
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Create Segment Drawer */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                  Create segment
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Environment: {activeEnvironment?.name}
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseCreate}
                className="p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateSegment} className="p-6 space-y-4 flex-1 overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    if (!newKeyEdited) setNewKey(slugifyKey(e.target.value));
                  }}
                  placeholder="e.g., VIP Customers"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Key
                </label>
                <input
                  type="text"
                  required
                  value={newKey}
                  onChange={(e) => {
                    setNewKeyEdited(true);
                    setNewKey(e.target.value);
                  }}
                  placeholder="vip-customers"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Tags (comma-separated)
                </label>
                <input
                  type="text"
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="beta, revenue"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>
              {createErr && <p className="text-xs text-red-600 dark:text-red-400">{createErr}</p>}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseCreate}
                  className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {creating ? 'Creating…' : 'Create segment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
