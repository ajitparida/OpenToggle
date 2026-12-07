import { Plus, Trash2, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { VariationValue } from '../types/featureFlags';
import { slugifyKey } from '../utils/formatters';

interface CreateFlagDrawerProps {
  open: boolean;
  onClose: () => void;
}

type FlagVarType = 'boolean' | 'string' | 'number' | 'json';

interface DraftVarRow {
  id: string;
  rawValue: string;
  name: string;
  description: string;
}

export function CreateFlagDrawer({ open, onClose }: CreateFlagDrawerProps) {
  const { client, activeProject, pushToast, bumpDataVersion, setSelectedFlagKey } = useWorkspace();

  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [temporary, setTemporary] = useState(true);
  const [tagsInput, setTagsInput] = useState('');
  const [varType, setVarType] = useState<FlagVarType>('boolean');
  const [variations, setVariations] = useState<DraftVarRow[]>([
    { id: 'v1', rawValue: 'true', name: 'Enabled', description: '' },
    { id: 'v2', rawValue: 'false', name: 'Disabled', description: '' },
  ]);
  const [onVarIdx, setOnVarIdx] = useState(0);
  const [offVarIdx, setOffVarIdx] = useState(1);
  const [usingEnvironmentId, setUsingEnvironmentId] = useState(true);
  const [usingMobileKey, setUsingMobileKey] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleNameChange = (val: string) => {
    setName(val);
    if (!keyManuallyEdited) {
      setKey(slugifyKey(val));
    }
  };

  const handleVarTypeChange = (next: FlagVarType) => {
    setVarType(next);
    setOnVarIdx(0);
    setOffVarIdx(1);
    if (next === 'boolean') {
      setVariations([
        { id: 'v1', rawValue: 'true', name: 'Enabled', description: '' },
        { id: 'v2', rawValue: 'false', name: 'Disabled', description: '' },
      ]);
    } else if (next === 'string') {
      setVariations([
        { id: 'v1', rawValue: 'variant-a', name: 'Variant A', description: '' },
        { id: 'v2', rawValue: 'variant-b', name: 'Variant B', description: '' },
      ]);
    } else if (next === 'number') {
      setVariations([
        { id: 'v1', rawValue: '10', name: 'Standard (10)', description: '' },
        { id: 'v2', rawValue: '50', name: 'High (50)', description: '' },
      ]);
    } else {
      setVariations([
        { id: 'v1', rawValue: '{"enabled": true, "limit": 25}', name: 'Default Config', description: '' },
        { id: 'v2', rawValue: '{"enabled": false, "limit": 0}', name: 'Fallback Config', description: '' },
      ]);
    }
  };

  const addVariationRow = () => {
    const nextIdx = variations.length + 1;
    const defaultVal =
      varType === 'string'
        ? `variant-${nextIdx}`
        : varType === 'number'
          ? String(nextIdx * 10)
          : '{"enabled": true}';
    setVariations((prev) => [
      ...prev,
      { id: `v_${Date.now()}`, rawValue: defaultVal, name: `Variation ${nextIdx}`, description: '' },
    ]);
  };

  const removeVariationRow = (idx: number) => {
    if (variations.length <= 2) return;
    setVariations((prev) => prev.filter((_, i) => i !== idx));
    if (onVarIdx >= variations.length - 1) setOnVarIdx(0);
    if (offVarIdx >= variations.length - 1) setOffVarIdx(0);
  };

  const resetForm = () => {
    setName('');
    setKey('');
    setKeyManuallyEdited(false);
    setDescription('');
    setTemporary(true);
    setTagsInput('');
    handleVarTypeChange('boolean');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;
    setError(null);

    const trimmedName = name.trim();
    const trimmedKey = key.trim();
    if (!trimmedName || !trimmedKey) {
      setError('Flag name and key are required.');
      return;
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(trimmedKey)) {
      setError('Flag key may only contain letters, numbers, periods, dashes, and underscores.');
      return;
    }

    const parsedVariations: { value: VariationValue; name?: string; description?: string }[] = [];
    for (let i = 0; i < variations.length; i++) {
      const row = variations[i];
      let val: VariationValue;
      if (varType === 'boolean') {
        val = row.rawValue === 'true';
      } else if (varType === 'number') {
        const num = Number(row.rawValue);
        if (Number.isNaN(num)) {
          setError(`Variation ${i + 1} must be a valid number.`);
          return;
        }
        val = num;
      } else if (varType === 'json') {
        try {
          val = JSON.parse(row.rawValue) as VariationValue;
        } catch {
          setError(`Variation ${i + 1} contains invalid JSON syntax.`);
          return;
        }
      } else {
        val = row.rawValue;
      }
      parsedVariations.push({
        value: val,
        name: row.name.trim() || undefined,
        description: row.description.trim() || undefined,
      });
    }

    const tags = tagsInput
      .split(',')
      .map((t) => slugifyKey(t))
      .filter(Boolean);

    setSubmitting(true);
    try {
      const created = await client.createFlag(activeProject.key, {
        name: trimmedName,
        key: trimmedKey,
        description: description.trim(),
        temporary,
        tags,
        variations: parsedVariations,
        defaults: { onVariation: onVarIdx, offVariation: offVarIdx },
        clientSideAvailability: { usingEnvironmentId, usingMobileKey },
      });
      pushToast({
        type: 'success',
        title: 'Feature flag created',
        description: `${created.name} (${created.key})`,
      });
      bumpDataVersion();
      resetForm();
      onClose();
      setSelectedFlagKey(created.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create feature flag.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end bg-slate-950/50 backdrop-blur-[1px] animate-fade-in"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-xl bg-white dark:bg-[#111827] border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-slate-800 max-h-[92vh] sm:max-h-none sm:h-full rounded-t-3xl sm:rounded-none flex flex-col shadow-2xl animate-sheet-up pb-safe sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-3 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
              Create a feature flag
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Project: {activeProject?.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center"
            aria-label="Close drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Name & Key */}
          <div className="space-y-3">
            <div>
              <label htmlFor="flag-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Name
              </label>
              <input
                id="flag-name"
                type="text"
                required
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="e.g., New Checkout Upsell Banner"
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
            </div>

            <div>
              <label htmlFor="flag-key" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Key
              </label>
              <input
                id="flag-key"
                type="text"
                required
                value={key}
                onChange={(e) => {
                  setKeyManuallyEdited(true);
                  setKey(e.target.value);
                }}
                placeholder="new-checkout-upsell-banner"
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Used in your application code to evaluate this flag. Cannot be changed later.
              </p>
            </div>

            <div>
              <label htmlFor="flag-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description
              </label>
              <textarea
                id="flag-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what this flag controls and when it can be retired..."
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
            </div>
          </div>

          {/* Variation Type & Editor */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                Flag variations
              </span>
              <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                {(['boolean', 'string', 'number', 'json'] as FlagVarType[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleVarTypeChange(t)}
                    className={`px-2.5 py-1 text-xs font-medium rounded capitalize transition-colors ${
                      varType === t
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t === 'json' ? 'JSON' : t}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              {variations.map((v, idx) => (
                <div
                  key={v.id}
                  className="p-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-900/40 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 font-mono">
                      Variation {idx + 1}
                    </span>
                    {varType !== 'boolean' && variations.length > 2 && (
                      <button
                        type="button"
                        onClick={() => removeVariationRow(idx)}
                        className="text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                        aria-label="Remove variation"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={v.name}
                      onChange={(e) =>
                        setVariations((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                        )
                      }
                      placeholder="Variation name"
                      className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                    />
                    <input
                      type="text"
                      disabled={varType === 'boolean'}
                      value={v.rawValue}
                      onChange={(e) =>
                        setVariations((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, rawValue: e.target.value } : row))
                        )
                      }
                      placeholder={varType === 'json' ? '{"key": "value"}' : 'Value'}
                      className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:bg-slate-100 dark:disabled:bg-slate-800 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                    />
                  </div>
                </div>
              ))}
            </div>

            {varType !== 'boolean' && (
              <button
                type="button"
                onClick={addVariationRow}
                className="text-xs font-medium text-[#405BFF] dark:text-[#7B91FF] hover:underline inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Add variation
              </button>
            )}

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Default variation when On
                </label>
                <select
                  value={onVarIdx}
                  onChange={(e) => setOnVarIdx(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                >
                  {variations.map((v, i) => (
                    <option key={v.id} value={i}>
                      {v.name || v.rawValue}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Default variation when Off
                </label>
                <select
                  value={offVarIdx}
                  onChange={(e) => setOffVarIdx(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                >
                  {variations.map((v, i) => (
                    <option key={v.id} value={i}>
                      {v.name || v.rawValue}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Lifecycle, Tags & SDK Availability */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div>
              <label htmlFor="flag-tags" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Tags (comma-separated)
              </label>
              <input
                id="flag-tags"
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="checkout, q4-release, experiment"
                className="w-full px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={temporary}
                  onChange={(e) => setTemporary(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#405BFF] focus:ring-[#405BFF]"
                />
                <span>
                  <span className="font-medium text-slate-900 dark:text-white">Temporary flag</span> — Planned for removal after rollout completes.
                </span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={usingEnvironmentId}
                  onChange={(e) => setUsingEnvironmentId(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#405BFF] focus:ring-[#405BFF]"
                />
                <span>Make available to SDKs using Client-side ID (Browser / React)</span>
              </label>
              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={usingMobileKey}
                  onChange={(e) => setUsingMobileKey(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#405BFF] focus:ring-[#405BFF]"
                />
                <span>Make available to SDKs using Mobile key (iOS / Android)</span>
              </label>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] disabled:opacity-50 text-white text-xs font-semibold transition-colors"
            >
              {submitting ? 'Creating flag…' : 'Create flag'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
