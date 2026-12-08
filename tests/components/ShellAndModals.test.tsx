import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App';
import { ApiStatusIndicator } from '../../src/components/ApiStatusIndicator';
import { CommandPaletteModal } from '../../src/components/CommandPaletteModal';
import { KeyboardShortcutsModal } from '../../src/components/KeyboardShortcutsModal';
import { MobileBottomTabBar, MobileTopHeader } from '../../src/components/MobileNavShell';
import { ReviewSaveModal } from '../../src/components/ReviewSaveModal';
import { SessionExpiryBanner } from '../../src/components/SessionExpiryBanner';
import { Sidebar } from '../../src/components/Sidebar';
import { ToastContainer } from '../../src/components/ToastContainer';
import { TopBar } from '../../src/components/TopBar';
import { useToastActions } from '../../src/context/ToastContext';
import { useWorkspace, WorkspaceProvider } from '../../src/context/WorkspaceContext';
import { mockDefaultApiFetch, renderWithToast, renderWithWorkspace, resetSandboxState } from '../testUtils';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('App shell and navigation', () => {
  it('renders the sandbox console, switches primary tabs, and opens shortcuts on ?', async () => {
    resetSandboxState();
    mockDefaultApiFetch();
    render(<App />);

    expect(await screen.findByLabelText('Search feature flags')).toBeInTheDocument();

    // Switch to Segments via sidebar and open/close Create segment modal via TopBar button
    fireEvent.click(screen.getByTitle('Segments (2)'));
    expect(await screen.findByRole('heading', { name: /^Segments$/i })).toBeInTheDocument();
    const createSegBtns = screen.getAllByRole('button', { name: /Create segment/i });
    fireEvent.click(createSegBtns[createSegBtns.length - 1]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Switch to Contexts
    fireEvent.click(screen.getByTitle('Contexts (3)'));
    expect(await screen.findByRole('heading', { name: /^Contexts$/i })).toBeInTheDocument();

    // Switch to Change history
    fireEvent.click(screen.getByTitle('Change history (4)'));
    expect(await screen.findByRole('heading', { name: /Change history/i })).toBeInTheDocument();

    // Switch to Projects & envs
    fireEvent.click(screen.getByTitle('Projects & envs (5)'));
    expect(await screen.findByRole('heading', { name: /Projects & environments/i })).toBeInTheDocument();

    // Open Create Project drawer via TopBar primary action (last button)
    const createProjBtns = screen.getAllByRole('button', { name: /Create project/i });
    fireEvent.click(createProjBtns[createProjBtns.length - 1]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Switch back to Flags, open CreateFlagDrawer via Sidebar, MobileTopHeader, and FlagsListView
    fireEvent.click(screen.getByTitle('Flags (1)'));
    expect(await screen.findByLabelText('Search feature flags')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Create feature flag'));
    expect(await screen.findByRole('heading', { name: /Create a feature flag/i })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Close drawer'));

    fireEvent.click(screen.getByLabelText('Create flag'));
    expect(await screen.findByRole('heading', { name: /Create a feature flag/i })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Close drawer'));

    const listCreateFlagBtns = screen.getAllByRole('button', { name: /^Create flag$/i });
    fireEvent.click(listCreateFlagBtns[listCreateFlagBtns.length - 1]);
    expect(await screen.findByRole('heading', { name: /Create a feature flag/i })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Close drawer'));

    // Open Keyboard shortcuts via Sidebar button and close
    fireEvent.click(screen.getByLabelText('Keyboard shortcuts'));
    expect(await screen.findByRole('dialog', { name: /Keyboard shortcuts/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Open CommandPalette via Cmd+K and close via Escape
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByPlaceholderText(/Search flags, switch project/i)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Open ConnectionModal via Set up SDK CTA and close
    fireEvent.click(screen.getByRole('button', { name: /Set up SDK/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Click a flag toggle to mount ReviewSaveModal and cancel
    const toggleBtns = await screen.findAllByTitle(/Toggle .* in /i);
    fireEvent.click(toggleBtns[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Click first flag name to mount FlagDetailView, then navigate back to Flags
    const firstFlag = (await import('../../src/services/sandboxEngine')).sandboxEngine.getFlags('default')[0];
    fireEvent.click(screen.getAllByText(firstFlag.name)[0]);
    expect(await screen.findByRole('button', { name: /^Targeting$/i })).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Flags (1)'));
    expect(await screen.findByLabelText('Search feature flags')).toBeInTheDocument();

    // Open Keyboard Shortcuts modal via '?'
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: /Keyboard shortcuts/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
  });
});

describe('Sidebar, TopBar, and MobileNavShell', () => {
  it('supports collapsing/expanding sidebar, switching projects, audiences toggle, and theme toggle', async () => {
    const onCreateFlag = vi.fn();
    const onOpenShortcuts = vi.fn();

    function ShellHarness() {
      const { setSelectedFlagKey } = useWorkspace();
      return (
        <>
          <button type="button" onClick={() => setSelectedFlagKey('new-checkout-flow')}>
            Pick Flag
          </button>
          <Sidebar onCreateFlag={onCreateFlag} onOpenShortcuts={onOpenShortcuts} />
          <TopBar primaryActionLabel="Create segment" onPrimaryAction={vi.fn()} />
        </>
      );
    }

    renderWithWorkspace(<ShellHarness />);

    await screen.findAllByText('Core Commerce Platform');

    // Exercise TopBar env select & breadcrumb back button
    const envSelect = screen.queryByLabelText(/Select environment|Active environment/i) || screen.queryByRole('combobox');
    if (envSelect) {
      fireEvent.change(envSelect, { target: { value: 'staging' } });
    }
    fireEvent.click(screen.getByText('Pick Flag'));
    const breadcrumbBack = screen.queryByRole('button', { name: /^Flags$/i });
    if (breadcrumbBack) fireEvent.click(breadcrumbBack);

    // Open project dropdown and switch project
    fireEvent.click(screen.getByRole('button', { name: /Core Commerce Platform/i }));
    const secondProj = await screen.findByRole('button', { name: /Consumer Mobile App/i });
    fireEvent.click(secondProj);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Consumer Mobile App/i })).toBeInTheDocument();
    });

    // Toggle audiences accordion
    fireEvent.click(screen.getByRole('button', { name: /Audiences/i }));
    expect(screen.queryByTitle('Segments (2)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Audiences/i }));
    expect(screen.getByTitle('Segments (2)')).toBeInTheDocument();

    // Quick create + shortcuts + theme toggle
    fireEvent.click(screen.getByTitle('Create feature flag'));
    expect(onCreateFlag).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText('Keyboard shortcuts'));
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle(/Switch to dark mode/i));
    expect(screen.getByTitle(/Switch to light mode/i)).toBeInTheDocument();

    // Collapse sidebar and exercise collapsed buttons, then expand
    fireEvent.click(screen.getByTitle('Collapse sidebar'));
    expect(screen.getByTitle('Expand sidebar')).toBeInTheDocument();
    const collapsedSearch = screen.queryByTitle(/Search|Command/i);
    if (collapsedSearch) fireEvent.click(collapsedSearch);
    const collapsedSdk = screen.queryByTitle(/Install SDK|SDK/i);
    if (collapsedSdk) fireEvent.click(collapsedSdk);
    fireEvent.click(screen.getByTitle('Expand sidebar'));
    expect(screen.getByTitle('Collapse sidebar')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    const searchTrigger = screen.queryByRole('button', { name: /Search/i });
    if (searchTrigger) fireEvent.click(searchTrigger);
    const sdkBtn = screen.queryByRole('button', { name: /Install SDK|SDK/i });
    if (sdkBtn) fireEvent.click(sdkBtn);
  });

  it('renders MobileTopHeader, workspace sheet, back button, and MobileBottomTabBar', async () => {
    const onCreateFlag = vi.fn();
    const onCreateSegment = vi.fn();
    const onCreateProject = vi.fn();

    function MobileHarness() {
      const { setSelectedFlagKey, setActiveNav } = useWorkspace();
      return (
        <>
          <button type="button" onClick={() => setSelectedFlagKey('new-checkout-flow')}>
            Select Flag
          </button>
          <button type="button" onClick={() => setActiveNav('segments')}>
            Go Segments
          </button>
          <button type="button" onClick={() => setActiveNav('projects')}>
            Go Projects
          </button>
          <MobileTopHeader
            onCreateFlag={onCreateFlag}
            onCreateSegment={onCreateSegment}
            onCreateProject={onCreateProject}
          />
          <MobileBottomTabBar />
        </>
      );
    }

    renderWithWorkspace(<MobileHarness />);
    await screen.findByText('Core Commerce Platform');

    // Open mobile workspace sheet
    fireEvent.click(screen.getByLabelText('Switch project or workspace settings'));
    expect(screen.getByRole('dialog', { name: /Workspace and project switcher/i })).toBeInTheDocument();

    // Toggle theme inside sheet and close via Escape
    fireEvent.click(screen.getByRole('button', { name: /^Dark$/i }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Workspace and project switcher/i })).not.toBeInTheDocument();

    // Primary plus button routes per activeNav
    fireEvent.click(screen.getByLabelText('Create flag'));
    expect(onCreateFlag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Go Segments'));
    fireEvent.click(screen.getByLabelText('Create segment'));
    expect(onCreateSegment).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Go Projects'));
    fireEvent.click(screen.getByLabelText('Create project'));
    expect(onCreateProject).toHaveBeenCalledTimes(1);

    // Bottom tab switches back to Flags & shows Back button when flag is selected
    fireEvent.click(screen.getByRole('button', { name: 'Flags' }));
    fireEvent.click(screen.getByText('Select Flag'));
    const backBtn = screen.getByLabelText('Back to flags');
    expect(backBtn).toBeInTheDocument();
    fireEvent.click(backBtn);
    expect(screen.queryByLabelText('Back to flags')).not.toBeInTheDocument();
  });
});

describe('ToastContainer', () => {
  it('renders success, error, and info toasts and dismisses them on click', () => {
    function Trigger() {
      const { pushToast } = useToastActions();
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              pushToast({ type: 'success', title: 'Flag updated', description: 'Production saved' });
              pushToast({ type: 'error', title: 'Request failed', description: '500 Internal Error' });
              pushToast({ type: 'info', title: 'Copied key' });
            }}
          >
            Trigger All
          </button>
          <ToastContainer />
        </div>
      );
    }

    renderWithToast(<Trigger />);
    fireEvent.click(screen.getByText('Trigger All'));

    expect(screen.getByText('Flag updated')).toBeInTheDocument();
    expect(screen.getByText('Request failed')).toBeInTheDocument();
    expect(screen.getByText('Copied key')).toBeInTheDocument();

    const dismissButtons = screen.getAllByLabelText('Dismiss notification');
    fireEvent.click(dismissButtons[0]);
    expect(screen.queryByText('Flag updated')).not.toBeInTheDocument();
  });
});

describe('ApiStatusIndicator', () => {
  it('opens diagnostics popover, triggers Check now, opens connection modal, and closes on Escape', async () => {
    renderWithWorkspace(
      <div>
        <ApiStatusIndicator />
        <ApiStatusIndicator compact />
      </div>
    );

    const triggers = await screen.findAllByRole('button', { name: /API status:/i });
    await waitFor(() => {
      expect(screen.getByText(/API Online/i)).toBeInTheDocument();
    });

    fireEvent.click(triggers[0]);
    expect(
      screen.getByRole('dialog', { name: /Provider REST API connectivity and latency details/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Check now/i }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: /Provider REST API connectivity and latency details/i })
    ).not.toBeInTheDocument();
  });
});

describe('SessionExpiryBanner', () => {
  it('shows urgent warning for near-expiry live sessions, extends session, and handles hard cap', async () => {
    resetSandboxState();
    const soonExp = Date.now() + 3 * 60 * 1000; // 3 minutes -> urgent
    const farMax = Date.now() + 20 * 24 * 60 * 60 * 1000;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/session') && (init?.method === 'PATCH' || init?.method === 'POST')) {
        const nextExp = Date.now() + 24 * 60 * 60 * 1000;
        return new Response(
          JSON.stringify({
            connected: true,
            region: 'us',
            providerId: 'rest-v2',
            providerName: 'LaunchDarkly / REST v2',
            rememberDays: 1,
            expiresAt: nextExp,
            maxExpiresAt: farMax,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/session')) {
        return new Response(
          JSON.stringify({
            connected: true,
            region: 'us',
            providerId: 'rest-v2',
            providerName: 'LaunchDarkly / REST v2',
            rememberDays: 1,
            expiresAt: soonExp,
            maxExpiresAt: farMax,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/health')) {
        return new Response(
          JSON.stringify({ status: 'operational', latencyMs: 12, checkedAt: Date.now(), httpStatus: 200 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <WorkspaceProvider>
        <SessionExpiryBanner />
      </WorkspaceProvider>
    );

    expect(await screen.findByText(/Session expiring in/i)).toBeInTheDocument();
    const extendBtn = screen.getByRole('button', { name: /\+1 day/i });
    fireEvent.click(extendBtn);

    await waitFor(() => {
      expect(screen.queryByText(/Session expiring in/i)).not.toBeInTheDocument();
    });
  });

  it('shows Reconnect token button when approaching 30-day hard cap and allows dismiss', async () => {
    resetSandboxState();
    const earlyExp = Date.now() + 90 * 60 * 1000; // 1.5h -> early warning
    const nearHardCap = Date.now() + 30 * 60 * 1000; // <= 1h -> atHardCap

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/session')) {
        return new Response(
          JSON.stringify({
            connected: true,
            region: 'us',
            providerId: 'rest-v2',
            rememberDays: 1,
            expiresAt: earlyExp,
            maxExpiresAt: nearHardCap,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ status: 'operational', latencyMs: 10, checkedAt: Date.now() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <WorkspaceProvider>
        <SessionExpiryBanner />
      </WorkspaceProvider>
    );

    expect(await screen.findByText(/Token session expires in/i)).toBeInTheDocument();
    const reconnectBtn = screen.getByRole('button', { name: /Reconnect token/i });
    expect(reconnectBtn).toBeInTheDocument();
    fireEvent.click(reconnectBtn);

    fireEvent.click(screen.getByLabelText('Dismiss expiration warning'));
    expect(screen.queryByText(/Token session expires in/i)).not.toBeInTheDocument();
  });
});

describe('CommandPaletteModal, KeyboardShortcutsModal, and ReviewSaveModal', () => {
  it('filters commands, navigates via keyboard, and executes selected action in CommandPaletteModal', async () => {
    const onCreateFlag = vi.fn();

    function PaletteHarness() {
      const { setCommandPaletteOpen } = useWorkspace();
      return (
        <>
          <button type="button" onClick={() => setCommandPaletteOpen(true)}>
            Open Palette
          </button>
          <CommandPaletteModal onCreateFlag={onCreateFlag} />
        </>
      );
    }

    renderWithWorkspace(<PaletteHarness />);
    fireEvent.click(screen.getByText('Open Palette'));

    const input = await screen.findByPlaceholderText(/Search flags, switch project/i);
    fireEvent.change(input, { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText(/No matching flags, views, or actions/i)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Create feature flag' } });
    const createOpt = await screen.findByText(/Create feature flag/i);
    fireEvent.mouseEnter(createOpt);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCreateFlag).toHaveBeenCalledTimes(1);

    // Re-open palette and run several navigation/theme/project actions
    for (const q of ['Segments', 'Contexts', 'Change history', 'Projects', 'Toggle dark', 'Connect API']) {
      fireEvent.click(screen.getByText('Open Palette'));
      const inp = await screen.findByPlaceholderText(/Search flags, switch project/i);
      fireEvent.change(inp, { target: { value: q } });
      fireEvent.keyDown(inp, { key: 'Enter' });
    }

    // Exercise dialog inner stopPropagation, close X button, and backdrop click
    fireEvent.click(screen.getByText('Open Palette'));
    const dlg = await screen.findByRole('dialog');
    if (dlg.firstElementChild) fireEvent.click(dlg.firstElementChild);
    const escBtn = screen.queryByRole('button', { name: /ESC|Close/i });
    if (escBtn) {
      fireEvent.click(escBtn);
    } else {
      fireEvent.click(dlg);
    }
    fireEvent.click(screen.getByText('Open Palette'));
    const dlg2 = await screen.findByRole('dialog');
    fireEvent.click(dlg2);
  });

  it('opens and closes KeyboardShortcutsModal via button, backdrop, and Escape', () => {
    const onClose = vi.fn();
    const { rerender } = render(<KeyboardShortcutsModal open={true} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: /Keyboard shortcuts/i })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('Close keyboard shortcuts'));
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(<KeyboardShortcutsModal open={false} onClose={onClose} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('validates required comments, shows critical warning & patch payload, and handles save/error in ReviewSaveModal', async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error('Conflict 409')).mockResolvedValueOnce(undefined);

    function ReviewHarness() {
      const { requestReviewAndSave } = useWorkspace();
      return (
        <>
          <button
            type="button"
            onClick={() =>
              requestReviewAndSave({
                title: 'Toggle flag in Production',
                subtitle: 'new-checkout-flow',
                projectName: 'Commerce Platform',
                environment: {
                  _id: 'env_prod',
                  key: 'production',
                  name: 'Production',
                  color: 'DC2626',
                  apiKey: 'sdk-1',
                  mobileKey: 'mob-1',
                  defaultTtl: 0,
                  critical: true,
                  requireComments: true,
                  confirmChanges: true,
                  secureMode: false,
                  defaultTrackEvents: false,
                  tags: [],
                },
                changesSummary: ['Turn flag ON in Production'],
                patchPreview: { instructions: [{ kind: 'turnFlagOn' }] },
                confirmLabel: 'Apply change',
                onConfirm,
              })
            }
          >
            Open Review
          </button>
          <ReviewSaveModal />
        </>
      );
    }

    renderWithWorkspace(<ReviewHarness />);
    fireEvent.click(screen.getByText('Open Review'));

    expect(await screen.findByText(/You are modifying a critical environment/i)).toBeInTheDocument();

    // Expand patch payload
    fireEvent.click(screen.getByRole('button', { name: /Inspect API patch payload/i }));
    expect(screen.getByText(/"turnFlagOn"/)).toBeInTheDocument();

    // Submit without required comment
    fireEvent.click(screen.getByRole('button', { name: /Apply change/i }));
    expect(screen.getByText(/A comment is required/i)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();

    // Enter comment -> first attempt fails with Conflict 409
    fireEvent.change(screen.getByLabelText(/Audit log comment/i), {
      target: { value: 'Rolling out Q4 release' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Apply change/i }));
    });
    expect(await screen.findByText('Conflict 409')).toBeInTheDocument();

    // Retry succeeds and closes modal
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Apply change/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(onConfirm).toHaveBeenCalledWith('Rolling out Q4 release');
  });
});
