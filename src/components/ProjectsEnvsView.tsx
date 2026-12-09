import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { Environment, Project } from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';
import { maskSecret, normalizeHexColor, slugifyKey } from '../utils/formatters';

interface ProjectsEnvsViewProps {
  createProjectOpen: boolean;
  onCloseCreateProject: () => void;
}

const COLOR_PRESETS = ['00A47C', '405BFF', 'D97706', '7C3AED', 'DC2626', '0284C7', '0F172A'];

export function ProjectsEnvsView({
  createProjectOpen,
  onCloseCreateProject,
}: ProjectsEnvsViewProps) {
  const {
    client,
    projects,
    projectsLoading,
    activeProjectKey,
    setActiveProjectKey,
    setActiveEnvKey,
    refreshProjects,
    requestReviewAndSave,
    pushToast,
    bumpDataVersion,
  } = useWorkspace();

  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { schedule: scheduleCopyReset } = useSafeTimeout();

  // Create Project state
  const [projName, setProjName] = useState('');
  const [projKey, setProjKey] = useState('');
  const [projKeyEdited, setProjKeyEdited] = useState(false);
  const [projTags, setProjTags] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);
  const [projErr, setProjErr] = useState<string | null>(null);

  // Create Environment modal state
  const [envModalProject, setEnvModalProject] = useState<Project | null>(null);
  const [envName, setEnvName] = useState('');
  const [envKey, setEnvKey] = useState('');
  const [envKeyEdited, setEnvKeyEdited] = useState(false);
  const [envColor, setEnvColor] = useState('405BFF');
  const [envCritical, setEnvCritical] = useState(false);
  const [envRequireComments, setEnvRequireComments] = useState(false);
  const [envConfirmChanges, setEnvConfirmChanges] = useState(false);
  const [envTtl, setEnvTtl] = useState(0);
  const [creatingEnv, setCreatingEnv] = useState(false);
  const [envErr, setEnvErr] = useState<string | null>(null);

  useEffect(() => {
    if (!createProjectOpen && !envModalProject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (envModalProject && !creatingEnv) {
        e.preventDefault();
        setEnvModalProject(null);
      } else if (createProjectOpen && !creatingProj) {
        e.preventDefault();
        onCloseCreateProject();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [createProjectOpen, creatingProj, envModalProject, creatingEnv, onCloseCreateProject]);

  const toggleReveal = (id: string) => {
    setRevealedSecrets((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const copyValue = (id: string, val: string) => {
    void copyTextToClipboard(val).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedId(id);
      scheduleCopyReset(() => setCopiedId(null), 1500);
    });
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setProjErr(null);
    if (!projName.trim() || !projKey.trim()) {
      setProjErr('Project name and key are required.');
      return;
    }
    setCreatingProj(true);
    try {
      const created = await client.createProject({
        name: projName.trim(),
        key: projKey.trim(),
        tags: projTags
          .split(',')
          .map((t) => slugifyKey(t))
          .filter(Boolean),
      });
      await refreshProjects();
      setActiveProjectKey(created.key);
      bumpDataVersion();
      setProjName('');
      setProjKey('');
      setProjKeyEdited(false);
      setProjTags('');
      onCloseCreateProject();
      pushToast({ type: 'success', title: 'Project created', description: created.name });
    } catch (err) {
      setProjErr(err instanceof Error ? err.message : 'Failed to create project.');
    } finally {
      setCreatingProj(false);
    }
  };

  const handleDeleteProject = (proj: Project) => {
    requestReviewAndSave({
      title: 'Delete project',
      subtitle: `${proj.name} (${proj.key})`,
      projectName: proj.name,
      changesSummary: [
        `Permanently delete project "${proj.name}" and all ${proj.environments.length} environment(s)`,
      ],
      confirmLabel: 'Delete project',
      onConfirm: async () => {
        await client.deleteProject(proj.key);
        await refreshProjects();
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Project deleted', description: proj.name });
      },
    });
  };

  const handleCreateEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envModalProject) return;
    setEnvErr(null);
    if (!envName.trim() || !envKey.trim()) {
      setEnvErr('Environment name and key are required.');
      return;
    }
    setCreatingEnv(true);
    try {
      const created = await client.createEnvironment(envModalProject.key, {
        name: envName.trim(),
        key: envKey.trim(),
        color: envColor,
        defaultTtl: envTtl,
        critical: envCritical,
        requireComments: envRequireComments,
        confirmChanges: envConfirmChanges,
      });
      await refreshProjects();
      setActiveProjectKey(envModalProject.key);
      setActiveEnvKey(created.key);
      bumpDataVersion();
      setEnvModalProject(null);
      setEnvName('');
      setEnvKey('');
      setEnvKeyEdited(false);
      setEnvCritical(false);
      setEnvRequireComments(false);
      setEnvConfirmChanges(false);
      pushToast({ type: 'success', title: 'Environment created', description: created.name });
    } catch (err) {
      setEnvErr(err instanceof Error ? err.message : 'Failed to create environment.');
    } finally {
      setCreatingEnv(false);
    }
  };

  const handleToggleEnvFlag = (
    proj: Project,
    env: Environment,
    field: 'critical' | 'requireComments'
  ) => {
    const nextVal = !env[field];
    const label = field === 'critical' ? 'Critical environment' : 'Require comments';
    requestReviewAndSave({
      title: `Update ${env.name} guardrail`,
      subtitle: `${proj.name} / ${env.name}`,
      projectName: proj.name,
      environment: env,
      changesSummary: [`Set "${label}" to ${nextVal ? 'Enabled' : 'Disabled'}`],
      patchPreview: [{ op: 'replace', path: `/${field}`, value: nextVal }],
      confirmLabel: 'Save guardrail',
      onConfirm: async (comment) => {
        await client.patchEnvironment(
          proj.key,
          env.key,
          [{ op: 'replace', path: `/${field}`, value: nextVal }],
          comment
        );
        await refreshProjects();
        bumpDataVersion();
        pushToast({ type: 'success', title: `${env.name} updated`, description: `${label}: ${nextVal ? 'On' : 'Off'}` });
      },
    });
  };

  const handleRotateKey = (proj: Project, env: Environment, keyType: 'apiKey' | 'mobileKey') => {
    const label = keyType === 'apiKey' ? 'Server-side SDK key' : 'Mobile key';
    requestReviewAndSave({
      title: `Reset ${label}`,
      subtitle: `${proj.name} / ${env.name}`,
      projectName: proj.name,
      environment: env,
      changesSummary: [
        `Generate a new ${label} for "${env.name}". Connected SDKs using the previous key must be updated.`,
      ],
      confirmLabel: 'Reset key',
      onConfirm: async () => {
        await client.rotateEnvironmentKey(proj.key, env.key, keyType);
        await refreshProjects();
        bumpDataVersion();
        pushToast({ type: 'success', title: `${label} rotated`, description: env.name });
      },
    });
  };

  const handleDeleteEnv = (proj: Project, env: Environment) => {
    requestReviewAndSave({
      title: 'Delete environment',
      subtitle: `${proj.name} / ${env.name}`,
      projectName: proj.name,
      environment: env,
      changesSummary: [`Permanently delete environment "${env.name}" (${env.key})`],
      confirmLabel: 'Delete environment',
      onConfirm: async () => {
        await client.deleteEnvironment(proj.key, env.key);
        await refreshProjects();
        bumpDataVersion();
        pushToast({ type: 'success', title: 'Environment deleted', description: env.name });
      },
    });
  };

  return (
    <div className="p-6 max-w-[1440px] mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Projects & environments
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Configure projects, multi-environment guardrails, and inspect or rotate SDK keys.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshProjects()}
          className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${projectsLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Projects List */}
      <div className="space-y-6">
        {projects.map((proj) => {
          const isCurrent = proj.key === activeProjectKey;
          return (
            <section
              key={proj.key}
              className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
            >
              {/* Project Header */}
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h2 className="font-display font-bold text-base text-slate-900 dark:text-white">
                      {proj.name}
                    </h2>
                    {isCurrent && (
                      <span className="text-xs font-medium text-[#405BFF] dark:text-[#7B91FF]">
                        Active project
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                    {proj.key} · {proj.environments.length} environment
                    {proj.environments.length === 1 ? '' : 's'}
                    {proj.tags.length > 0 ? ` · ${proj.tags.join(', ')}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => setActiveProjectKey(proj.key)}
                      className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Switch to project
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setEnvModalProject(proj)}
                    className="px-3 py-1.5 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add environment
                  </button>
                  {projects.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(proj)}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                      aria-label={`Delete project ${proj.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Environments Table */}
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {proj.environments.map((env) => {
                  const sdkId = `${proj.key}:${env.key}:sdk`;
                  const mobId = `${proj.key}:${env.key}:mob`;
                  const clientId = `${proj.key}:${env.key}:client`;
                  return (
                    <div key={env.key} className="p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-3 h-3 rounded-xs shrink-0"
                            style={{ backgroundColor: normalizeHexColor(env.color) }}
                          />
                          <span className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                            {env.name}
                          </span>
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {env.key}
                          </span>
                          {env.critical && (
                            <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                              · Critical
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-4 text-xs">
                          <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={env.critical}
                              onChange={() => handleToggleEnvFlag(proj, env, 'critical')}
                              className="rounded border-slate-300 text-[#405BFF]"
                            />
                            <span>Critical</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={env.requireComments}
                              onChange={() => handleToggleEnvFlag(proj, env, 'requireComments')}
                              className="rounded border-slate-300 text-[#405BFF]"
                            />
                            <span>Require comments</span>
                          </label>
                          {proj.environments.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleDeleteEnv(proj, env)}
                              className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-1"
                              aria-label={`Delete environment ${env.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* SDK Keys Grid */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                        {/* Server-side SDK Key */}
                        <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>SDK key (Server-side)</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => toggleReveal(sdkId)}
                                className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                aria-label="Toggle SDK key visibility"
                              >
                                {revealedSecrets[sdkId] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => copyValue(sdkId, env.apiKey)}
                                className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                aria-label="Copy SDK key"
                              >
                                {copiedId === sdkId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotateKey(proj, env, 'apiKey')}
                                className="p-0.5 hover:text-amber-600"
                                title="Reset Server-side SDK key"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                            {revealedSecrets[sdkId] ? env.apiKey : maskSecret(env.apiKey)}
                          </div>
                        </div>

                        {/* Mobile Key */}
                        <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>Mobile key</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => toggleReveal(mobId)}
                                className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                aria-label="Toggle mobile key visibility"
                              >
                                {revealedSecrets[mobId] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => copyValue(mobId, env.mobileKey)}
                                className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                                aria-label="Copy mobile key"
                              >
                                {copiedId === mobId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotateKey(proj, env, 'mobileKey')}
                                className="p-0.5 hover:text-amber-600"
                                title="Reset Mobile key"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                            {revealedSecrets[mobId] ? env.mobileKey : maskSecret(env.mobileKey)}
                          </div>
                        </div>

                        {/* Client-side ID */}
                        <div className="p-3 rounded-md bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>Client-side ID</span>
                            <button
                              type="button"
                              onClick={() => copyValue(clientId, env._id)}
                              className="p-0.5 hover:text-slate-900 dark:hover:text-white"
                              aria-label="Copy client-side ID"
                            >
                              {copiedId === clientId ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                          <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                            {env._id}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {/* Create Project Drawer */}
      {createProjectOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border-l border-slate-200 dark:border-slate-800 h-full flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                Create project
              </h2>
              <button type="button" onClick={onCloseCreateProject} className="p-1.5 text-slate-500">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateProject} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Project name
                </label>
                <input
                  type="text"
                  required
                  value={projName}
                  onChange={(e) => {
                    setProjName(e.target.value);
                    if (!projKeyEdited) setProjKey(slugifyKey(e.target.value));
                  }}
                  placeholder="e.g., Billing & Subscriptions"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Project key
                </label>
                <input
                  type="text"
                  required
                  value={projKey}
                  onChange={(e) => {
                    setProjKeyEdited(true);
                    setProjKey(e.target.value);
                  }}
                  placeholder="billing-subscriptions"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Tags (comma-separated)
                </label>
                <input
                  type="text"
                  value={projTags}
                  onChange={(e) => setProjTags(e.target.value)}
                  placeholder="payments, core"
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                />
              </div>
              {projErr && <p className="text-xs text-red-600 dark:text-red-400">{projErr}</p>}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseCreateProject}
                  className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingProj}
                  className="px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {creatingProj ? 'Creating…' : 'Create project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Environment Modal */}
      {envModalProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                  Add environment
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Project: {envModalProject.name}
                </p>
              </div>
              <button type="button" onClick={() => setEnvModalProject(null)} className="p-1 text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateEnv} className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Name
                  </label>
                  <input
                    type="text"
                    required
                    value={envName}
                    onChange={(e) => {
                      setEnvName(e.target.value);
                      if (!envKeyEdited) setEnvKey(slugifyKey(e.target.value));
                    }}
                    placeholder="QA Canary"
                    className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Key
                  </label>
                  <input
                    type="text"
                    required
                    value={envKey}
                    onChange={(e) => {
                      setEnvKeyEdited(true);
                      setEnvKey(e.target.value);
                    }}
                    placeholder="qa-canary"
                    className="w-full px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Swatch color
                </label>
                <div className="flex items-center gap-2">
                  {COLOR_PRESETS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setEnvColor(c)}
                      className={`w-6 h-6 rounded border-2 ${
                        envColor === c ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: `#${c}` }}
                      aria-label={`Select color #${c}`}
                    />
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Default TTL (minutes)
                </label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={envTtl}
                  onChange={(e) => setEnvTtl(Number(e.target.value) || 0)}
                  className="w-24 px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={envCritical}
                    onChange={(e) => setEnvCritical(e.target.checked)}
                    className="rounded border-slate-300 text-[#405BFF]"
                  />
                  <span>Mark as critical environment</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={envRequireComments}
                    onChange={(e) => setEnvRequireComments(e.target.checked)}
                    className="rounded border-slate-300 text-[#405BFF]"
                  />
                  <span>Require audit comments for changes</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={envConfirmChanges}
                    onChange={(e) => setEnvConfirmChanges(e.target.checked)}
                    className="rounded border-slate-300 text-[#405BFF]"
                  />
                  <span>Require confirmation before saving</span>
                </label>
              </div>

              {envErr && <p className="text-xs text-red-600 dark:text-red-400">{envErr}</p>}

              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEnvModalProject(null)}
                  className="px-3.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingEnv}
                  className="px-4 py-1.5 rounded-md bg-[#405BFF] hover:bg-[#3249D6] disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {creatingEnv ? 'Creating…' : 'Create environment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
