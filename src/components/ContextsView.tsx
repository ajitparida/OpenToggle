import { AlertCircle, Plus, RefreshCw, Search, Users, X } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { sandboxEngine } from '../services/sandboxEngine';
import type { ContextInstance, FeatureFlag, Segment } from '../types/featureFlags';
import {
  formatRelativeTime,
  getVariationColorDot,
  getVariationLabel,
} from '../utils/formatters';

export function ContextsView() {
  const {
    mode,
    client,
    activeProject,
    activeEnvironment,
    activeProjectKey,
    activeEnvKey,
    requestReviewAndSave,
    pushToast,
    dataVersion,
    bumpDataVersion,
    setSelectedFlagKey,
    setActiveNav,
  } = useWorkspace();

  const [contexts, setContexts] = useState<ContextInstance[]>([]);
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [selectedContext, setSelectedContext] = useState<ContextInstance | null>(null);

  // Add sandbox context modal
  const [addOpen, setAddOpen] = useState(false);
  const [ctxKind, setCtxKind] = useState('user');
  const [ctxKey, setCtxKey] = useState('');
  const [ctxName, setCtxName] = useState('');
  const [ctxAttrs, setCtxAttrs] = useState('{\n  "email": "alex@acme-commerce.io",\n  "country": "US",\n  "plan": "enterprise"\n}');
  const [addErr, setAddErr] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!activeProjectKey || !activeEnvKey) return;
    setLoading(true);
    setError(null);
    try {
      const [ctxList, flagList, segList] = await Promise.all([
        client.listContexts(activeProjectKey, activeEnvKey),
        client.listFlags(activeProjectKey, activeEnvKey),
        client.listSegments(activeProjectKey, activeEnvKey).catch(() => []),
      ]);
      setContexts(ctxList);
      setFlags(flagList.filter((f) => !f.archived));
      setSegments(segList);
      setSelectedContext((prev) =>
        prev ? ctxList.find((c) => c.key === prev.key && c.kind === prev.kind) || ctxList[0] || null : ctxList[0] || null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load contexts.');
    } finally {
      setLoading(false);
    }
  }, [client, activeProjectKey, activeEnvKey]);

  useEffect(() => {
    void loadData();
  }, [loadData, dataVersion]);

  useEffect(() => {
    if (!addOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setAddOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [addOpen]);

  const kinds = useMemo(() => {
    const s = new Set<string>(['user', 'organization', 'device']);
    for (const c of contexts) s.add(c.kind);
    return Array.from(s);
  }, [contexts]);

  const filteredContexts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contexts.filter((c) => {
      if (kindFilter !== 'all' && c.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        c.key.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.kind.toLowerCase().includes(q) ||
        JSON.stringify(c.attributes).toLowerCase().includes(q)
      );
    });
  }, [contexts, kindFilter, search]);

  const handleSetOverride = (
    flag: FeatureFlag,
    context: ContextInstance,
    variationIdx: number | 'clear',
    existingVariationIdx?: number
  ) => {
    if (!activeProject || !activeEnvironment) return;
    const isClear = variationIdx === 'clear';
    const targetVar = isClear
      ? existingVariationIdx !== undefined
        ? flag.variations[existingVariationIdx]
        : undefined
      : flag.variations[variationIdx];

    const instruction = isClear
      ? {
          kind: 'removeTargets',
          contextKind: context.kind,
          ...(targetVar?._id ? { variationId: targetVar._id } : {}),
          values: [context.key],
        }
      : {
          kind: 'addTargets',
          contextKind: context.kind,
          variationId: targetVar?._id,
          values: [context.key],
        };

    requestReviewAndSave({
      title: isClear ? 'Remove individual context override' : 'Set individual context override',
      subtitle: `${context.kind}:${context.key} on flag ${flag.key}`,
      projectName: activeProject.name,
      environment: activeEnvironment,
      changesSummary: [
        isClear
          ? `Remove explicit target override for "${context.key}" on "${flag.name}"`
          : `Always serve ${getVariationLabel(targetVar, variationIdx as number)} to "${context.key}" on "${flag.name}"`,
      ],
      patchPreview: { environmentKey: activeEnvironment.key, instructions: [instruction] },
      requireComment: activeEnvironment.requireComments,
      confirmLabel: isClear ? 'Remove override' : 'Apply override',
      onConfirm: async (comment) => {
        await client.semanticPatchFlag(
          activeProject.key,
          flag.key,
          activeEnvironment.key,
          [instruction],
          comment
        );
        bumpDataVersion();
        pushToast({
          type: 'success',
          title: isClear ? 'Override removed' : 'Context override saved',
          description: `${flag.name} · ${context.key}`,
        });
      },
    });
  };

  const handleAddSandboxContext = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !activeEnvironment) return;
    setAddErr(null);
    if (!ctxKey.trim()) {
      setAddErr('Context key is required.');
      return;
    }
    let parsedAttrs: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(ctxAttrs);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setAddErr('Attributes must be a JSON object (for example, {"plan": "enterprise"}).');
        return;
      }
      parsedAttrs = parsed as Record<string, unknown>;
    } catch {
      setAddErr('Attributes must be valid JSON.');
      return;
    }
    const created = await client.createSandboxContext(activeProject.key, activeEnvironment.key, {
      kind: ctxKind.trim() || 'user',
      key: ctxKey.trim(),
      name: ctxName.trim() || ctxKey.trim(),
      attributes: parsedAttrs,
    });
    setAddOpen(false);
    setCtxKey('');
    setCtxName('');
    bumpDataVersion();
    setSelectedContext(created);
    pushToast({ type: 'success', title: 'Context added', description: `${created.kind}:${created.key}` });
  };

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Contexts
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Inspect evaluated contexts, attributes, and individual flag targeting overrides in{' '}
            <span className="font-medium text-slate-900 dark:text-slate-200">
              {activeEnvironment?.name}
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-shortcut-search="primary"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search key, name, or attribute…"
              aria-label="Search contexts"
              className="w-full pl-9 pr-8 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear context search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd
                title="Press / to search contexts"
                className="hidden sm:inline-flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded pointer-events-none"
              >
                /
              </kbd>
            )}
          </div>

          <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setKindFilter('all')}
              className={`px-2.5 py-1 text-xs font-medium rounded ${
                kindFilter === 'all'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              All
            </button>
            {kinds.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={`px-2.5 py-1 text-xs font-medium rounded capitalize ${
                  kindFilter === k
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {k}
              </button>
            ))}
          </div>

          {mode === 'sandbox' && (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add context
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadData()}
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
            onClick={() => void loadData()}
            className="px-3 py-1 rounded bg-red-600 text-white text-xs font-medium"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Context List */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          {loading ? (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="p-4 space-y-2 animate-pulse">
                  <div className="h-4 w-40 bg-slate-200 dark:bg-slate-800 rounded" />
                  <div className="h-3 w-56 bg-slate-100 dark:bg-slate-800/60 rounded" />
                </div>
              ))}
            </div>
          ) : filteredContexts.length === 0 ? (
            <div className="py-14 px-6 text-center">
              <Users className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <h3 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                No contexts found
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Contexts appear here as your SDKs evaluate feature flags in this environment.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[680px] overflow-y-auto">
              {filteredContexts.map((ctx) => {
                const selected = selectedContext?.id === ctx.id;
                return (
                  <li key={ctx.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedContext(ctx)}
                      className={`w-full p-4 text-left transition-colors ${
                        selected
                          ? 'bg-[#405BFF]/8 dark:bg-[#405BFF]/15'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display font-semibold text-sm text-slate-900 dark:text-white truncate">
                          {ctx.name}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                          {formatRelativeTime(ctx.lastSeen)}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 font-mono">
                        <span className="text-slate-700 dark:text-slate-300">{ctx.kind}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{ctx.key}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Context Detail & Flag Evaluations */}
        <div className="lg:col-span-7 space-y-5">
          {selectedContext ? (
            <>
              <section className="p-5 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display font-bold text-lg text-slate-900 dark:text-white">
                      {selectedContext.name}
                    </h2>
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      kind: {selectedContext.kind} · key: {selectedContext.key} · last seen{' '}
                      {formatRelativeTime(selectedContext.lastSeen)}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Attributes
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-md bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-xs">
                    {Object.entries(selectedContext.attributes).length === 0 ? (
                      <span className="text-slate-500">No custom attributes recorded.</span>
                    ) : (
                      Object.entries(selectedContext.attributes).map(([k, v]) => (
                        <div key={k} className="min-w-0">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                            {k}
                          </div>
                          <div className="text-slate-900 dark:text-slate-100 font-mono truncate">
                            {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </section>

              <section className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                  <h3 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                    Evaluated feature flags ({flags.length})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Live rule evaluation and per-context variation overrides in {activeEnvironment?.name}.
                  </p>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {flags.map((flag) => {
                    const evalRes = sandboxEngine.evaluateFlagForContext(
                      activeProjectKey,
                      activeEnvKey,
                      flag,
                      selectedContext,
                      segments,
                      flags
                    );
                    const cfg = flag.environments?.[activeEnvKey];
                    const allTargets = [
                      ...(cfg?.targets || []),
                      ...(cfg?.contextTargets || []),
                    ];
                    const explicitTarget = allTargets.find(
                      (t) =>
                        (!t.contextKind || t.contextKind === selectedContext.kind) &&
                        Array.isArray(t.values) &&
                        t.values.includes(selectedContext.key)
                    );

                    return (
                      <div
                        key={flag.key}
                        className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveNav('flags');
                              setSelectedFlagKey(flag.key);
                            }}
                            className="font-semibold text-slate-900 dark:text-white hover:text-[#405BFF] dark:hover:text-[#7B91FF] text-left"
                          >
                            {flag.name}
                          </button>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                            <span className="font-mono">{flag.key}</span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                              <span
                                className="w-2 h-2 rounded-xs"
                                style={{ backgroundColor: getVariationColorDot(evalRes.variationIndex) }}
                              />
                              {getVariationLabel(evalRes.variation, evalRes.variationIndex)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{evalRes.reason}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            aria-label={`Override ${flag.name} for ${selectedContext.key}`}
                            value={explicitTarget ? String(explicitTarget.variation) : '__default__'}
                            onChange={(e) => {
                              if (e.target.value === '__default__') {
                                if (explicitTarget)
                                  handleSetOverride(
                                    flag,
                                    selectedContext,
                                    'clear',
                                    explicitTarget.variation
                                  );
                              } else {
                                handleSetOverride(flag, selectedContext, Number(e.target.value));
                              }
                            }}
                            className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200"
                          >
                            <option value="__default__">Use targeting rules</option>
                            {flag.variations.map((v, vIdx) => (
                              <option key={v._id} value={vIdx}>
                                Override: {getVariationLabel(v, vIdx)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          ) : (
            <div className="p-12 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 text-center text-sm text-slate-500">
              Select a context on the left to inspect its attributes and evaluated flags.
            </div>
          )}
        </div>
      </div>

      {/* Add Sandbox Context Modal */}
      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                Add sandbox context
              </h2>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddSandboxContext} className="p-5 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Kind
                  </label>
                  <select
                    value={ctxKind}
                    onChange={(e) => setCtxKind(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="user">user</option>
                    <option value="organization">organization</option>
                    <option value="device">device</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Key
                  </label>
                  <input
                    type="text"
                    required
                    value={ctxKey}
                    onChange={(e) => setCtxKey(e.target.value)}
                    placeholder="usr_jane_doe"
                    className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Display name
                </label>
                <input
                  type="text"
                  value={ctxName}
                  onChange={(e) => setCtxName(e.target.value)}
                  placeholder="Jane Doe"
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Attributes (JSON)
                </label>
                <textarea
                  rows={5}
                  value={ctxAttrs}
                  onChange={(e) => setCtxAttrs(e.target.value)}
                  className="w-full p-2.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
              {addErr && <p className="text-xs text-red-600 dark:text-red-400">{addErr}</p>}
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold"
                >
                  Add context
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
