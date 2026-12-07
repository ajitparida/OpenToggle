import {
  ArrowRight,
  Flag,
  FolderKanban,
  History,
  KeyRound,
  Layers,
  Moon,
  Plus,
  Search,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { FeatureFlag } from '../types/featureFlags';
import { getVariationColorDot, normalizeHexColor } from '../utils/formatters';

interface CommandPaletteModalProps {
  onCreateFlag: () => void;
}

interface PaletteItem {
  id: string;
  group: 'Flags' | 'Views' | 'Projects' | 'Environments' | 'Actions';
  label: string;
  sublabel?: string;
  keywords: string;
  swatch?: string;
  variationCount?: number;
  shortcut?: string;
  icon: 'flag' | 'view' | 'project' | 'env' | 'action';
  action: () => void;
}

export function CommandPaletteModal({ onCreateFlag }: CommandPaletteModalProps) {
  const {
    client,
    theme,
    toggleTheme,
    projects,
    activeProject,
    activeProjectKey,
    pinnedEnvKeys,
    setActiveProjectKey,
    setActiveEnvKey,
    setActiveNav,
    setSelectedFlagKey,
    openFlag,
    commandPaletteOpen,
    setCommandPaletteOpen,
    openConnectionModal,
    dataVersion,
  } = useWorkspace();

  const [query, setQuery] = useState('');
  const [flags, setFlags] = useState<FeatureFlag[]>([]);
  const [loadingFlags, setLoadingFlags] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const primaryPinnedEnvKey = pinnedEnvKeys[0] || '';

  useEffect(() => {
    if (!commandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    if (!activeProjectKey) {
      return () => window.clearTimeout(timer);
    }
    let cancelled = false;
    setLoadingFlags(true);
    void client
      .listFlags(activeProjectKey, primaryPinnedEnvKey || undefined, {
        archived: false,
        summary: true,
      })
      .then((list) => {
        if (!cancelled) setFlags(list);
      })
      .catch(() => {
        if (!cancelled) setFlags([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingFlags(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [commandPaletteOpen, client, activeProjectKey, primaryPinnedEnvKey, dataVersion]);

  const items = useMemo<PaletteItem[]>(() => {
    const close = () => setCommandPaletteOpen(false);

    const list: PaletteItem[] = [];

    for (const f of flags) {
      list.push({
        id: `flag:${f.key}`,
        group: 'Flags',
        label: f.name,
        sublabel: f.key,
        keywords: `${f.name} ${f.key} ${f.description || ''} ${(f.tags || []).join(' ')}`,
        variationCount: f.variations.length,
        icon: 'flag',
        action: () => {
          openFlag(f.key);
          close();
        },
      });
    }

    list.push(
      {
        id: 'view:flags',
        group: 'Views',
        label: 'Flags',
        sublabel: 'Multi-environment feature flags matrix',
        keywords: 'feature flags list matrix toggle',
        shortcut: '1',
        icon: 'view',
        action: () => {
          setActiveNav('flags');
          setSelectedFlagKey(null);
          close();
        },
      },
      {
        id: 'view:segments',
        group: 'Views',
        label: 'Segments',
        sublabel: 'Reusable audience segments',
        keywords: 'segments audiences targeting groups',
        shortcut: '2',
        icon: 'view',
        action: () => {
          setActiveNav('segments');
          close();
        },
      },
      {
        id: 'view:contexts',
        group: 'Views',
        label: 'Contexts',
        sublabel: 'Inspect contexts and test flag evaluations',
        keywords: 'contexts users devices evaluate simulator',
        shortcut: '3',
        icon: 'view',
        action: () => {
          setActiveNav('contexts');
          close();
        },
      },
      {
        id: 'view:audit',
        group: 'Views',
        label: 'Change history',
        sublabel: 'Audit log across projects and environments',
        keywords: 'audit log change history events activity',
        shortcut: '4',
        icon: 'view',
        action: () => {
          setActiveNav('audit');
          close();
        },
      },
      {
        id: 'view:projects',
        group: 'Views',
        label: 'Projects & environments',
        sublabel: 'Manage SDK keys, environments, and guardrails',
        keywords: 'projects environments sdk keys settings',
        shortcut: '5',
        icon: 'view',
        action: () => {
          setActiveNav('projects');
          close();
        },
      }
    );

    for (const proj of projects) {
      list.push({
        id: `project:${proj.key}`,
        group: 'Projects',
        label: proj.name,
        sublabel: `${proj.key} · ${proj.environments.length} env${proj.environments.length === 1 ? '' : 's'}`,
        keywords: `project switch ${proj.name} ${proj.key}`,
        icon: 'project',
        action: () => {
          setActiveProjectKey(proj.key);
          close();
        },
      });
    }

    for (const env of activeProject?.environments || []) {
      list.push({
        id: `env:${env.key}`,
        group: 'Environments',
        label: env.name,
        sublabel: `${activeProject?.name || ''} · ${env.key}`,
        keywords: `environment switch ${env.name} ${env.key}`,
        swatch: normalizeHexColor(env.color),
        icon: 'env',
        action: () => {
          setActiveEnvKey(env.key);
          close();
        },
      });
    }

    list.push(
      {
        id: 'action:create-flag',
        group: 'Actions',
        label: 'Create feature flag',
        sublabel: `Add a new flag to ${activeProject?.name || 'current project'}`,
        keywords: 'new create add flag',
        icon: 'action',
        action: () => {
          close();
          onCreateFlag();
        },
      },
      {
        id: 'action:install-sdk',
        group: 'Actions',
        label: 'Install SDK / Connect API key',
        sublabel: 'Configure flag provider API key or copy SDK snippets',
        keywords: 'sdk api key token connect install provider',
        icon: 'action',
        action: () => {
          close();
          openConnectionModal('api');
        },
      },
      {
        id: 'action:toggle-theme',
        group: 'Actions',
        label: theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode',
        sublabel: 'Toggle workspace appearance',
        keywords: 'theme dark light mode appearance',
        icon: 'action',
        action: () => {
          toggleTheme();
          close();
        },
      }
    );

    return list;
  }, [
    flags,
    projects,
    activeProject,
    theme,
    toggleTheme,
    openFlag,
    setActiveNav,
    setSelectedFlagKey,
    setActiveProjectKey,
    setActiveEnvKey,
    setCommandPaletteOpen,
    openConnectionModal,
    onCreateFlag,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const topFlags = items.filter((i) => i.group === 'Flags').slice(0, 5);
      const views = items.filter((i) => i.group === 'Views');
      const actions = items.filter((i) => i.group === 'Actions');
      return [...topFlags, ...views, ...actions];
    }
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sublabel || '').toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Document-level Escape handler so Esc closes the palette regardless of focused element
  useEffect(() => {
    if (!commandPaletteOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setCommandPaletteOpen(false);
      }
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  if (!commandPaletteOpen) return null;

  const grouped: { group: PaletteItem['group']; items: (PaletteItem & { flatIndex: number })[] }[] = [];
  const groupMap = new Map<PaletteItem['group'], (PaletteItem & { flatIndex: number })[]>();
  filtered.forEach((item, flatIndex) => {
    const arr = groupMap.get(item.group) || [];
    arr.push({ ...item, flatIndex });
    if (!groupMap.has(item.group)) {
      groupMap.set(item.group, arr);
      grouped.push({ group: item.group, items: arr });
    }
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setCommandPaletteOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === 'Enter' && filtered[selectedIndex]) {
      e.preventDefault();
      filtered[selectedIndex].action();
    }
  };

  const renderIcon = (item: PaletteItem) => {
    if (item.icon === 'flag') return <Flag className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    if (item.icon === 'project') return <FolderKanban className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    if (item.icon === 'env') {
      return (
        <span
          className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
          style={{ backgroundColor: item.swatch || '#405BFF' }}
        />
      );
    }
    if (item.id === 'view:segments') return <Layers className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    if (item.id === 'view:contexts') return <Users className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    if (item.id === 'view:audit') return <History className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    if (item.id === 'action:create-flag') return <Plus className="w-4 h-4 text-[#405BFF]" />;
    if (item.id === 'action:install-sdk') return <KeyRound className="w-4 h-4 text-[#405BFF]" />;
    if (item.id === 'action:toggle-theme') {
      return theme === 'light' ? (
        <Moon className="w-4 h-4 text-slate-500" />
      ) : (
        <Sun className="w-4 h-4 text-amber-400" />
      );
    }
    return <ArrowRight className="w-4 h-4 text-slate-400" />;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-slate-950/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Search or jump to"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search flags, switch project or environment, or run an action…"
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            aria-label="Close command palette"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto py-2">
          {loadingFlags && flags.length === 0 && (
            <div className="px-4 py-2 text-xs text-slate-400">Loading flags…</div>
          )}

          {grouped.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No matching flags, views, or actions for “{query}”.
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="mb-1.5 last:mb-0">
                <div className="px-4 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {section.group}
                </div>
                {section.items.map((item) => {
                  const active = item.flatIndex === selectedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setSelectedIndex(item.flatIndex)}
                      onClick={item.action}
                      className={`w-full px-4 py-2 text-left flex items-center justify-between gap-3 transition-colors ${
                        active
                          ? 'bg-[#405BFF]/10 text-slate-900 dark:bg-[#405BFF]/20 dark:text-white'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-5 flex items-center justify-center shrink-0">
                          {renderIcon(item)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium truncate">{item.label}</span>
                            {item.variationCount && item.variationCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 shrink-0">
                                {Array.from({ length: Math.min(item.variationCount, 3) }).map((_, i) => (
                                  <span
                                    key={i}
                                    className="w-2 h-2 rotate-45 rounded-[1px]"
                                    style={{ backgroundColor: getVariationColorDot(i) }}
                                  />
                                ))}
                              </span>
                            )}
                          </div>
                          {item.sublabel && (
                            <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                              {item.sublabel}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.shortcut && (
                          <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                            {item.shortcut}
                          </kbd>
                        )}
                        {active && (
                          <span className="text-[11px] font-mono text-slate-400">↵</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <span>↑↓ navigate</span>
            <span>↵ select</span>
            <span>esc close</span>
            <span>1–5 tabs</span>
            <span>/ search</span>
          </div>
          <span className="font-mono">⌘K</span>
        </div>
      </div>
    </div>
  );
}
