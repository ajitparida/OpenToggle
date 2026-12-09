import { Component, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { FlagsListView } from './components/FlagsListView';
import { MobileBottomTabBar, MobileTopHeader } from './components/MobileNavShell';
import { SessionExpiryBanner } from './components/SessionExpiryBanner';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastContainer';
import { TopBar } from './components/TopBar';
import { useWorkspace, WorkspaceProvider } from './context/WorkspaceContext';
import { hasOpenModalDialog, isEditableTarget } from './utils/keyboard';
import {
  isDynamicImportError,
  isStaleReactBundleError,
  lazyWithRetry,
  tryGuardedReload,
} from './utils/lazyWithRetry';

// Code-split secondary views and heavy drawers/modals with retry + stale-chunk recovery
const FlagDetailView = lazyWithRetry(() =>
  import('./components/FlagDetailView').then((m) => ({ default: m.FlagDetailView }))
);
const SegmentsView = lazyWithRetry(() =>
  import('./components/SegmentsView').then((m) => ({ default: m.SegmentsView }))
);
const ContextsView = lazyWithRetry(() =>
  import('./components/ContextsView').then((m) => ({ default: m.ContextsView }))
);
const AuditLogView = lazyWithRetry(() =>
  import('./components/AuditLogView').then((m) => ({ default: m.AuditLogView }))
);
const ProjectsEnvsView = lazyWithRetry(() =>
  import('./components/ProjectsEnvsView').then((m) => ({ default: m.ProjectsEnvsView }))
);
const CommandPaletteModal = lazyWithRetry(() =>
  import('./components/CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal }))
);
const CreateFlagDrawer = lazyWithRetry(() =>
  import('./components/CreateFlagDrawer').then((m) => ({ default: m.CreateFlagDrawer }))
);
const ConnectionModal = lazyWithRetry(() =>
  import('./components/ConnectionModal').then((m) => ({ default: m.ConnectionModal }))
);
const ReviewSaveModal = lazyWithRetry(() =>
  import('./components/ReviewSaveModal').then((m) => ({ default: m.ReviewSaveModal }))
);
const KeyboardShortcutsModal = lazyWithRetry(() =>
  import('./components/KeyboardShortcutsModal').then((m) => ({ default: m.KeyboardShortcutsModal }))
);

interface ViewErrorBoundaryProps {
  resetKey: string;
  onReset?: () => void;
  resetLabel?: string;
  children: ReactNode;
}

interface ViewErrorBoundaryState {
  error: Error | null;
}

class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    if (isDynamicImportError(error) || isStaleReactBundleError(error)) {
      tryGuardedReload();
    }
  }

  render() {
    if (this.state.error) {
      const chunkError =
        isDynamicImportError(this.state.error) || isStaleReactBundleError(this.state.error);
      return (
        <div className="p-6 max-w-3xl mx-auto w-full">
          <div className="p-5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold text-red-800 dark:text-red-200">
                {chunkError ? 'App updated — reload required' : 'Unable to render this view'}
              </div>
              <p className="text-xs text-red-700 dark:text-red-300 break-words">
                {chunkError
                  ? 'This view module could not be loaded (often after a server update or brief connection drop). Reload the page to fetch the latest version.'
                  : this.state.error.message || 'An unexpected rendering error occurred.'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (chunkError) {
                    window.location.reload();
                  } else {
                    this.setState({ error: null });
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-red-300 dark:border-red-800 text-xs font-medium text-red-800 dark:text-red-200"
              >
                {chunkError ? 'Reload page' : 'Retry'}
              </button>
              {this.props.onReset && (
                <button
                  type="button"
                  onClick={() => {
                    this.setState({ error: null });
                    this.props.onReset?.();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#18181B] dark:bg-white text-white dark:text-slate-900 text-xs font-semibold"
                >
                  {this.props.resetLabel || 'Back to flags'}
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function ViewFallback() {
  return (
    <div className="p-4 sm:p-6 max-w-[1400px] w-full mx-auto space-y-4 animate-pulse">
      <div className="h-7 w-48 rounded-lg bg-slate-200 dark:bg-slate-800" />
      <div className="h-32 w-full rounded-2xl bg-slate-100 dark:bg-slate-800/60" />
      <div className="h-32 w-full rounded-2xl bg-slate-100 dark:bg-slate-800/60" />
    </div>
  );
}

function ConsoleShell() {
  const {
    activeNav,
    activeProjectKey,
    selectedFlagKey,
    setSelectedFlagKey,
    commandPaletteOpen,
    connectionModalOpen,
    pendingReview,
  } = useWorkspace();

  const [createFlagOpen, setCreateFlagOpen] = useState(false);
  const [createSegmentOpen, setCreateSegmentOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Open Keyboard Shortcuts modal on '?' when not typing in an input or inside another dialog
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '?' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isEditableTarget(e.target) &&
        !hasOpenModalDialog()
      ) {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const primaryAction =
    activeNav === 'segments'
      ? { label: 'Create segment', onClick: () => setCreateSegmentOpen(true) }
      : activeNav === 'projects'
        ? { label: 'Create project', onClick: () => setCreateProjectOpen(true) }
        : undefined;

  return (
    <div className="min-h-screen flex bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100">
      {/* Desktop collapsible sidebar */}
      <Sidebar
        onCreateFlag={() => setCreateFlagOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact sticky mobile top header (< 1024px) */}
        <MobileTopHeader
          onCreateFlag={() => setCreateFlagOpen(true)}
          onCreateSegment={() => setCreateSegmentOpen(true)}
          onCreateProject={() => setCreateProjectOpen(true)}
        />

        <TopBar
          primaryActionLabel={primaryAction?.label}
          onPrimaryAction={primaryAction?.onClick}
        />

        <main className="flex-1 min-w-0 flex flex-col pb-[76px] lg:pb-0">
          <ViewErrorBoundary
            resetKey={`${activeNav}:${activeProjectKey}:${selectedFlagKey || ''}`}
            onReset={selectedFlagKey ? () => setSelectedFlagKey(null) : undefined}
            resetLabel="Back to flags"
          >
            {activeNav === 'flags' &&
              (selectedFlagKey ? (
                <Suspense fallback={<ViewFallback />}>
                  <FlagDetailView key={`${activeProjectKey}:${selectedFlagKey}`} />
                </Suspense>
              ) : (
                <FlagsListView onOpenCreateFlag={() => setCreateFlagOpen(true)} />
              ))}
            {activeNav === 'segments' && (
              <Suspense fallback={<ViewFallback />}>
                <SegmentsView
                  createOpen={createSegmentOpen}
                  onCloseCreate={() => setCreateSegmentOpen(false)}
                  onOpenCreate={() => setCreateSegmentOpen(true)}
                />
              </Suspense>
            )}
            {activeNav === 'contexts' && (
              <Suspense fallback={<ViewFallback />}>
                <ContextsView />
              </Suspense>
            )}
            {activeNav === 'audit' && (
              <Suspense fallback={<ViewFallback />}>
                <AuditLogView />
              </Suspense>
            )}
            {activeNav === 'projects' && (
              <Suspense fallback={<ViewFallback />}>
                <ProjectsEnvsView
                  createProjectOpen={createProjectOpen}
                  onCloseCreateProject={() => setCreateProjectOpen(false)}
                />
              </Suspense>
            )}
          </ViewErrorBoundary>
        </main>
      </div>

      {/* Native fixed mobile bottom tab bar (< 1024px) */}
      <MobileBottomTabBar />

      {/* Lazy-mounted overlays (only download/mount chunk when actually opened) */}
      <ViewErrorBoundary
        resetKey={`modal:${commandPaletteOpen}:${createFlagOpen}:${connectionModalOpen}:${Boolean(pendingReview)}:${shortcutsOpen}`}
      >
        <Suspense fallback={null}>
          {commandPaletteOpen && (
            <CommandPaletteModal onCreateFlag={() => setCreateFlagOpen(true)} />
          )}
          {createFlagOpen && (
            <CreateFlagDrawer open={createFlagOpen} onClose={() => setCreateFlagOpen(false)} />
          )}
          {connectionModalOpen && <ConnectionModal />}
          {pendingReview && <ReviewSaveModal />}
          {shortcutsOpen && (
            <KeyboardShortcutsModal
              open={shortcutsOpen}
              onClose={() => setShortcutsOpen(false)}
            />
          )}
        </Suspense>
      </ViewErrorBoundary>

      <SessionExpiryBanner />
      <ToastContainer />
    </div>
  );
}

export default function App() {
  return (
    <WorkspaceProvider>
      <ConsoleShell />
    </WorkspaceProvider>
  );
}
