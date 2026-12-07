import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Flag,
  Folder,
  FolderKanban,
  History,
  Home,
  Keyboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { NavSection } from '../types/featureFlags';
import { getInitials } from '../utils/formatters';

interface SidebarProps {
  onCreateFlag: () => void;
  onOpenShortcuts: () => void;
}

export function Sidebar({ onCreateFlag, onOpenShortcuts }: SidebarProps) {
  const {
    mode,
    region,
    providerConfig,
    theme,
    toggleTheme,
    callerIdentity,
    projects,
    activeProject,
    setActiveProjectKey,
    activeNav,
    setActiveNav,
    setSelectedFlagKey,
    sidebarCollapsed,
    setSidebarCollapsed,
    setCommandPaletteOpen,
    openConnectionModal,
  } = useWorkspace();

  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [audiencesOpen, setAudiencesOpen] = useState(true);
  const projectMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProjectMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const initials = getInitials(
    callerIdentity?.firstName,
    callerIdentity?.lastName,
    callerIdentity?.email || callerIdentity?.tokenName
  );

  const navigate = (nav: NavSection) => {
    setActiveNav(nav);
    setSelectedFlagKey(null);
  };

  if (sidebarCollapsed) {
    return (
      <aside className="hidden lg:flex w-[60px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117] flex-col items-center h-screen sticky top-0 py-3 gap-2 select-none z-20">
        <button
          type="button"
          onClick={() => setSidebarCollapsed(false)}
          title="Expand sidebar"
          className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title="Search or jump to… (⌘K)"
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Search className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onCreateFlag}
          title="Create feature flag"
          className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Plus className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => openConnectionModal('sdk')}
          title={mode === 'live' ? `Live API (${region.toUpperCase()}) & SDKs` : 'Install SDK / Connect API'}
          className="p-2 rounded-lg bg-[#18181B] dark:bg-white text-white dark:text-slate-900 hover:opacity-90"
        >
          <Plug className="w-4 h-4" />
        </button>

        <div className="w-7 border-t border-slate-200 dark:border-slate-800 my-1" />

        <nav className="flex-1 flex flex-col items-center gap-1" aria-label="Workspace navigation">
          {(
            [
              ['flags', 'Flags (1)', Flag],
              ['segments', 'Segments (2)', Users],
              ['contexts', 'Contexts (3)', Users],
              ['audit', 'Change history (4)', History],
              ['projects', 'Projects & envs (5)', FolderKanban],
            ] as [NavSection, string, typeof Flag][]
          ).map(([id, label, Icon]) => {
            const active = activeNav === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => navigate(id)}
                title={label}
                className={`p-2 rounded-lg transition-colors ${
                  active
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
        </nav>

        <div className="flex flex-col items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 w-full">
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Keyboard className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => openConnectionModal('api')}
            title={callerIdentity?.email || 'Account & API connection'}
            className="w-7 h-7 rounded-full bg-[#4D7C0F] text-white text-[11px] font-bold flex items-center justify-center"
          >
            {initials}
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="hidden lg:flex w-[232px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117] flex-col h-screen sticky top-0 select-none z-20">
      {/* Top Brand Mark & Collapse */}
      <div className="h-12 px-3.5 flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate('flags')}
          className="flex items-center gap-2 text-slate-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#405BFF] rounded"
          aria-label="Feature Toggle Console Home"
        >
          {/* Directional toggle console mark */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 12h11.5M10.5 6.5L16.5 12l-6 5.5"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M14.5 5.5L21 12l-6.5 6.5"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => setSidebarCollapsed(true)}
          title="Collapse sidebar"
          className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Project Switcher, Cmd+K Search & Quick Actions */}
      <div className="px-3 pb-3 space-y-2 border-b border-slate-200/80 dark:border-slate-800">
        {/* Project Selector */}
        <div className="relative" ref={projectMenuRef}>
          <button
            type="button"
            onClick={() => setProjectMenuOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:border-slate-300 dark:hover:border-slate-600 text-[13px] font-medium text-slate-900 dark:text-white transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Folder className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
              <span className="truncate">{activeProject?.name || 'Select project'}</span>
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>

          {projectMenuOpen && (
            <div className="absolute left-0 right-0 top-[42px] z-40 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl py-1 max-h-64 overflow-y-auto">
              {projects.map((proj) => {
                const isSelected = proj.key === activeProject?.key;
                return (
                  <button
                    key={proj.key}
                    type="button"
                    onClick={() => {
                      setActiveProjectKey(proj.key);
                      setProjectMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs flex flex-col hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors ${
                      isSelected
                        ? 'bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF] font-semibold'
                        : 'text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <span className="truncate">{proj.name}</span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {proj.key} · {proj.environments.length} env{proj.environments.length === 1 ? '' : 's'}
                    </span>
                  </button>
                );
              })}
              <div className="border-t border-slate-200 dark:border-slate-800 mt-1 pt-1 px-1">
                <button
                  type="button"
                  onClick={() => {
                    setProjectMenuOpen(false);
                    navigate('projects');
                  }}
                  className="w-full px-2 py-1.5 text-left text-xs font-medium text-[#405BFF] dark:text-[#8CA0FF] hover:bg-slate-50 dark:hover:bg-slate-800 rounded"
                >
                  Manage projects & environments
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Search or jump to... Cmd+K */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:border-slate-300 dark:hover:border-slate-600 text-[13px] text-slate-500 dark:text-slate-400 transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">Search or jump to...</span>
          </span>
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 shrink-0">
            ⌘K
          </kbd>
        </button>

        {/* Paired Home + Quick Create Bar */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => navigate('flags')}
            title="Flags overview"
            className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 transition-colors"
          >
            <Home className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onCreateFlag}
            title="Create feature flag"
            className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Primary CTA + Real API-Backed Grouped Navigation */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {/* Dark Charcoal Install SDK / Live API CTA Bar */}
        <button
          type="button"
          onClick={() => openConnectionModal('sdk')}
          className="w-full px-3 py-2 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 text-[13px] font-semibold flex items-center justify-between transition-colors shadow-xs"
        >
          <span className="flex items-center gap-2 truncate">
            <Plug className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {mode === 'live'
                ? `${providerConfig.providerName}`
                : 'Install SDK'}
            </span>
          </span>
          <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-80" />
        </button>

        <nav className="space-y-4" aria-label="Workspace navigation">
          {/* Feature Management Group */}
          <div className="space-y-1">
            <div className="flex items-center gap-2 px-2 py-1 text-[13px] font-medium text-slate-700 dark:text-slate-300">
              <Flag className="w-3.5 h-3.5 text-slate-700 dark:text-slate-300 shrink-0" />
              <span>Feature management</span>
            </div>
            <div className="pl-2 space-y-0.5">
              <button
                type="button"
                onClick={() => navigate('flags')}
                title="Flags (1)"
                className={`relative w-full text-left pl-4 pr-2.5 py-1.5 rounded-md text-[13px] transition-colors flex items-center justify-between ${
                  activeNav === 'flags'
                    ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-white font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span
                  className={`absolute left-1 top-1 bottom-1 w-[2.5px] rounded-full ${
                    activeNav === 'flags'
                      ? 'bg-slate-900 dark:bg-white'
                      : 'bg-slate-200 dark:bg-slate-800'
                  }`}
                />
                <span>Flags</span>
                <kbd className="text-[10px] font-mono text-slate-400 dark:text-slate-500">1</kbd>
              </button>
            </div>
          </div>

          {/* Audiences Group */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setAudiencesOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2 py-1 text-[13px] font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              <span className="flex items-center gap-2">
                <Users className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span>Audiences</span>
              </span>
              {audiencesOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>
            {audiencesOpen && (
              <div className="pl-2 space-y-0.5">
                {(
                  [
                    ['segments', 'Segments', '2'],
                    ['contexts', 'Contexts', '3'],
                  ] as [NavSection, string, string][]
                ).map(([id, label, shortcut]) => {
                  const active = activeNav === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigate(id)}
                      title={`${label} (${shortcut})`}
                      className={`relative w-full text-left pl-4 pr-2.5 py-1.5 rounded-md text-[13px] transition-colors flex items-center justify-between ${
                        active
                          ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-white font-semibold'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <span
                        className={`absolute left-1 top-1 bottom-1 w-[2.5px] rounded-full ${
                          active
                            ? 'bg-slate-900 dark:bg-white'
                            : 'bg-slate-200 dark:bg-slate-800'
                        }`}
                      />
                      <span>{label}</span>
                      <kbd className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                        {shortcut}
                      </kbd>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Governance / Audit */}
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => navigate('audit')}
              title="Change history (4)"
              className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-[13px] transition-colors ${
                activeNav === 'audit'
                  ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-white font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <History className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span className="truncate">Change history</span>
              </span>
              <kbd className="text-[10px] font-mono text-slate-400 dark:text-slate-500">4</kbd>
            </button>

            <button
              type="button"
              onClick={() => navigate('projects')}
              title="Projects & envs (5)"
              className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-[13px] transition-colors ${
                activeNav === 'projects'
                  ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-white font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <FolderKanban className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span className="truncate">Projects & envs</span>
              </span>
              <kbd className="text-[10px] font-mono text-slate-400 dark:text-slate-500">5</kbd>
            </button>
          </div>
        </nav>
      </div>

      {/* Bottom Utility Strip matching Screenshot 3 */}
      <div className="px-3 py-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => openConnectionModal('api')}
          title={
            callerIdentity?.email
              ? `${callerIdentity.firstName || ''} ${callerIdentity.lastName || ''} (${callerIdentity.email})`
              : mode === 'live'
                ? `Connected to ${providerConfig.providerName}`
                : 'Sandbox account — click to connect API key'
          }
          className="w-7 h-7 rounded-full bg-[#4D7C0F] hover:opacity-90 text-white text-[11px] font-bold flex items-center justify-center shrink-0 transition-opacity"
        >
          {initials}
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
          >
            <Keyboard className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => navigate('projects')}
            title="Projects & environment settings (5)"
            className={`p-1.5 rounded-md transition-colors ${
              activeNav === 'projects'
                ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => openConnectionModal('api')}
            title={
              mode === 'live'
                ? `Connected to ${providerConfig.providerName} (${region.toUpperCase()})`
                : 'Connect provider API key'
            }
            className="relative p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
          >
            <Plug className="w-4 h-4" />
            <span
              className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
                mode === 'live' ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
