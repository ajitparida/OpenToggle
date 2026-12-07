import { Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { FeatureFlag, SemanticPatchInstruction, VariationValue } from '../types/featureFlags';
import { getVariationColorDot } from '../utils/formatters';

interface FlagVariationsTabProps {
  flag: FeatureFlag;
  onFlagUpdated: (updated: FeatureFlag) => void;
}

interface EditableVariation {
  _id: string;
  isNew?: boolean;
  name: string;
  description: string;
  rawValue: string;
}

function serializeValue(val: VariationValue): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  return JSON.stringify(val, null, 2);
}

export function FlagVariationsTab({ flag, onFlagUpdated }: FlagVariationsTabProps) {
  const { client, activeProject, requestReviewAndSave, pushToast, bumpDataVersion } = useWorkspace();

  const sampleType = typeof flag.variations[0]?.value;
  const isBoolean = flag.kind === 'boolean' || sampleType === 'boolean';
  const isNumber = !isBoolean && sampleType === 'number';
  const isJson = !isBoolean && !isNumber && sampleType === 'object';

  const toRows = (f: FeatureFlag): EditableVariation[] =>
    f.variations.map((v) => ({
      _id: v._id,
      name: v.name || '',
      description: v.description || '',
      rawValue: serializeValue(v.value),
    }));

  const [rows, setRows] = useState<EditableVariation[]>(() => toRows(flag));
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(toRows(flag));
    setRemovedIds([]);
    setError(null);
  }, [flag]);

  const isDirty =
    removedIds.length > 0 ||
    rows.length !== flag.variations.length ||
    rows.some((row, idx) => {
      const orig = flag.variations[idx];
      if (!orig || row.isNew) return true;
      return (
        row.name !== (orig.name || '') ||
        row.description !== (orig.description || '') ||
        row.rawValue !== serializeValue(orig.value)
      );
    });

  const addVariation = () => {
    const nextNum = rows.length + 1;
    setRows((prev) => [
      ...prev,
      {
        _id: `new_${Date.now()}`,
        isNew: true,
        name: `Variation ${nextNum}`,
        description: '',
        rawValue: isNumber ? String(nextNum * 10) : isJson ? '{"enabled": true}' : `variation-${nextNum}`,
      },
    ]);
  };

  const removeRow = (row: EditableVariation) => {
    if (rows.length <= 2) return;
    setRows((prev) => prev.filter((r) => r._id !== row._id));
    if (!row.isNew) {
      setRemovedIds((prev) => [...prev, row._id]);
    }
  };

  const handleSave = () => {
    if (!activeProject) return;
    setError(null);

    const instructions: SemanticPatchInstruction[] = [];
    const summary: string[] = [];

    for (const delId of removedIds) {
      const orig = flag.variations.find((v) => v._id === delId);
      instructions.push({ kind: 'removeVariation', variationId: delId });
      summary.push(`Remove variation "${orig?.name || delId}"`);
    }

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      let parsed: VariationValue;
      if (isBoolean) {
        parsed = row.rawValue === 'true';
      } else if (isNumber) {
        const n = Number(row.rawValue);
        if (Number.isNaN(n)) {
          setError(`Variation ${i + 1} must be a valid number.`);
          return;
        }
        parsed = n;
      } else if (isJson) {
        try {
          parsed = JSON.parse(row.rawValue) as VariationValue;
        } catch {
          setError(`Variation ${i + 1} contains invalid JSON.`);
          return;
        }
      } else {
        parsed = row.rawValue;
      }

      if (row.isNew) {
        instructions.push({
          kind: 'addVariation',
          value: parsed,
          name: row.name.trim() || undefined,
          description: row.description.trim() || undefined,
        });
        summary.push(`Add variation "${row.name.trim() || row.rawValue}"`);
      } else {
        const orig = flag.variations.find((v) => v._id === row._id);
        if (
          orig &&
          (row.name !== (orig.name || '') ||
            row.description !== (orig.description || '') ||
            row.rawValue !== serializeValue(orig.value))
        ) {
          instructions.push({
            kind: 'updateVariation',
            variationId: row._id,
            value: parsed,
            name: row.name.trim(),
            description: row.description.trim(),
          });
          summary.push(`Update variation "${row.name.trim() || row.rawValue}"`);
        }
      }
    }

    if (instructions.length === 0) return;

    requestReviewAndSave({
      title: 'Save variation changes',
      subtitle: `Flag: ${flag.name} (${flag.key}) · Applies across all environments`,
      projectName: activeProject.name,
      changesSummary: summary,
      patchPreview: { instructions },
      confirmLabel: 'Save variations',
      onConfirm: async (comment) => {
        const updated = await client.semanticPatchFlag(
          activeProject.key,
          flag.key,
          undefined,
          instructions,
          comment
        );
        onFlagUpdated(updated);
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Variations updated', description: flag.name });
      },
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
            Variations
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Variations are shared across every environment in {activeProject?.name}.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!isBoolean && (
            <button
              type="button"
              onClick={addVariation}
              className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add variation
            </button>
          )}
          {isDirty && (
            <button
              type="button"
              onClick={handleSave}
              className="px-3.5 py-1.5 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              Save variations
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="space-y-3">
        {rows.map((row, idx) => (
          <div
            key={row._id}
            className="p-4 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-xs"
                  style={{ backgroundColor: getVariationColorDot(idx) }}
                />
                <span className="text-xs font-semibold font-mono text-slate-700 dark:text-slate-300">
                  Variation {idx + 1}
                </span>
                {!row.isNew && (
                  <span className="text-[11px] font-mono text-slate-400">· {row._id}</span>
                )}
              </div>
              {!isBoolean && rows.length > 2 && (
                <button
                  type="button"
                  onClick={() => removeRow(row)}
                  className="p-1.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                  aria-label="Remove variation"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Name
                </label>
                <input
                  type="text"
                  value={row.name}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r._id === row._id ? { ...r, name: e.target.value } : r))
                    )
                  }
                  placeholder="Optional display name"
                  className="w-full px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Description
                </label>
                <input
                  type="text"
                  value={row.description}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) =>
                        r._id === row._id ? { ...r, description: e.target.value } : r
                      )
                    )
                  }
                  placeholder="Optional notes about this variation"
                  className="w-full px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Value ({isBoolean ? 'Boolean' : isNumber ? 'Number' : isJson ? 'JSON' : 'String'})
              </label>
              {isJson ? (
                <textarea
                  rows={3}
                  value={row.rawValue}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r._id === row._id ? { ...r, rawValue: e.target.value } : r))
                    )
                  }
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              ) : (
                <input
                  type="text"
                  disabled={isBoolean}
                  value={row.rawValue}
                  onChange={(e) =>
                    setRows((prev) =>
                      prev.map((r) => (r._id === row._id ? { ...r, rawValue: e.target.value } : r))
                    )
                  }
                  className="w-full px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:bg-slate-100 dark:disabled:bg-slate-800 font-mono text-xs text-slate-900 dark:text-white"
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
