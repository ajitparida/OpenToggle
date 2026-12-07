import {
  ArrowLeft,
  Check,
  ChevronDown,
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
import { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { NavSection } from '../types/featureFlags';
import { getInitials } from '../utils/formatters';
import { ApiStatusIndicator } from './ApiStatusIndicator';

interface MobileTopHeaderProps {
  onCreateFlag: () => void;
  onCreateSegment: () => void;
  onCreateProject: () => void;
}

const TAB_ITEMS: { id: NavSection; label: string; icon: typeof Flag }[] = [
  { id: 'flags', label: 'Flags', icon: Flag },
  { id: 'segments', label: 'Segments', icon: Layers },
  { id: 'contexts', label: 'Contexts', icon: Users },
  { id: 'audit', label: 'History', icon: History },
  { id: 'projects', label: 'Projects', icon: FolderKanban },
];

export function MobileTopHeader({
  onCreateFlag,
  onCreateSegment,
  onCreateProject,
}: MobileTopHeaderProps) {
  const {
    mode,
    providerConfig,
    theme,
    toggleTheme,
    callerIdentity,
    projects,
    activeProject,
    setActiveProjectKey,
    activeNav,
    selectedFlagKey,
    setSelectedFlagKey,
    setCommandPaletteOpen,
    openConnectionModal,
  } = useWorkspace();

  const [workspaceSheetOpen, setWorkspaceSheetOpen] = useState(false);

  useEffect(() => {
    if (!workspaceSheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspaceSheetOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [workspaceSheetOpen]);

  const initials = getInitials(
    callerIdentity?.firstName,
    callerIdentity?.lastName,
    callerIdentity?.email || callerIdentity?.tokenName
  );

  const handlePrimaryPlus = () => {
    if (activeNav === 'segments') {
      onCreateSegment();
    } else if (activeNav === 'projects') {
      onCreateProject();
    } else {
      onCreateFlag();
    }
  };

  const plusLabel =
    activeNav === 'segments'
      ? 'Create segment'
      : activeNav === 'projects'
        ? 'Create project'
        : 'Create flag';

  return (
    <>
      <header className="lg:hidden sticky top-0 z-30 h-[52px] px-3 border-b border-slate-200/90 dark:border-slate-800 bg-white/90 dark:bg-[#0D1117]/90 backdrop-blur-md flex items-center justify-between gap-2 pt-safe">
        {/* Left: Back (in Flag Detail) OR Compact Brand + Project Sheet Trigger */}
        <div className="flex items-center gap-1.5 min-w-0">
          {activeNav === 'flags' && selectedFlagKey ? (
            <button
              type="button"
              onClick={() => setSelectedFlagKey(null)}
              aria-label="Back to flags"
              className="min-h-[44px] min-w-[44px] -ml-1.5 px-2 rounded-xl flex items-center gap-1.5 text-slate-800 dark:text-slate-100 active:scale-[0.97] transition-transform"
            >
              <ArrowLeft className="w-5 h-5 shrink-0" />
              <span className="font-display font-semibold text-sm truncate max-w-[180px]">
                {selectedFlagKey}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setWorkspaceSheetOpen(true)}
              aria-label="Switch project or workspace settings"
              className="min-h-[44px] pl-1.5 pr-2.5 rounded-xl flex items-center gap-2 text-left active:bg-slate-100 dark:active:bg-slate-800 transition-colors min-w-0"
            >
              <span className="w-7 h-7 rounded-lg bg-[#18181B] dark:bg-white text-white dark:text-slate-900 flex items-center justify-center shrink-0">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 12h11.5M10.5 6.5L16.5 12l-6 5.5"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M14.5 5.5L21 12l-6.5 6.5"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <span className="font-display font-semibold text-[14px] text-slate-900 dark:text-white truncate max-w-[155px]">
                    {activeProject?.name || 'Workspace'}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </div>
              </div>
            </button>
          )}
        </div>

        {/* Right: API Status + Quick Search + Contextual Create */}
        <div className="flex items-center gap-1 shrink-0">
          <ApiStatusIndicator compact />

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Search or jump to"
            className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 active:bg-slate-100 dark:active:bg-slate-800 transition-colors"
          >
            <Search className="w-[19px] h-[19px]" />
          </button>

          <button
            type="button"
            onClick={handlePrimaryPlus}
            aria-label={plusLabel}
            className="min-h-[40px] min-w-[40px] rounded-xl bg-[#18181B] dark:bg-white text-white dark:text-slate-900 flex items-center justify-center active:scale-[0.95] transition-transform"
          >
            <Plus className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>
      </header>

      {/* Slide-Up Mobile Workspace & Project Bottom Sheet */}
      {workspaceSheetOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex items-end bg-slate-950/50 backdrop-blur-[2px] animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace and project switcher"
          onClick={() => setWorkspaceSheetOpen(false)}
        >
          <div
            className="w-full bg-white dark:bg-[#161B22] rounded-t-3xl border-t border-slate-200 dark:border-slate-800 shadow-2xl max-h-[85vh] flex flex-col animate-sheet-up pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-3 pb-2 px-5 flex flex-col items-center border-b border-slate-100 dark:border-slate-800">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mb-3" />
              <div className="w-full flex items-center justify-between">
                <h2 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                  Projects & Workspace
                </h2>
                <button
                  type="button"
                  onClick={() => setWorkspaceSheetOpen(false)}
                  aria-label="Close workspace sheet"
                  className="min-h-[40px] min-w-[40px] -mr-2 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto px-4 py-3 space-y-4">
              {/* Projects list */}
              <div className="space-y-1">
                <div className="px-2 pb-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Switch project
                </div>
                {projects.map((proj) => {
                  const selected = proj.key === activeProject?.key;
                  return (
                    <button
                      key={proj.key}
                      type="button"
                      onClick={() => {
                        setActiveProjectKey(proj.key);
                        setWorkspaceSheetOpen(false);
                      }}
                      className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors ${
                        selected
                          ? 'bg-[#405BFF]/10 text-[#405BFF] dark:bg-[#405BFF]/20 dark:text-[#8CA0FF]'
                          : 'text-slate-800 dark:text-slate-200 active:bg-slate-100 dark:active:bg-slate-800'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-sm truncate">{proj.name}</div>
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                          {proj.key} · {proj.environments.length} env
                          {proj.environments.length === 1 ? '' : 's'}
                        </div>
                      </div>
                      {selected && <Check className="w-4 h-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {/* Account & Quick Controls */}
              <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceSheetOpen(false);
                    openConnectionModal('api');
                  }}
                  className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl bg-[#18181B] dark:bg-white text-white dark:text-slate-900 flex items-center justify-between gap-3 text-sm font-semibold active:scale-[0.98] transition-transform"
                >
                  <span className="flex items-center gap-2.5">
                    <KeyRound className="w-4 h-4" />
                    <span>
                      {mode === 'live'
                        ? `${providerConfig.providerName} & SDKs`
                        : 'Connect API / Install SDK'}
                    </span>
                  </span>
                </button>

                <div className="flex items-center justify-between gap-3 px-2 py-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-full bg-[#4D7C0F] text-white text-xs font-bold flex items-center justify-center shrink-0">
                      {initials}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {callerIdentity?.firstName || callerIdentity?.tokenName || 'Workspace User'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {callerIdentity?.email ||
                          (mode === 'live' ? providerConfig.providerName : 'Sandbox Mode')}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 active:bg-slate-100 dark:active:bg-slate-800"
                  >
                    {theme === 'light' ? (
                      <>
                        <Moon className="w-3.5 h-3.5" />
                        <span>Dark</span>
                      </>
                    ) : (
                      <>
                        <Sun className="w-3.5 h-3.5 text-amber-400" />
                        <span>Light</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function MobileBottomTabBar() {
  const { activeNav, setActiveNav, setSelectedFlagKey } = useWorkspace();

  return (
    <nav
      aria-label="Mobile navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-[#0D1117]/95 backdrop-blur-md border-t border-slate-200/90 dark:border-slate-800 pb-safe"
    >
      <div className="grid grid-cols-5 h-[56px] items-center max-w-xl mx-auto px-1">
        {TAB_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeNav === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setActiveNav(id);
                if (id === 'flags') {
                  setSelectedFlagKey(null);
                }
              }}
              aria-current={active ? 'page' : undefined}
              className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors active:scale-[0.95] ${
                active
                  ? 'text-[#405BFF] dark:text-[#7B91FF]'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 w-7 h-[2.5px] rounded-b-full bg-[#405BFF] dark:bg-[#7B91FF]"
                />
              )}
              <Icon className={`w-[20px] h-[20px] ${active ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
              <span className="text-[10.5px] font-medium tracking-tight leading-none">
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
