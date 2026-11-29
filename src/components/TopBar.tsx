import { ChevronDown, Plus } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { normalizeHexColor } from '../utils/formatters';
import { ApiStatusIndicator } from './ApiStatusIndicator';

interface TopBarProps {
  onPrimaryAction?: () => void;
  primaryActionLabel?: string;
}

const NAV_TITLES: Record<string, string> = {
  flags: 'Flags',
  segments: 'Segments',
  contexts: 'Contexts',
  audit: 'Change history',
  projects: 'Projects & environments',
};

export function TopBar({ onPrimaryAction, primaryActionLabel }: TopBarProps) {
  const {
    activeProject,
    activeEnvironment,
    setActiveEnvKey,
    activeNav,
    selectedFlagKey,
    setSelectedFlagKey,
  } = useWorkspace();

  const showEnvPicker =
    (activeNav === 'segments' || activeNav === 'contexts') &&
    (activeProject?.environments.length || 0) > 0;
  const showOnMobile = showEnvPicker || Boolean(onPrimaryAction && primaryActionLabel);

  return (
    <header
      className={`${
        showOnMobile ? 'flex' : 'hidden lg:flex'
      } min-h-[48px] px-4 lg:px-6 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1117] items-center justify-between gap-3 lg:sticky lg:top-0 z-20`}
    >
      <div className="flex items-center gap-2 text-sm min-w-0">
        <span className="hidden lg:inline text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
          {activeProject?.name || 'Workspace'}
        </span>
        <span className="hidden lg:inline text-slate-300 dark:text-slate-600" aria-hidden="true">
          /
        </span>
        {activeNav === 'flags' && selectedFlagKey ? (
          <>
            <button
              type="button"
              onClick={() => setSelectedFlagKey(null)}
              className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Flags
            </button>
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
              /
            </span>
            <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate max-w-[260px]">
              {selectedFlagKey}
            </span>
          </>
        ) : (
          <span className="font-display font-semibold text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            {NAV_TITLES[activeNav] || 'Workspace'}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <div className="hidden lg:block">
          <ApiStatusIndicator />
        </div>

        {showEnvPicker && activeEnvironment && (
          <div className="relative flex items-center">
            <span
              className="w-2.5 h-2.5 rounded-full border border-black/15 absolute left-2.5 pointer-events-none"
              style={{ backgroundColor: normalizeHexColor(activeEnvironment.color) }}
            />
            <select
              aria-label="Select environment"
              value={activeEnvironment.key}
              onChange={(e) => setActiveEnvKey(e.target.value)}
              className="appearance-none pl-7 pr-7 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            >
              {(activeProject?.environments || []).map((env) => (
                <option key={env.key} value={env.key}>
                  {env.name}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 pointer-events-none" />
          </div>
        )}

        {onPrimaryAction && primaryActionLabel && (
          <button
            type="button"
            onClick={onPrimaryAction}
            className="px-3.5 py-1.5 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{primaryActionLabel}</span>
          </button>
        )}
      </div>
    </header>
  );
}
