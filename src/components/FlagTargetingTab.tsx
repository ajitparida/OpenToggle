import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Copy,
  FlaskConical,
  LayoutList,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { sandboxEngine } from '../services/sandboxEngine';
import type {
  ClauseOperator,
  ContextInstance,
  FeatureFlag,
  FlagEnvironmentConfig,
  Rollout,
  Segment,
  TargetingRule,
} from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import {
  diffFlagEnvironmentConfig,
  formatVariationValue,
  getVariationColorDot,
  getVariationLabel,
  normalizeHexColor,
} from '../utils/formatters';

interface FlagTargetingTabProps {
  flag: FeatureFlag;
  allFlags: FeatureFlag[];
  onFlagUpdated: (updated: FeatureFlag) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const OPERATORS: { value: ClauseOperator; label: string }[] = [
  { value: 'in', label: 'is one of' },
  { value: 'startsWith', label: 'starts with' },
  { value: 'endsWith', label: 'ends with' },
  { value: 'contains', label: 'contains' },
  { value: 'matches', label: 'matches regex' },
  { value: 'segmentMatch', label: 'is in segment' },
  { value: 'lessThan', label: 'less than (<)' },
  { value: 'lessThanOrEqual', label: 'less than or equal (<=)' },
  { value: 'greaterThan', label: 'greater than (>)' },
  { value: 'greaterThanOrEqual', label: 'greater than or equal (>=)' },
  { value: 'semVerEqual', label: 'semVer equal' },
  { value: 'semVerGreaterThan', label: 'semVer greater than' },
  { value: 'semVerLessThan', label: 'semVer less than' },
];

function VariationDiamond({ index }: { index: number }) {
  return (
    <span
      className="w-2.5 h-2.5 rotate-45 rounded-[1.5px] inline-block shrink-0"
      style={{ backgroundColor: getVariationColorDot(index) }}
      aria-hidden="true"
    />
  );
}

function FlowConnector() {
  return <div className="w-px h-5 bg-slate-300 dark:bg-slate-700 mx-auto" aria-hidden="true" />;
}

export function FlagTargetingTab({
  flag,
  allFlags,
  onFlagUpdated,
  onDirtyChange,
}: FlagTargetingTabProps) {
  const {
    mode,
    client,
    activeProject,
    activeEnvironment,
    activeEnvKey,
    pinnedEnvKeys,
    pinnedEnvironments,
    pinEnvironment,
    unpinEnvironment,
    togglePinnedEnvironment,
    setActiveEnvKey,
    setActiveNav,
    requestReviewAndSave,
    pushToast,
    bumpDataVersion,
  } = useWorkspace();

  const originalConfig = useMemo<FlagEnvironmentConfig>(() => {
    const fallbackOffVariation = (flag.variations || []).length > 1 ? 1 : 0;
    const existing = flag.environments?.[activeEnvKey];
    if (existing) {
      const cloned = structuredClone(existing);
      return {
        ...cloned,
        on: Boolean(cloned.on),
        archived: Boolean(cloned.archived),
        lastModified: cloned.lastModified ?? Date.now(),
        version: cloned.version ?? 1,
        targets: Array.isArray(cloned.targets) ? cloned.targets : [],
        contextTargets: Array.isArray(cloned.contextTargets) ? cloned.contextTargets : undefined,
        rules: Array.isArray(cloned.rules) ? cloned.rules : [],
        fallthrough: cloned.fallthrough || { variation: 0 },
        offVariation:
          typeof cloned.offVariation === 'number' ? cloned.offVariation : fallbackOffVariation,
        prerequisites: Array.isArray(cloned.prerequisites) ? cloned.prerequisites : [],
      };
    }
    return {
      on: false,
      archived: Boolean(flag.archived),
      lastModified: Date.now(),
      version: 1,
      targets: [],
      rules: [],
      fallthrough: { variation: 0 },
      offVariation: fallbackOffVariation,
      prerequisites: [],
    };
  }, [flag, activeEnvKey]);

  const [draft, setDraft] = useState<FlagEnvironmentConfig>(originalConfig);
  const [viewMode, setViewMode] = useState<'visual' | 'json'>('visual');
  const [jsonText, setJsonText] = useState<string>('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const { schedule: scheduleCopyReset } = useSafeTimeout();

  // Flow-chart UI toggles
  const [insertMenuOpen, setInsertMenuOpen] = useState(false);
  const [stripEnvPickerOpen, setStripEnvPickerOpen] = useState(false);
  const [stripEnvSearch, setStripEnvSearch] = useState('');
  const [showPrereqSection, setShowPrereqSection] = useState(false);
  const [showTargetsSection, setShowTargetsSection] = useState(false);
  const [prereqCollapsed, setPrereqCollapsed] = useState(false);
  const [targetsCollapsed, setTargetsCollapsed] = useState(false);
  const [defaultRuleCollapsed, setDefaultRuleCollapsed] = useState(false);
  const [editingDefaultRule, setEditingDefaultRule] = useState(false);
  const [collapsedRules, setCollapsedRules] = useState<Record<string, boolean>>({});
  const [allCardsCollapsed, setAllCardsCollapsed] = useState(false);

  const [segments, setSegments] = useState<Segment[]>([]);
  const [contexts, setContexts] = useState<ContextInstance[]>([]);
  const [targetInputs, setTargetInputs] = useState<Record<number, string>>({});
  const [targetKinds, setTargetKinds] = useState<Record<number, string>>({});
  const [showSimulator, setShowSimulator] = useState(false);
  const [selectedContextKey, setSelectedContextKey] = useState<string>('');
  const [customEvalJson, setCustomEvalJson] = useState<string>(
    '{\n  "key": "usr_test_preview",\n  "kind": "user",\n  "name": "Preview User",\n  "email": "preview@acme-commerce.io",\n  "country": "US",\n  "plan": "enterprise"\n}'
  );

  const insertMenuRef = useRef<HTMLDivElement>(null);
  const stripEnvPickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (insertMenuRef.current && !insertMenuRef.current.contains(e.target as Node)) {
        setInsertMenuOpen(false);
      }
      if (stripEnvPickerRef.current && !stripEnvPickerRef.current.contains(e.target as Node)) {
        setStripEnvPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const serializeTargetingJson = (cfg: FlagEnvironmentConfig) =>
    JSON.stringify(
      {
        on: cfg.on,
        offVariation: cfg.offVariation,
        fallthrough: cfg.fallthrough,
        prerequisites: cfg.prerequisites || [],
        targets: cfg.targets || [],
        rules: cfg.rules || [],
      },
      null,
      2
    );

  useEffect(() => {
    const cloned = structuredClone(originalConfig);
    setDraft(cloned);
    setJsonText(serializeTargetingJson(cloned));
    setJsonError(null);
    setShowPrereqSection((cloned.prerequisites || []).length > 0);
    setShowTargetsSection((cloned.targets || []).some((t) => t.values.length > 0));
    setEditingDefaultRule(false);
  }, [originalConfig]);

  useEffect(() => {
    if (!activeProject || !activeEnvKey) return;
    void client
      .listSegments(activeProject.key, activeEnvKey)
      .then(setSegments)
      .catch(() => setSegments([]));
    void client
      .listContexts(activeProject.key, activeEnvKey)
      .then((list) => {
        setContexts(list);
        if (list.length > 0) setSelectedContextKey((prev) => prev || list[0].key);
      })
      .catch(() => setContexts([]));
  }, [client, activeProject, activeEnvKey]);

  const originalSerialized = useMemo(() => JSON.stringify(originalConfig), [originalConfig]);
  const isDirty = useMemo(
    () => originalSerialized !== JSON.stringify(draft),
    [originalSerialized, draft]
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const otherFlags = useMemo(
    () => allFlags.filter((f) => f.key !== flag.key && !f.archived),
    [allFlags, flag.key]
  );

  const rolloutError = useMemo(() => {
    for (let i = 0; i < draft.rules.length; i++) {
      const r = draft.rules[i];
      if (r.rollout) {
        const sum = r.rollout.variations.reduce((acc, v) => acc + v.weight, 0);
        if (sum !== 100000) {
          return `Rule ${i + 1} rollout must total 100% (currently ${(sum / 1000).toFixed(0)}%).`;
        }
      }
    }
    if (draft.fallthrough.rollout) {
      const sum = draft.fallthrough.rollout.variations.reduce((acc, v) => acc + v.weight, 0);
      if (sum !== 100000) {
        return `Default rule rollout must total 100% (currently ${(sum / 1000).toFixed(0)}%).`;
      }
    }
    return null;
  }, [draft]);

  const switchToMode = (nextMode: 'visual' | 'json') => {
    if (nextMode === 'json') {
      setJsonText(serializeTargetingJson(draft));
      setJsonError(null);
    }
    setViewMode(nextMode);
  };

  const handleJsonEdit = (value: string) => {
    setJsonText(value);
    try {
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setJsonError('Targeting JSON must be a JSON object.');
        return;
      }
      const obj = parsed as Record<string, unknown>;
      const varCount = flag.variations.length;
      const isValidVarIdx = (n: unknown): n is number =>
        typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < varCount;

      const isValidRollout = (raw: unknown): raw is Rollout => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
        const r = raw as Record<string, unknown>;
        if (!Array.isArray(r.variations) || r.variations.length === 0) return false;
        return r.variations.every((wv) => {
          if (!wv || typeof wv !== 'object' || Array.isArray(wv)) return false;
          const entry = wv as Record<string, unknown>;
          return (
            isValidVarIdx(entry.variation) &&
            typeof entry.weight === 'number' &&
            Number.isFinite(entry.weight) &&
            entry.weight >= 0 &&
            entry.weight <= 100000
          );
        });
      };

      let nextFallthrough = draft.fallthrough;
      if ('fallthrough' in obj) {
        if (!obj.fallthrough || typeof obj.fallthrough !== 'object' || Array.isArray(obj.fallthrough)) {
          setJsonError('"fallthrough" must be an object with a variation index or rollout.');
          return;
        }
        const ft = obj.fallthrough as Record<string, unknown>;
        const hasVar = 'variation' in ft && ft.variation !== undefined;
        const hasRollout = 'rollout' in ft && ft.rollout !== undefined;
        if (!hasVar && !hasRollout) {
          setJsonError('"fallthrough" must specify either "variation" or "rollout".');
          return;
        }
        if (hasVar && !isValidVarIdx(ft.variation)) {
          setJsonError(`"fallthrough.variation" must be an integer between 0 and ${varCount - 1}.`);
          return;
        }
        if (hasRollout && !isValidRollout(ft.rollout)) {
          setJsonError('"fallthrough.rollout" must include valid weighted variations.');
          return;
        }
        nextFallthrough = obj.fallthrough as FlagEnvironmentConfig['fallthrough'];
      }

      if ('prerequisites' in obj) {
        if (!Array.isArray(obj.prerequisites)) {
          setJsonError('"prerequisites" must be an array.');
          return;
        }
        const prereqsOk = obj.prerequisites.every((p) => {
          if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
          const item = p as Record<string, unknown>;
          return typeof item.key === 'string' && item.key.trim().length > 0 && typeof item.variation === 'number' && Number.isInteger(item.variation) && item.variation >= 0;
        });
        if (!prereqsOk) {
          setJsonError('Each prerequisite must have a non-empty string "key" and non-negative integer "variation".');
          return;
        }
      }

      if ('targets' in obj) {
        if (!Array.isArray(obj.targets)) {
          setJsonError('"targets" must be an array.');
          return;
        }
        const targetsOk = obj.targets.every((t) => {
          if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
          const item = t as Record<string, unknown>;
          return (
            isValidVarIdx(item.variation) &&
            Array.isArray(item.values) &&
            item.values.every((v) => typeof v === 'string')
          );
        });
        if (!targetsOk) {
          setJsonError('Each target must have a valid "variation" index and string array "values".');
          return;
        }
      }

      if ('rules' in obj) {
        if (!Array.isArray(obj.rules)) {
          setJsonError('"rules" must be an array.');
          return;
        }
        const rulesOk = obj.rules.every((r) => {
          if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
          const item = r as Record<string, unknown>;
          if (!Array.isArray(item.clauses)) return false;
          const clausesOk = item.clauses.every((c) => {
            if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
            const cl = c as Record<string, unknown>;
            return (
              typeof cl.attribute === 'string' &&
              typeof cl.op === 'string' &&
              Array.isArray(cl.values)
            );
          });
          if (!clausesOk) return false;
          const hasVar = item.variation !== undefined;
          const hasRollout = item.rollout !== undefined;
          if (hasVar && !isValidVarIdx(item.variation)) return false;
          if (hasRollout && !isValidRollout(item.rollout)) return false;
          return hasVar || hasRollout;
        });
        if (!rulesOk) {
          setJsonError('Each rule must have valid "clauses" and a valid "variation" or "rollout".');
          return;
        }
      }

      setJsonError(null);
      setDraft((prev) => ({
        ...prev,
        on: typeof obj.on === 'boolean' ? obj.on : prev.on,
        offVariation: isValidVarIdx(obj.offVariation) ? obj.offVariation : prev.offVariation,
        fallthrough: nextFallthrough,
        prerequisites: Array.isArray(obj.prerequisites)
          ? (obj.prerequisites as FlagEnvironmentConfig['prerequisites'])
          : prev.prerequisites,
        targets: Array.isArray(obj.targets)
          ? (obj.targets as FlagEnvironmentConfig['targets'])
          : prev.targets,
        rules: Array.isArray(obj.rules) ? (obj.rules as TargetingRule[]) : prev.rules,
      }));
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON syntax');
    }
  };

  const copyTargetingJson = async () => {
    const ok = await copyTextToClipboard(serializeTargetingJson(draft));
    if (!ok) {
      pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
      return;
    }
    setCopiedJson(true);
    pushToast({ type: 'info', title: 'Targeting JSON copied' });
    scheduleCopyReset(() => setCopiedJson(false), 1500);
  };

  const toggleAllCollapsed = () => {
    const next = !allCardsCollapsed;
    setAllCardsCollapsed(next);
    setPrereqCollapsed(next);
    setTargetsCollapsed(next);
    setDefaultRuleCollapsed(next);
    const ruleMap: Record<string, boolean> = {};
    for (const r of draft.rules) ruleMap[r._id] = next;
    setCollapsedRules(ruleMap);
  };

  const handleUndoChanges = () => {
    const reverted = structuredClone(originalConfig);
    setDraft(reverted);
    setJsonText(serializeTargetingJson(reverted));
    setJsonError(null);
  };

  const handleReviewAndSave = () => {
    if (!activeProject || !activeEnvironment || rolloutError || jsonError) return;
    let diffResult: ReturnType<typeof diffFlagEnvironmentConfig>;
    try {
      diffResult = diffFlagEnvironmentConfig(
        flag,
        originalConfig,
        draft,
        mode === 'live',
        allFlags
      );
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Unable to prepare targeting patch',
        description:
          err instanceof Error
            ? err.message
            : 'Could not resolve prerequisite flag variation IDs.',
      });
      return;
    }
    const { changesSummary, instructions } = diffResult;
    if (instructions.length === 0) return;

    requestReviewAndSave({
      title: 'Review and save targeting changes',
      subtitle: `Flag: ${flag.name} (${flag.key})`,
      projectName: activeProject.name,
      environment: activeEnvironment,
      changesSummary,
      patchPreview: {
        environmentKey: activeEnvironment.key,
        instructions,
      },
      requireComment: activeEnvironment.requireComments,
      confirmLabel: 'Save changes',
      onConfirm: async (comment) => {
        const updated = await client.semanticPatchFlag(
          activeProject.key,
          flag.key,
          activeEnvironment.key,
          instructions,
          comment
        );
        onFlagUpdated(updated);
        bumpDataVersion();
        pushToast({
          type: 'success',
          title: 'Targeting saved',
          description: `Updated ${flag.name} in ${activeEnvironment.name}`,
        });
      },
    });
  };

  // --- Prerequisite helpers ---
  const addPrerequisite = () => {
    setShowPrereqSection(true);
    setPrereqCollapsed(false);
    if (otherFlags.length === 0) return;
    const first =
      otherFlags.find((f) => !draft.prerequisites.some((p) => p.key === f.key)) || otherFlags[0];
    setDraft((prev) => ({
      ...prev,
      prerequisites: [...prev.prerequisites, { key: first.key, variation: 0 }],
    }));
  };

  // --- Individual Target helpers ---
  const addIndividualTarget = (varIndex: number) => {
    const raw = (targetInputs[varIndex] || '').trim();
    if (!raw) return;
    const ctxKind = targetKinds[varIndex] || 'user';
    const keysToAdd = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setDraft((prev) => {
      const nextTargets = structuredClone(prev.targets || []);
      for (const t of nextTargets) {
        if ((t.contextKind || 'user') === ctxKind) {
          t.values = t.values.filter((v) => !keysToAdd.includes(v));
        }
      }
      let bucket = nextTargets.find(
        (t) => t.variation === varIndex && (t.contextKind || 'user') === ctxKind
      );
      if (!bucket) {
        bucket = { contextKind: ctxKind, variation: varIndex, values: [] };
        nextTargets.push(bucket);
      }
      bucket.values = Array.from(new Set([...bucket.values, ...keysToAdd]));
      return { ...prev, targets: nextTargets.filter((t) => t.values.length > 0) };
    });

    setTargetInputs((prev) => ({ ...prev, [varIndex]: '' }));
  };

  const removeIndividualTarget = (varIndex: number, ctxKind: string, val: string) => {
    setDraft((prev) => ({
      ...prev,
      targets: prev.targets
        .map((t) =>
          t.variation === varIndex && (t.contextKind || 'user') === ctxKind
            ? { ...t, values: t.values.filter((v) => v !== val) }
            : t
        )
        .filter((t) => t.values.length > 0),
    }));
  };

  // --- Rule helpers ---
  const addRule = () => {
    const newRule: TargetingRule = {
      _id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      description: `Rule ${draft.rules.length + 1}`,
      clauses: [
        {
          _id: `cl_${Date.now()}`,
          contextKind: 'user',
          attribute: 'email',
          op: 'endsWith',
          values: ['@company.io'],
          negate: false,
        },
      ],
      variation: 0,
    };
    setDraft((prev) => ({ ...prev, rules: [...prev.rules, newRule] }));
  };

  const updateRule = (idx: number, updater: (r: TargetingRule) => TargetingRule) => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((r, i) => (i === idx ? updater(r) : r)),
    }));
  };

  const moveRule = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= draft.rules.length) return;
    setDraft((prev) => {
      const next = [...prev.rules];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return { ...prev, rules: next };
    });
  };

  const deleteRule = (idx: number) => {
    setDraft((prev) => ({ ...prev, rules: prev.rules.filter((_, i) => i !== idx) }));
  };

  const makeEqualRollout = (): Rollout => {
    const count = flag.variations.length;
    const base = Math.floor(100000 / count);
    const remainder = 100000 - base * count;
    return {
      bucketBy: 'key',
      contextKind: 'user',
      variations: flag.variations.map((_, i) => ({
        variation: i,
        weight: base + (i === 0 ? remainder : 0),
      })),
    };
  };

  // --- Evaluation preview against draft ---
  const evalPreview = useMemo(() => {
    if (!showSimulator || !activeProject) return null;
    let ctx: ContextInstance | null = null;
    if (selectedContextKey === '__custom__') {
      try {
        const parsed: unknown = JSON.parse(customEvalJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { error: 'Custom context JSON must be an object.' };
        }
        const { key, kind, name, ...rest } = parsed as Record<string, unknown>;
        ctx = {
          id: 'custom_preview',
          key: String(key || 'custom-key'),
          kind: String(kind || 'user'),
          name: String(name || key || 'Custom Context'),
          lastSeen: Date.now(),
          attributes: rest,
        };
      } catch {
        return { error: 'Invalid JSON in custom context editor.' };
      }
    } else {
      ctx = contexts.find((c) => c.key === selectedContextKey) || null;
    }
    if (!ctx) return null;
    const draftFlag: FeatureFlag = {
      ...flag,
      environments: { ...flag.environments, [activeEnvKey]: draft },
    };
    const result = sandboxEngine.evaluateFlagForContext(
      activeProject.key,
      activeEnvKey,
      draftFlag,
      ctx,
      segments,
      allFlags.map((f) => (f.key === flag.key ? draftFlag : f))
    );
    return { result, ctx };
  }, [
    showSimulator,
    selectedContextKey,
    customEvalJson,
    contexts,
    flag,
    draft,
    activeProject,
    activeEnvKey,
    segments,
    allFlags,
  ]);

  const renderRolloutEditor = (rollout: Rollout, onChange: (next: Rollout) => void) => {
    const totalPct = rollout.variations.reduce((acc, wv) => acc + wv.weight, 0) / 1000;
    return (
      <div className="space-y-2.5 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-500 dark:text-slate-400">Bucket by:</span>
            <input
              type="text"
              value={rollout.bucketBy || 'key'}
              onChange={(e) => onChange({ ...rollout, bucketBy: e.target.value })}
              className="w-28 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>
          <span
            className={`font-mono text-xs tabular-nums font-medium ${
              Math.abs(totalPct - 100) < 0.01
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            Total: {totalPct.toFixed(0)}%
          </span>
        </div>

        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
          {rollout.variations.map((wv) => (
            <div
              key={wv.variation}
              style={{
                width: `${Math.max(0, Math.min(100, wv.weight / 1000))}%`,
                backgroundColor: getVariationColorDot(wv.variation),
              }}
              className="h-full transition-all"
            />
          ))}
        </div>

        <div className="space-y-1.5">
          {flag.variations.map((v, vIdx) => {
            const entry = rollout.variations.find((w) => w.variation === vIdx);
            const pct = Math.round((entry?.weight ?? 0) / 1000);
            return (
              <div key={v._id} className="flex items-center gap-3 text-xs">
                <VariationDiamond index={vIdx} />
                <span className="w-36 truncate text-slate-800 dark:text-slate-200">
                  {v.name || formatVariationValue(v.value)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={pct}
                  onChange={(e) => {
                    const nextPct = Math.max(0, Math.min(100, Number(e.target.value)));
                    const updatedVars = flag.variations.map((_, i) => {
                      if (i === vIdx) return { variation: i, weight: nextPct * 1000 };
                      const existing = rollout.variations.find((w) => w.variation === i);
                      return { variation: i, weight: existing?.weight ?? 0 };
                    });
                    if (flag.variations.length === 2) {
                      const other = vIdx === 0 ? 1 : 0;
                      updatedVars[other] = { variation: other, weight: (100 - nextPct) * 1000 };
                    }
                    onChange({ ...rollout, variations: updatedVars });
                  }}
                  className="flex-1 accent-[#405BFF]"
                />
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={pct}
                    onChange={(e) => {
                      const nextPct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                      const updatedVars = flag.variations.map((_, i) => {
                        if (i === vIdx) return { variation: i, weight: nextPct * 1000 };
                        const existing = rollout.variations.find((w) => w.variation === i);
                        return { variation: i, weight: existing?.weight ?? 0 };
                      });
                      onChange({ ...rollout, variations: updatedVars });
                    }}
                    className="w-14 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-right font-mono tabular-nums text-slate-900 dark:text-white"
                  />
                  <span className="text-slate-500">%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Compute summary text for floating dark bottom bar ("On save, will serve ...")
  const onSaveServingInfo = useMemo(() => {
    if (!draft.on) {
      const idx = draft.offVariation;
      const v = flag.variations[idx];
      return {
        colorIndex: idx,
        label: v?.name || formatVariationValue(v?.value ?? false),
      };
    }
    if (draft.fallthrough.rollout) {
      return {
        colorIndex: 0,
        label: 'percentage rollout',
      };
    }
    const idx = draft.fallthrough.variation ?? 0;
    const v = flag.variations[idx];
    return {
      colorIndex: idx,
      label: v?.name || formatVariationValue(v?.value ?? true),
    };
  }, [draft, flag.variations]);

  const totalIndividualTargets = useMemo(
    () => (draft.targets || []).reduce((acc, t) => acc + t.values.length, 0),
    [draft.targets]
  );

  const defaultVarIdx = draft.fallthrough.variation ?? 0;
  const defaultVar = flag.variations[defaultVarIdx];

  return (
    <div className="space-y-5 pb-24">
      {/* Horizontal Environment Strip (Pinned + Active) with Searchable "+" Picker */}
      <div className="relative flex items-center gap-2 flex-wrap pb-1">
        {(() => {
          const visibleEnvs = [...pinnedEnvironments];
          if (activeEnvironment && !visibleEnvs.some((e) => e.key === activeEnvironment.key)) {
            visibleEnvs.push(activeEnvironment);
          }
          return visibleEnvs.map((env) => {
            const isActive = env.key === activeEnvKey;
            const swatch = normalizeHexColor(env.color);
            const envOn = Boolean(flag.environments[env.key]?.on);
            const isPinned = pinnedEnvKeys.includes(env.key);
            return (
              <div
                key={env.key}
                style={isActive ? { borderColor: swatch } : undefined}
                className={`min-w-[148px] pl-3.5 pr-2 py-1.5 rounded-lg border text-xs flex items-center justify-between gap-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-[1.5px] bg-white dark:bg-[#111827] text-slate-900 dark:text-white font-semibold shadow-2xs'
                    : 'border-slate-200/90 dark:border-slate-800 bg-[#F9FAFB] dark:bg-[#111827]/60 text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-[#161C28]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveEnvKey(env.key)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                    style={{ backgroundColor: swatch }}
                  />
                  <span className="truncate">{env.name}</span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      envOn
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {envOn ? 'On' : 'Off'}
                  </span>
                  {isPinned && pinnedEnvKeys.length > 1 && (
                    <button
                      type="button"
                      onClick={() => unpinEnvironment(env.key)}
                      title={`Unpin ${env.name}`}
                      className="p-0.5 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          });
        })()}

        <div className="relative" ref={stripEnvPickerRef}>
          <button
            type="button"
            onClick={() => {
              setStripEnvPickerOpen((v) => !v);
              setStripEnvSearch('');
            }}
            title="Pin or switch environments"
            className={`p-2 rounded-lg border transition-colors shrink-0 ${
              stripEnvPickerOpen
                ? 'border-[#405BFF] bg-[#405BFF] text-white'
                : 'border-slate-200 dark:border-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Plus className="w-4 h-4" />
          </button>

          {stripEnvPickerOpen && (
            <div className="absolute left-0 top-10 z-40 w-72 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs">
              <div className="p-2.5 border-b border-slate-200 dark:border-slate-800">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={stripEnvSearch}
                    onChange={(e) => setStripEnvSearch(e.target.value)}
                    placeholder="Find environment…"
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                  />
                </div>
              </div>
              <div className="max-h-56 overflow-y-auto py-1">
                {(activeProject?.environments || [])
                  .filter(
                    (e) =>
                      !stripEnvSearch.trim() ||
                      e.name.toLowerCase().includes(stripEnvSearch.toLowerCase()) ||
                      e.key.toLowerCase().includes(stripEnvSearch.toLowerCase())
                  )
                  .map((env) => {
                    const isPinned = pinnedEnvKeys.includes(env.key);
                    const isOnlyPinned = isPinned && pinnedEnvKeys.length <= 1;
                    return (
                      <div
                        key={env.key}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            pinEnvironment(env.key);
                            setActiveEnvKey(env.key);
                            setStripEnvPickerOpen(false);
                          }}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                            style={{ backgroundColor: normalizeHexColor(env.color) }}
                          />
                          <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                            {env.name}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={isOnlyPinned}
                          onClick={() => togglePinnedEnvironment(env.key)}
                          className={`px-2 py-0.5 rounded text-[10.5px] font-medium transition-colors ${
                            isPinned
                              ? 'bg-[#405BFF]/10 text-[#405BFF] dark:text-[#8CA0FF]'
                              : 'text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                          } disabled:opacity-40`}
                        >
                          {isPinned ? 'Pinned' : 'Pin'}
                        </button>
                      </div>
                    );
                  })}
              </div>
              <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60">
                <button
                  type="button"
                  onClick={() => {
                    setStripEnvPickerOpen(false);
                    setActiveNav('projects');
                  }}
                  className="text-xs font-medium text-[#405BFF] dark:text-[#8CA0FF] hover:underline"
                >
                  Manage environments
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Targeting Header + Visual | JSON Switcher matching Screenshot 3 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white flex items-center gap-2">
          <span>Targeting configuration for</span>
          {activeEnvironment && (
            <span className="inline-flex items-center gap-1.5">
              <span
                className="w-3 h-3 rounded-full border border-black/15 inline-block"
                style={{ backgroundColor: normalizeHexColor(activeEnvironment.color) }}
              />
              <span>{activeEnvironment.name}</span>
            </span>
          )}
        </h2>

        <div className="flex items-center gap-2">
          {/* Visual | JSON Segmented Toggle */}
          <div
            className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] overflow-hidden"
            role="group"
            aria-label="Targeting editor mode"
          >
            <button
              type="button"
              onClick={() => switchToMode('visual')}
              className={`px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                viewMode === 'visual'
                  ? 'bg-[#405BFF]/10 text-[#3B5BDB] dark:text-[#8CA0FF] ring-1 ring-inset ring-[#405BFF]'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              Visual
            </button>
            <button
              type="button"
              onClick={() => switchToMode('json')}
              className={`px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 border-l border-slate-200 dark:border-slate-700 transition-colors ${
                viewMode === 'json'
                  ? 'bg-[#405BFF]/10 text-[#3B5BDB] dark:text-[#8CA0FF] ring-1 ring-inset ring-[#405BFF]'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              JSON
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowSimulator((s) => !s)}
            title="Test evaluation against a context"
            className={`p-2 rounded-lg border text-xs transition-colors ${
              showSimulator
                ? 'border-[#405BFF] bg-[#405BFF] text-white'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <FlaskConical className="w-3.5 h-3.5" />
          </button>

          {viewMode === 'visual' && (
            <button
              type="button"
              onClick={toggleAllCollapsed}
              title={allCardsCollapsed ? 'Expand all rule cards' : 'Collapse all rule cards'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <ChevronsUpDown className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={copyTargetingJson}
            title="Copy targeting JSON"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {copiedJson ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Inline Flag Evaluation Simulator */}
      {showSimulator && (
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F6F8FA] dark:bg-[#111827] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                Test evaluation against current draft
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Deterministically evaluates unsaved rules, targets, and rollouts.
              </p>
            </div>
            <select
              value={selectedContextKey}
              onChange={(e) => setSelectedContextKey(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
            >
              {contexts.map((c) => (
                <option key={c.id} value={c.key}>
                  {c.kind}: {c.name} ({c.key})
                </option>
              ))}
              <option value="__custom__">Custom context JSON…</option>
            </select>
          </div>

          {selectedContextKey === '__custom__' && (
            <textarea
              rows={4}
              value={customEvalJson}
              onChange={(e) => setCustomEvalJson(e.target.value)}
              className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
            />
          )}

          {evalPreview && 'error' in evalPreview ? (
            <div className="text-xs text-red-600 dark:text-red-400">{evalPreview.error}</div>
          ) : evalPreview && 'result' in evalPreview ? (
            <div className="p-3 rounded-lg bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <VariationDiamond index={evalPreview.result.variationIndex} />
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">
                    Serves: {getVariationLabel(evalPreview.result.variation, evalPreview.result.variationIndex)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Reason: {evalPreview.result.reason}
                  </div>
                </div>
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {evalPreview.ctx.kind}/{evalPreview.ctx.key}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {viewMode === 'json' ? (
        /* JSON Targeting Editor Mode */
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#F6F8FA] dark:bg-[#101620] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              {jsonError ? (
                <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400 font-medium">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {jsonError}
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                  Valid targeting JSON — edits sync directly to draft
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setJsonText(serializeTargetingJson(draft));
                setJsonError(null);
              }}
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Format JSON
            </button>
          </div>
          <textarea
            rows={20}
            value={jsonText}
            onChange={(e) => handleJsonEdit(e.target.value)}
            spellCheck={false}
            className="w-full p-4 rounded-lg bg-[#18181B] text-slate-100 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
          />
        </div>
      ) : (
        /* Visual Flow-Chart Targeting Canvas matching Screenshot 3 */
        <div className="space-y-3">
          <div className="rounded-xl bg-[#F6F8FA] dark:bg-[#101620] border border-slate-200/80 dark:border-slate-800 px-5 py-6">
            {/* Root "All traffic" node */}
            <div className="text-center text-xs font-semibold text-slate-600 dark:text-slate-400 pb-2">
              All traffic
            </div>
            <FlowConnector />

            {/* Master Flag On/Off Card with left blue accent bar (Screenshot 3) */}
            <section
              className={`rounded-xl bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700/80 px-5 py-4 flex flex-wrap items-center justify-between gap-4 shadow-2xs ${
                draft.on
                  ? 'border-l-[3px] border-l-[#405BFF]'
                  : 'border-l-[3px] border-l-slate-300 dark:border-l-slate-600'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2.5 text-sm text-slate-900 dark:text-white">
                <span className="font-medium">Flag is</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.on}
                  aria-label="Toggle flag targeting"
                  onClick={() => setDraft((prev) => ({ ...prev, on: !prev.on }))}
                  className={`relative inline-flex items-center h-6 w-12 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF] ${
                    draft.on ? 'bg-[#058240]' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`text-[10px] font-bold select-none ${
                      draft.on
                        ? 'text-white pl-2 pr-5'
                        : 'text-slate-600 dark:text-slate-300 pl-6 pr-1.5'
                    }`}
                  >
                    {draft.on ? 'On' : 'Off'}
                  </span>
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                      draft.on ? 'translate-x-[26px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
                <span className="text-slate-700 dark:text-slate-300">
                  {draft.on
                    ? 'serving variations based on rules'
                    : 'serving Off variation to all traffic'}
                </span>
              </div>

              {!draft.on ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">Off variation:</span>
                  <select
                    value={draft.offVariation}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, offVariation: Number(e.target.value) }))
                    }
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-white"
                  >
                    {flag.variations.map((v, i) => (
                      <option key={v._id} value={i}>
                        {getVariationLabel(v, i)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={addRule}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add rule
                </button>
              )}
            </section>

            {/* Centered "+" Flow Insert Button matching Screenshot 3 */}
            <FlowConnector />
            <div className="relative flex justify-center" ref={insertMenuRef}>
              <button
                type="button"
                onClick={() => setInsertMenuOpen((v) => !v)}
                title="Add prerequisite, individual targets, or targeting rule"
                className="w-7 h-7 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#161C28] hover:border-[#405BFF] hover:text-[#405BFF] text-slate-600 dark:text-slate-300 flex items-center justify-center shadow-2xs transition-colors"
              >
                <Plus className="w-4 h-4" />
              </button>

              {insertMenuOpen && (
                <div className="absolute top-9 z-30 w-56 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setInsertMenuOpen(false);
                      addRule();
                    }}
                    className="w-full px-3.5 py-2 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                  >
                    Build a custom rule
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInsertMenuOpen(false);
                      setShowTargetsSection(true);
                      setTargetsCollapsed(false);
                    }}
                    className="w-full px-3.5 py-2 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                  >
                    Target individuals
                  </button>
                  {otherFlags.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setInsertMenuOpen(false);
                        addPrerequisite();
                      }}
                      className="w-full px-3.5 py-2 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
                    >
                      Add prerequisite flag
                    </button>
                  )}
                </div>
              )}
            </div>
            <FlowConnector />

            {/* Prerequisites Flow Card */}
            {(showPrereqSection || draft.prerequisites.length > 0) && (
              <>
                <section className="rounded-xl bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700/80 overflow-hidden shadow-2xs">
                  <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setPrereqCollapsed((v) => !v)}
                      className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white"
                    >
                      {prereqCollapsed ? (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                      <span>Prerequisites</span>
                      <span className="text-xs font-mono text-slate-400 tabular-nums">
                        ({draft.prerequisites.length})
                      </span>
                    </button>
                    {otherFlags.length > 0 && (
                      <button
                        type="button"
                        onClick={addPrerequisite}
                        className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    )}
                  </div>

                  {!prereqCollapsed && (
                    <div className="p-4 space-y-2">
                      {draft.prerequisites.length === 0 ? (
                        <p className="text-xs text-slate-500">No prerequisites configured.</p>
                      ) : (
                        draft.prerequisites.map((prereq, idx) => {
                          const targetFlag = otherFlags.find((f) => f.key === prereq.key);
                          return (
                            <div
                              key={`${prereq.key}_${idx}`}
                              className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-xs"
                            >
                              <span className="text-slate-500">Flag</span>
                              <select
                                value={prereq.key}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    prerequisites: prev.prerequisites.map((p, i) =>
                                      i === idx ? { key: e.target.value, variation: 0 } : p
                                    ),
                                  }))
                                }
                                className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                              >
                                {otherFlags.map((f) => (
                                  <option key={f.key} value={f.key}>
                                    {f.name} ({f.key})
                                  </option>
                                ))}
                              </select>
                              <span className="text-slate-500">must serve</span>
                              <select
                                value={prereq.variation}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    prerequisites: prev.prerequisites.map((p, i) =>
                                      i === idx ? { ...p, variation: Number(e.target.value) } : p
                                    ),
                                  }))
                                }
                                className="px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                              >
                                {(targetFlag?.variations || []).map((v, vIdx) => (
                                  <option key={v._id} value={vIdx}>
                                    {getVariationLabel(v, vIdx)}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    prerequisites: prev.prerequisites.filter((_, i) => i !== idx),
                                  }))
                                }
                                className="ml-auto text-slate-400 hover:text-red-600 p-1"
                                aria-label="Remove prerequisite"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </section>
                <FlowConnector />
              </>
            )}

            {/* Individual Targets Flow Card */}
            {(showTargetsSection || totalIndividualTargets > 0) && (
              <>
                <section className="rounded-xl bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700/80 overflow-hidden shadow-2xs">
                  <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setTargetsCollapsed((v) => !v)}
                      className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white"
                    >
                      {targetsCollapsed ? (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                      <span>Individual targets</span>
                      <span className="text-xs font-mono text-slate-400 tabular-nums">
                        ({totalIndividualTargets})
                      </span>
                    </button>
                  </div>

                  {!targetsCollapsed && (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {flag.variations.map((v, vIdx) => {
                        const matchingTargets = (draft.targets || []).filter(
                          (t) => t.variation === vIdx
                        );
                        return (
                          <div key={v._id} className="p-4 space-y-2.5">
                            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                              <VariationDiamond index={vIdx} />
                              <span>{getVariationLabel(v, vIdx)}</span>
                            </div>

                            {matchingTargets.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {matchingTargets.flatMap((t) =>
                                  t.values.map((val) => (
                                    <span
                                      key={`${t.contextKind || 'user'}:${val}`}
                                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-xs font-mono text-slate-800 dark:text-slate-200"
                                    >
                                      <span className="text-[10px] text-slate-500">
                                        {t.contextKind || 'user'}:
                                      </span>
                                      <span>{val}</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          removeIndividualTarget(vIdx, t.contextKind || 'user', val)
                                        }
                                        className="text-slate-400 hover:text-red-600"
                                        aria-label={`Remove ${val}`}
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    </span>
                                  ))
                                )}
                              </div>
                            )}

                            <div className="flex items-center gap-2">
                              <select
                                value={targetKinds[vIdx] || 'user'}
                                onChange={(e) =>
                                  setTargetKinds((prev) => ({ ...prev, [vIdx]: e.target.value }))
                                }
                                aria-label="Context kind"
                                className="px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-200"
                              >
                                <option value="user">user</option>
                                <option value="organization">organization</option>
                                <option value="device">device</option>
                              </select>
                              <input
                                type="text"
                                value={targetInputs[vIdx] || ''}
                                onChange={(e) =>
                                  setTargetInputs((prev) => ({ ...prev, [vIdx]: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    addIndividualTarget(vIdx);
                                  }
                                }}
                                placeholder="Add context keys (comma-separated)…"
                                className="flex-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                              />
                              <button
                                type="button"
                                onClick={() => addIndividualTarget(vIdx)}
                                className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                              >
                                Add
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
                <FlowConnector />
              </>
            )}

            {/* Custom Targeting Rule Flow Cards */}
            {draft.rules.map((rule, rIdx) => {
              const ruleKey = rule._id || `rule-${rIdx}`;
              const isRollout = Boolean(rule.rollout);
              const isCollapsed = Boolean(collapsedRules[ruleKey]);
              return (
                <div key={ruleKey}>
                  <section className="rounded-xl bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700/80 overflow-hidden shadow-2xs">
                    <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedRules((prev) => ({ ...prev, [ruleKey]: !prev[ruleKey] }))
                          }
                          className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                        <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums shrink-0">
                          Rule {rIdx + 1}
                        </span>
                        <input
                          type="text"
                          value={rule.description || ''}
                          onChange={(e) =>
                            updateRule(rIdx, (r) => ({ ...r, description: e.target.value }))
                          }
                          placeholder="Name this rule…"
                          className="flex-1 max-w-sm px-2 py-1 rounded border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-slate-300 dark:focus:border-slate-600 bg-transparent text-sm font-semibold text-slate-900 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={rIdx === 0}
                          onClick={() => moveRule(rIdx, -1)}
                          className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30"
                          aria-label="Move rule up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={rIdx === draft.rules.length - 1}
                          onClick={() => moveRule(rIdx, 1)}
                          className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30"
                          aria-label="Move rule down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteRule(rIdx)}
                          className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                          aria-label="Delete rule"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {!isCollapsed && (
                      <div className="p-4 space-y-3">
                        {/* Clauses */}
                        <div className="space-y-2">
                          {rule.clauses.map((clause, cIdx) => {
                            const isSegment = clause.op === 'segmentMatch';
                            return (
                              <div
                                key={clause._id || cIdx}
                                className="flex flex-wrap items-center gap-2 text-xs"
                              >
                                <span className="w-8 font-mono text-[11px] font-semibold text-slate-400">
                                  {cIdx === 0 ? 'IF' : 'AND'}
                                </span>

                                {!isSegment && (
                                  <>
                                    <select
                                      value={clause.contextKind || 'user'}
                                      onChange={(e) =>
                                        updateRule(rIdx, (r) => ({
                                          ...r,
                                          clauses: r.clauses.map((c, i) =>
                                            i === cIdx ? { ...c, contextKind: e.target.value } : c
                                          ),
                                        }))
                                      }
                                      className="px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                                    >
                                      <option value="user">user</option>
                                      <option value="organization">organization</option>
                                      <option value="device">device</option>
                                    </select>
                                    <input
                                      type="text"
                                      value={clause.attribute}
                                      onChange={(e) =>
                                        updateRule(rIdx, (r) => ({
                                          ...r,
                                          clauses: r.clauses.map((c, i) =>
                                            i === cIdx ? { ...c, attribute: e.target.value } : c
                                          ),
                                        }))
                                      }
                                      placeholder="attribute"
                                      className="w-32 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-slate-900 dark:text-white"
                                    />
                                  </>
                                )}

                                <select
                                  value={clause.op}
                                  onChange={(e) => {
                                    const nextOp = e.target.value as ClauseOperator;
                                    updateRule(rIdx, (r) => ({
                                      ...r,
                                      clauses: r.clauses.map((c, i) =>
                                        i === cIdx
                                          ? {
                                              ...c,
                                              op: nextOp,
                                              attribute:
                                                nextOp === 'segmentMatch'
                                                  ? 'segmentMatch'
                                                  : c.attribute === 'segmentMatch'
                                                    ? 'email'
                                                    : c.attribute,
                                              values:
                                                nextOp === 'segmentMatch'
                                                  ? segments[0]
                                                    ? [segments[0].key]
                                                    : []
                                                  : c.values,
                                            }
                                          : c
                                      ),
                                    }));
                                  }}
                                  className="px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
                                >
                                  {OPERATORS.map((op) => (
                                    <option key={op.value} value={op.value}>
                                      {op.label}
                                    </option>
                                  ))}
                                </select>

                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRule(rIdx, (r) => ({
                                      ...r,
                                      clauses: r.clauses.map((c, i) =>
                                        i === cIdx ? { ...c, negate: !c.negate } : c
                                      ),
                                    }))
                                  }
                                  className={`px-2 py-1.5 rounded-md border text-[11px] font-mono ${
                                    clause.negate
                                      ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-semibold'
                                      : 'border-slate-200 dark:border-slate-700 text-slate-500'
                                  }`}
                                >
                                  {clause.negate ? 'NOT' : 'IS'}
                                </button>

                                {isSegment ? (
                                  <select
                                    value={String(clause.values[0] || '')}
                                    onChange={(e) =>
                                      updateRule(rIdx, (r) => ({
                                        ...r,
                                        clauses: r.clauses.map((c, i) =>
                                          i === cIdx
                                            ? { ...c, values: e.target.value ? [e.target.value] : [] }
                                            : c
                                        ),
                                      }))
                                    }
                                    className="flex-1 min-w-[150px] px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-slate-900 dark:text-white"
                                  >
                                    {segments.length === 0 && <option value="">No segments in env</option>}
                                    {segments.map((seg) => (
                                      <option key={seg.key} value={seg.key}>
                                        {seg.name} ({seg.key})
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    type="text"
                                    value={clause.values.join(', ')}
                                    onChange={(e) => {
                                      const vals = e.target.value
                                        .split(',')
                                        .map((s) => s.trim())
                                        .filter((s) => s.length > 0);
                                      updateRule(rIdx, (r) => ({
                                        ...r,
                                        clauses: r.clauses.map((c, i) =>
                                          i === cIdx ? { ...c, values: vals } : c
                                        ),
                                      }));
                                    }}
                                    placeholder="values (comma-separated)"
                                    className="flex-1 min-w-[150px] px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-slate-900 dark:text-white"
                                  />
                                )}

                                {rule.clauses.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateRule(rIdx, (r) => ({
                                        ...r,
                                        clauses: r.clauses.filter((_, i) => i !== cIdx),
                                      }))
                                    }
                                    className="text-slate-400 hover:text-red-600 p-1"
                                    aria-label="Remove condition"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })}

                          <button
                            type="button"
                            onClick={() =>
                              updateRule(rIdx, (r) => ({
                                ...r,
                                clauses: [
                                  ...r.clauses,
                                  {
                                    _id: `cl_${Date.now()}`,
                                    contextKind: 'user',
                                    attribute: 'country',
                                    op: 'in',
                                    values: ['US'],
                                    negate: false,
                                  },
                                ],
                              }))
                            }
                            className="text-xs font-medium text-[#405BFF] dark:text-[#8CA0FF] hover:underline inline-flex items-center gap-1 pt-0.5"
                          >
                            <Plus className="w-3 h-3" />
                            Add condition
                          </button>
                        </div>

                        {/* Rule Serve Action */}
                        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                          <div className="flex flex-wrap items-center gap-2.5 text-xs">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              Serve
                            </span>
                            <select
                              value={isRollout ? '__rollout__' : String(rule.variation ?? 0)}
                              onChange={(e) => {
                                if (e.target.value === '__rollout__') {
                                  updateRule(rIdx, (r) => ({
                                    ...r,
                                    variation: undefined,
                                    rollout: makeEqualRollout(),
                                  }));
                                } else {
                                  updateRule(rIdx, (r) => ({
                                    ...r,
                                    variation: Number(e.target.value),
                                    rollout: undefined,
                                  }));
                                }
                              }}
                              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-white"
                            >
                              {flag.variations.map((v, vIdx) => (
                                <option key={v._id} value={String(vIdx)}>
                                  {getVariationLabel(v, vIdx)}
                                </option>
                              ))}
                              <option value="__rollout__">a percentage rollout</option>
                            </select>
                          </div>

                          {rule.rollout &&
                            renderRolloutEditor(rule.rollout, (nextRollout) =>
                              updateRule(rIdx, (r) => ({ ...r, rollout: nextRollout }))
                            )}
                        </div>
                      </div>
                    )}
                  </section>
                  <FlowConnector />
                </div>
              );
            })}

            {/* Default Rule Card matching Screenshot 3 */}
            <section className="rounded-xl bg-white dark:bg-[#161C28] border border-slate-200 dark:border-slate-700/80 overflow-hidden shadow-2xs">
              <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setDefaultRuleCollapsed((v) => !v)}
                  className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white"
                >
                  {defaultRuleCollapsed ? (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  )}
                  <span>Default rule</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDefaultRuleCollapsed(false);
                    setEditingDefaultRule((v) => !v);
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <Pencil className="w-3 h-3" />
                  <span>{editingDefaultRule ? 'Done' : 'Edit'}</span>
                </button>
              </div>

              {!defaultRuleCollapsed && (
                <div className="p-4 space-y-3">
                  {!editingDefaultRule ? (
                    /* Clean Serve Summary */
                    <div className="flex flex-wrap items-center gap-3 text-sm">
                      <span className="font-medium text-slate-600 dark:text-slate-400">Serve</span>
                      {draft.fallthrough.rollout ? (
                        <div className="flex-1 min-w-[200px] space-y-1.5">
                          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
                            {draft.fallthrough.rollout.variations.map((wv) => (
                              <div
                                key={wv.variation}
                                style={{
                                  width: `${Math.max(0, Math.min(100, wv.weight / 1000))}%`,
                                  backgroundColor: getVariationColorDot(wv.variation),
                                }}
                                className="h-full"
                              />
                            ))}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                            {draft.fallthrough.rollout.variations.map((wv) => (
                              <span key={wv.variation} className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                                <VariationDiamond index={wv.variation} />
                                <span>
                                  {Math.round(wv.weight / 1000)}%{' '}
                                  {flag.variations[wv.variation]?.name ||
                                    formatVariationValue(flag.variations[wv.variation]?.value ?? false)}
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-2 font-medium text-slate-900 dark:text-white">
                          <VariationDiamond index={defaultVarIdx} />
                          <span>
                            {defaultVar?.name || formatVariationValue(defaultVar?.value ?? true)}
                          </span>
                        </span>
                      )}
                    </div>
                  ) : (
                    /* Editable Default Rule */
                    <div className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-semibold text-slate-700 dark:text-slate-300">
                          Serve
                        </span>
                        <select
                          value={
                            draft.fallthrough.rollout
                              ? '__rollout__'
                              : String(draft.fallthrough.variation ?? 0)
                          }
                          onChange={(e) => {
                            if (e.target.value === '__rollout__') {
                              setDraft((prev) => ({
                                ...prev,
                                fallthrough: { rollout: makeEqualRollout() },
                              }));
                            } else {
                              setDraft((prev) => ({
                                ...prev,
                                fallthrough: { variation: Number(e.target.value) },
                              }));
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-white"
                        >
                          {flag.variations.map((v, vIdx) => (
                            <option key={v._id} value={String(vIdx)}>
                              {getVariationLabel(v, vIdx)}
                            </option>
                          ))}
                          <option value="__rollout__">a percentage rollout</option>
                        </select>
                      </div>

                      {draft.fallthrough.rollout &&
                        renderRolloutEditor(draft.fallthrough.rollout, (nextRollout) =>
                          setDraft((prev) => ({
                            ...prev,
                            fallthrough: { rollout: nextRollout },
                          }))
                        )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            If the flag provider is unreachable, SDKs will serve the default defined in your code.
          </p>
        </div>
      )}

      {/* Floating Dark Bottom Review & Save Action Pill */}
      {isDirty && (
        <div className="sticky bottom-[68px] lg:bottom-5 z-30 flex justify-center pointer-events-none pt-2">
          <div className="pointer-events-auto bg-[#18181B] dark:bg-[#1E2430] text-white rounded-2xl lg:rounded-xl px-4 py-2.5 shadow-2xl border border-slate-700/80 flex flex-wrap items-center justify-between gap-3 lg:gap-4 w-full sm:w-auto">
            <div className="flex items-center gap-2 text-xs">
              {rolloutError || jsonError ? (
                <span className="text-amber-300 font-medium flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  {rolloutError || jsonError}
                </span>
              ) : (
                <>
                  <VariationDiamond index={onSaveServingInfo.colorIndex} />
                  <span className="text-slate-100 font-medium">
                    On save, will serve <strong className="font-semibold">{onSaveServingInfo.label}</strong>
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleUndoChanges}
                className="px-3 py-1.5 rounded-lg border border-slate-600 hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors"
              >
                Undo changes
              </button>
              <button
                type="button"
                disabled={Boolean(rolloutError || jsonError)}
                onClick={handleReviewAndSave}
                className="px-3.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-900 text-xs font-semibold transition-colors"
              >
                Review and save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
