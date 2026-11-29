import { lazy, Suspense, useState } from 'react';
import { FlagsListView } from './components/FlagsListView';
import { MobileBottomTabBar, MobileTopHeader } from './components/MobileNavShell';
import { SessionExpiryBanner } from './components/SessionExpiryBanner';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastContainer';
import { TopBar } from './components/TopBar';
import { useWorkspace, WorkspaceProvider } from './context/WorkspaceContext';

// Code-split secondary views and heavy drawers/modals so initial paint stays fast
const FlagDetailView = lazy(() =>
  import('./components/FlagDetailView').then((m) => ({ default: m.FlagDetailView }))
);
const SegmentsView = lazy(() =>
  import('./components/SegmentsView').then((m) => ({ default: m.SegmentsView }))
);
const ContextsView = lazy(() =>
  import('./components/ContextsView').then((m) => ({ default: m.ContextsView }))
);
const AuditLogView = lazy(() =>
  import('./components/AuditLogView').then((m) => ({ default: m.AuditLogView }))
);
const ProjectsEnvsView = lazy(() =>
  import('./components/ProjectsEnvsView').then((m) => ({ default: m.ProjectsEnvsView }))
);
const CommandPaletteModal = lazy(() =>
  import('./components/CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal }))
);
const CreateFlagDrawer = lazy(() =>
  import('./components/CreateFlagDrawer').then((m) => ({ default: m.CreateFlagDrawer }))
);
const ConnectionModal = lazy(() =>
  import('./components/ConnectionModal').then((m) => ({ default: m.ConnectionModal }))
);
const ReviewSaveModal = lazy(() =>
  import('./components/ReviewSaveModal').then((m) => ({ default: m.ReviewSaveModal }))
);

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
    selectedFlagKey,
    commandPaletteOpen,
    connectionModalOpen,
    pendingReview,
  } = useWorkspace();

  const [createFlagOpen, setCreateFlagOpen] = useState(false);
  const [createSegmentOpen, setCreateSegmentOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);

  // Secondary views (Segments, Contexts, Projects) use TopBar for environment selector & primary CTA.
  const showTopBar = activeNav === 'segments' || activeNav === 'contexts' || activeNav === 'projects';

  const primaryAction =
    activeNav === 'segments'
      ? { label: 'Create segment', onClick: () => setCreateSegmentOpen(true) }
      : activeNav === 'projects'
        ? { label: 'Create project', onClick: () => setCreateProjectOpen(true) }
        : undefined;

  return (
    <div className="min-h-screen flex bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100">
      {/* Desktop collapsible sidebar */}
      <Sidebar onCreateFlag={() => setCreateFlagOpen(true)} />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact sticky mobile top header (< 1024px) */}
        <MobileTopHeader
          onCreateFlag={() => setCreateFlagOpen(true)}
          onCreateSegment={() => setCreateSegmentOpen(true)}
          onCreateProject={() => setCreateProjectOpen(true)}
        />

        {showTopBar && (
          <TopBar
            primaryActionLabel={primaryAction?.label}
            onPrimaryAction={primaryAction?.onClick}
          />
        )}

        <main className="flex-1 min-w-0 flex flex-col pb-[76px] lg:pb-0">
          {activeNav === 'flags' &&
            (selectedFlagKey ? (
              <Suspense fallback={<ViewFallback />}>
                <FlagDetailView />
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
        </main>
      </div>

      {/* Native fixed mobile bottom tab bar (< 1024px) */}
      <MobileBottomTabBar />

      {/* Lazy-mounted overlays (only download/mount chunk when actually opened) */}
      <Suspense fallback={null}>
        {commandPaletteOpen && (
          <CommandPaletteModal onCreateFlag={() => setCreateFlagOpen(true)} />
        )}
        {createFlagOpen && (
          <CreateFlagDrawer open={createFlagOpen} onClose={() => setCreateFlagOpen(false)} />
        )}
        {connectionModalOpen && <ConnectionModal />}
        {pendingReview && <ReviewSaveModal />}
      </Suspense>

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
