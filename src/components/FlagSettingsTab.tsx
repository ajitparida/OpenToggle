import { Archive, ArchiveRestore, Check, Copy, Save, Trash2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { FeatureFlag, JsonPatchOp } from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import { slugifyKey } from '../utils/formatters';

interface FlagSettingsTabProps {
  flag: FeatureFlag;
  onFlagUpdated: (updated: FeatureFlag) => void;
  onFlagDeleted: () => void;
}

export function FlagSettingsTab({ flag, onFlagUpdated, onFlagDeleted }: FlagSettingsTabProps) {
  const {
    client,
    providerConfig,
    activeProject,
    activeEnvironment,
    requestReviewAndSave,
    pushToast,
    bumpDataVersion,
  } = useWorkspace();

  const [name, setName] = useState(flag.name);
  const [description, setDescription] = useState(flag.description || '');
  const [tagsText, setTagsText] = useState((flag.tags || []).join(', '));
  const [temporary, setTemporary] = useState(flag.temporary);
  const [usingEnvironmentId, setUsingEnvironmentId] = useState(
    Boolean(flag.clientSideAvailability?.usingEnvironmentId ?? flag.includeInSnippet)
  );
  const [usingMobileKey, setUsingMobileKey] = useState(
    Boolean(flag.clientSideAvailability?.usingMobileKey)
  );
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const { schedule: scheduleCopyReset } = useSafeTimeout();
  const [snippetTab, setSnippetTab] = useState<'react' | 'node' | 'curl'>('react');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  useEffect(() => {
    setName(flag.name);
    setDescription(flag.description || '');
    setTagsText((flag.tags || []).join(', '));
    setTemporary(flag.temporary);
    setUsingEnvironmentId(
      Boolean(flag.clientSideAvailability?.usingEnvironmentId ?? flag.includeInSnippet)
    );
    setUsingMobileKey(Boolean(flag.clientSideAvailability?.usingMobileKey));
  }, [flag]);

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;

    const tags = tagsText
      .split(',')
      .map((t) => slugifyKey(t))
      .filter(Boolean);

    const patch: JsonPatchOp[] = [];
    const summary: string[] = [];

    if (name.trim() !== flag.name) {
      patch.push({ op: 'replace', path: '/name', value: name.trim() });
      summary.push(`Rename flag to "${name.trim()}"`);
    }
    if (description.trim() !== (flag.description || '')) {
      patch.push({ op: 'replace', path: '/description', value: description.trim() });
      summary.push('Update description');
    }
    if (temporary !== flag.temporary) {
      patch.push({ op: 'replace', path: '/temporary', value: temporary });
      summary.push(`Mark flag as ${temporary ? 'temporary' : 'permanent'}`);
    }
    if (JSON.stringify(tags) !== JSON.stringify(flag.tags || [])) {
      patch.push({ op: 'replace', path: '/tags', value: tags });
      summary.push(`Set tags to [${tags.join(', ')}]`);
    }
    if (
      usingEnvironmentId !== Boolean(flag.clientSideAvailability?.usingEnvironmentId ?? flag.includeInSnippet) ||
      usingMobileKey !== Boolean(flag.clientSideAvailability?.usingMobileKey)
    ) {
      patch.push({
        op: 'replace',
        path: '/clientSideAvailability',
        value: { usingEnvironmentId, usingMobileKey },
      });
      summary.push('Update client-side SDK availability');
    }

    if (patch.length === 0) {
      pushToast({ type: 'info', title: 'No changes to save' });
      return;
    }

    requestReviewAndSave({
      title: 'Save flag settings',
      subtitle: `${flag.name} (${flag.key})`,
      projectName: activeProject.name,
      changesSummary: summary,
      patchPreview: patch,
      confirmLabel: 'Save settings',
      onConfirm: async (comment) => {
        const updated = await client.jsonPatchFlag(activeProject.key, flag.key, patch, comment);
        onFlagUpdated(updated);
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Settings saved', description: updated.name });
      },
    });
  };

  const handleArchiveToggle = () => {
    if (!activeProject) return;
    const nextArchived = !flag.archived;
    requestReviewAndSave({
      title: nextArchived ? 'Archive feature flag' : 'Restore feature flag',
      subtitle: `${flag.name} (${flag.key})`,
      projectName: activeProject.name,
      changesSummary: [nextArchived ? 'Archive flag across all environments' : 'Restore flag from archive'],
      patchPreview: [{ op: 'replace', path: '/archived', value: nextArchived }],
      confirmLabel: nextArchived ? 'Archive flag' : 'Restore flag',
      onConfirm: async (comment) => {
        const updated = await client.jsonPatchFlag(
          activeProject.key,
          flag.key,
          [{ op: 'replace', path: '/archived', value: nextArchived }],
          comment
        );
        onFlagUpdated(updated);
        bumpDataVersion();
        pushToast({
          type: 'success',
          title: nextArchived ? 'Flag archived' : 'Flag restored',
          description: flag.name,
        });
      },
    });
  };

  const handlePermanentDelete = async () => {
    if (!activeProject || deleteConfirm !== flag.key) return;
    setDeleting(true);
    try {
      await client.deleteFlag(activeProject.key, flag.key);
      pushToast({ type: 'success', title: 'Flag deleted', description: flag.key });
      bumpDataVersion();
      onFlagDeleted();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Unable to delete flag.',
      });
    } finally {
      setDeleting(false);
    }
  };

  const defaultVal = JSON.stringify(flag.variations[flag.variations.length - 1]?.value ?? false);
  const apiBase = providerConfig.apiBaseUrl || 'https://api.example.com';
  const apiPrefix = providerConfig.apiPathPrefix || '/api/v2';
  const authValuePreview =
    providerConfig.authScheme === 'raw'
      ? 'YOUR_API_KEY'
      : `${providerConfig.authScheme} YOUR_API_KEY`;
  const curlVersionHeader =
    providerConfig.apiVersionHeader && providerConfig.apiVersionValue
      ? `\n  -H '${providerConfig.apiVersionHeader}: ${providerConfig.apiVersionValue}' \\`
      : '';
  const curlContentType =
    providerConfig.providerId === 'rest-v2'
      ? 'application/json; domain-model=launchdarkly.semanticpatch'
      : 'application/json';
  const codeSnippets: Record<'react' | 'node' | 'curl', string> = {
    react: `import { useFlag } from '@openfeature/react-sdk';

export function FeatureComponent() {
  const { value } = useFlag('${flag.key}', ${defaultVal});
  return value ? <NewExperience /> : <LegacyExperience />;
}`,
    node: `const value = await flagClient.getObjectValue(
  '${flag.key}',
  ${defaultVal},
  { targetingKey: user.id, kind: 'user', email: user.email }
);`,
    curl: `curl -X PATCH '${apiBase}${apiPrefix}/flags/${activeProject?.key || 'default'}/${flag.key}' \\
  -H '${providerConfig.authHeaderName}: ${authValuePreview}' \\${curlVersionHeader}
  -H 'Content-Type: ${curlContentType}' \\
  -d '{
    "environmentKey": "${activeEnvironment?.key || 'production'}",
    "comment": "Toggle flag via REST API",
    "instructions": [{ "kind": "turnFlagOn" }]
  }'`,
  };

  const copySnippet = () => {
    void copyTextToClipboard(codeSnippets[snippetTab]).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedSnippet(true);
      scheduleCopyReset(() => setCopiedSnippet(false), 1500);
    });
  };

  return (
    <div className="space-y-6 max-w-3xl">
      {/* General Settings Form */}
      <form
        onSubmit={handleSaveSettings}
        className="p-5 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-4"
      >
        <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
          General settings
        </h2>

        <div className="space-y-3">
          <div>
            <label htmlFor="settings-flag-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Name
            </label>
            <input
              id="settings-flag-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label htmlFor="settings-flag-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Description
            </label>
            <textarea
              id="settings-flag-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label htmlFor="settings-flag-tags" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Tags (comma-separated)
            </label>
            <input
              id="settings-flag-tags"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
            />
          </div>

          <div className="pt-2 space-y-2">
            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={temporary}
                onChange={(e) => setTemporary(e.target.checked)}
                className="rounded border-slate-300 text-[#405BFF]"
              />
              <span>Temporary flag (intended for cleanup after rollout)</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={usingEnvironmentId}
                onChange={(e) => setUsingEnvironmentId(e.target.checked)}
                className="rounded border-slate-300 text-[#405BFF]"
              />
              <span>SDKs using Client-side ID (Browser / React)</span>
            </label>
            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={usingMobileKey}
                onChange={(e) => setUsingMobileKey(e.target.checked)}
                className="rounded border-slate-300 text-[#405BFF]"
              />
              <span>SDKs using Mobile key (iOS / Android)</span>
            </label>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end">
          <button
            type="submit"
            className="px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            Save settings
          </button>
        </div>
      </form>

      {/* SDK Code Snippets */}
      <section className="p-5 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
            Code references & SDK usage
          </h3>
          <div className="flex items-center gap-2">
            <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              {(['react', 'node', 'curl'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSnippetTab(tab)}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    snippetTab === tab
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {tab === 'react' ? 'React SDK' : tab === 'node' ? 'Node.js SDK' : 'REST API'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={copySnippet}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
            >
              {copiedSnippet ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSnippet ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
        <pre className="p-4 rounded-md bg-slate-950 text-slate-100 font-mono text-xs overflow-x-auto leading-relaxed">
          {codeSnippets[snippetTab]}
        </pre>
      </section>

      {/* Lifecycle & Danger Zone */}
      <section className="p-5 rounded-lg bg-white dark:bg-[#111827] border border-red-200 dark:border-red-900/50 space-y-4">
        <h3 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
          Flag lifecycle
        </h3>

        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              {flag.archived ? 'Restore flag' : 'Archive flag'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {flag.archived
                ? 'Return this flag to the active flags list.'
                : 'Retire this flag from active lists without permanently erasing its key history.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleArchiveToggle}
            className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            {flag.archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
            {flag.archived ? 'Restore flag' : 'Archive flag'}
          </button>
        </div>

        <div className="space-y-2.5">
          <div>
            <div className="text-xs font-semibold text-red-700 dark:text-red-400">
              Permanently delete flag
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Type <span className="font-mono font-semibold text-slate-900 dark:text-white">{flag.key}</span> to confirm permanent deletion across all environments.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <input
              type="text"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder={flag.key}
              className="flex-1 max-w-xs px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
            />
            <button
              type="button"
              disabled={deleteConfirm !== flag.key || deleting}
              onClick={() => void handlePermanentDelete()}
              className="px-3.5 py-1.5 rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {deleting ? 'Deleting…' : 'Delete flag'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
