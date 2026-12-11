import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateFlagDrawer } from '../../src/components/CreateFlagDrawer';
import { FlagActivitySparkline } from '../../src/components/FlagActivitySparkline';
import { FlagDetailView } from '../../src/components/FlagDetailView';
import { FlagsListView } from '../../src/components/FlagsListView';
import { ReviewSaveModal } from '../../src/components/ReviewSaveModal';
import { useWorkspace } from '../../src/context/WorkspaceContext';
import { renderWithWorkspace, resetSandboxState } from '../testUtils';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FlagActivitySparkline', () => {
  it('renders loading, empty, active series with hover tooltip, click callback, and compact mode', () => {
    const onOpenHistory = vi.fn();

    const { rerender } = render(
      <FlagActivitySparkline flagKey="checkout" flagName="Checkout" loading onOpenHistory={onOpenHistory} />
    );
    expect(screen.getByLabelText(/Loading 30-day activity/i)).toBeInTheDocument();

    rerender(
      <FlagActivitySparkline
        flagKey="checkout"
        flagName="Checkout"
        counts={Array(30).fill(0)}
        onOpenHistory={onOpenHistory}
      />
    );
    expect(screen.getByText('0')).toBeInTheDocument();

    const activeCounts = Array(30).fill(0);
    activeCounts[29] = 4;
    activeCounts[20] = 2;

    rerender(
      <FlagActivitySparkline
        flagKey="checkout"
        flagName="Checkout"
        counts={activeCounts}
        onOpenHistory={onOpenHistory}
      />
    );
    const btn = screen.getByRole('button', { name: /6 changes in the last 30 days/i });
    const svg = btn.querySelector('svg');
    if (svg) {
      fireEvent.mouseMove(svg, { clientX: 50 });
      fireEvent.mouseLeave(svg);
    }
    fireEvent.click(btn);
    expect(onOpenHistory).toHaveBeenCalledWith('checkout');

    rerender(
      <FlagActivitySparkline
        flagKey="checkout"
        flagName="Checkout"
        counts={activeCounts}
        compact
        onOpenHistory={onOpenHistory}
      />
    );
    expect(screen.getByText('6')).toBeInTheDocument();
  });
});

describe('FlagsListView and FlagListItem', () => {
  it('filters, searches, sorts, toggles flags via ReviewSaveModal, manages pinned environments, and runs row actions', async () => {
    const onOpenCreateFlag = vi.fn();

    renderWithWorkspace(
      <>
        <FlagsListView onOpenCreateFlag={onOpenCreateFlag} />
        <ReviewSaveModal />
      </>
    );

    expect(await screen.findByLabelText('Search feature flags')).toBeInTheDocument();
    // Wait for sandbox flags to load
    await waitFor(() => {
      expect(screen.getAllByTitle(/Toggle .* in /i).length).toBeGreaterThan(0);
    });

    // Search with tokens, empty state, and clear
    const searchInput = screen.getByLabelText('Search feature flags');
    fireEvent.change(searchInput, { target: { value: 'status:on is:permanent kind:boolean' } });
    fireEvent.change(searchInput, { target: { value: 'status:off is:temporary' } });
    fireEvent.change(searchInput, { target: { value: 'zzzz-no-flag-match' } });
    expect(screen.getByText(/No matching feature flags/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect((searchInput as HTMLInputElement).value).toBe('');

    // Sort flags & filter by tag & refresh
    const sortSelect = screen.getByLabelText('Sort flags');
    fireEvent.change(sortSelect, { target: { value: 'name-desc' } });
    fireEvent.change(sortSelect, { target: { value: 'modified' } });
    fireEvent.change(sortSelect, { target: { value: 'newest' } });
    fireEvent.change(sortSelect, { target: { value: 'name-asc' } });

    const tagSelect = screen.queryByLabelText('Filter by tag') as HTMLSelectElement | null;
    if (tagSelect && tagSelect.options.length > 1) {
      fireEvent.change(tagSelect, { target: { value: tagSelect.options[1].value } });
      fireEvent.click(screen.getByRole('button', { name: /Clear all filters/i }));
    }
    fireEvent.click(screen.getByLabelText('Refresh flags'));

    // Targeting filter pills
    const statusGroup = screen.getByRole('group', { name: 'Filter by current targeting status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^On/i }));
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^Off/i }));
    fireEvent.click(within(statusGroup).getByRole('button', { name: /^All/i }));

    // Lifecycle tabs
    fireEvent.click(screen.getByRole('button', { name: /^Temporary$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Archived$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Active$/i }));

    // Open Pin environments popover and click Show all / Reset
    const pinBtns = await screen.findAllByLabelText('Pin Environment');
    fireEvent.click(pinBtns[0]);
    const showAllBtn = screen.queryAllByRole('button', { name: /Show all/i })[0];
    if (showAllBtn) fireEvent.click(showAllBtn);
    const resetBtn = screen.queryAllByRole('button', { name: /Reset/i })[0];
    if (resetBtn) fireEvent.click(resetBtn);

    // Open Create Environment modal from the Pin menu if present
    const createEnvTrigger = screen.queryAllByRole('button', { name: /Create environment/i })[0];
    if (createEnvTrigger) {
      fireEvent.click(createEnvTrigger);
      expect(await screen.findByPlaceholderText('e.g. Integration')).toBeInTheDocument();
      fireEvent.change(screen.getByPlaceholderText('e.g. Integration'), { target: { value: 'QA Preview' } });
      await act(async () => {
        const btns = screen.getAllByRole('button', { name: /Create environment/i });
        fireEvent.click(btns[btns.length - 1]);
      });
    }

    // Toggle a flag switch -> confirm via ReviewSaveModal
    const toggleBtns = screen.getAllByTitle(/Toggle .* in /i);
    fireEvent.click(toggleBtns[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const toggleComment = screen.queryByLabelText(/Audit log comment/i);
    if (toggleComment) fireEvent.change(toggleComment, { target: { value: 'Toggle test' } });
    await act(async () => {
      const confirmBtn = screen.getByRole('button', { name: /Turn (on|off)|Confirm|Save/i });
      fireEvent.click(confirmBtn);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Individual row checkbox + Bulk select checkboxes
    const rowCheckboxes = screen.getAllByRole('checkbox');
    if (rowCheckboxes.length > 1) {
      fireEvent.click(rowCheckboxes[1]);
      fireEvent.click(rowCheckboxes[1]);
    }
    const selectAll = screen.getByLabelText('Select all flags');
    fireEvent.click(selectAll);
    const bulkArchiveBtn = screen.getByRole('button', { name: /Archive \(\d+\)/i });
    expect(bulkArchiveBtn).toBeInTheDocument();
    fireEvent.click(bulkArchiveBtn);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(selectAll);

    // Inline copy flag key button on row
    const copyKeyBtns = screen.queryAllByTitle(/Copy flag key/i);
    if (copyKeyBtns[0]) fireEvent.click(copyKeyBtns[0]);

    // Open row actions menu: copy key, archive (confirm!), delete (cancel), history
    const actionBtns = screen.getAllByLabelText(/^Actions for /i);
    fireEvent.click(actionBtns[0]);
    fireEvent.click(screen.getByRole('button', { name: /Copy flag key/i }));

    fireEvent.click(actionBtns[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /Archive flag/i })[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const archComment = screen.queryByLabelText(/Audit log comment/i);
    if (archComment) fireEvent.change(archComment, { target: { value: 'Archive test' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Archive flag$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const actionBtnsAfter = screen.getAllByLabelText(/^Actions for /i);
    fireEvent.click(actionBtnsAfter[0]);
    fireEvent.click(screen.getAllByRole('button', { name: /Delete flag/i })[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    fireEvent.click(actionBtnsAfter[0]);
    const histBtn = screen.queryAllByRole('button', { name: /Change history/i })[0];
    if (histBtn) {
      fireEvent.click(histBtn);
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
    }

    // Open create flag callback if button exists in FlagsListView
    const createFlagBtn = screen.queryByRole('button', { name: /Create flag/i });
    if (createFlagBtn) {
      fireEvent.click(createFlagBtn);
      expect(onOpenCreateFlag).toHaveBeenCalledTimes(1);
    }
  });
});

describe('CreateFlagDrawer', () => {
  it('validates inputs, switches variation types, adds/removes variations, and creates a new flag', async () => {
    const onClose = vi.fn();

    function DrawerHarness() {
      const { activeProject } = useWorkspace();
      if (!activeProject) return null;
      return <CreateFlagDrawer open={true} onClose={onClose} />;
    }

    renderWithWorkspace(<DrawerHarness />);
    expect(await screen.findByRole('heading', { name: /Create a feature flag/i })).toBeInTheDocument();

    // Switch to Number type and test invalid number validation
    fireEvent.change(screen.getByLabelText(/^Name$/i), { target: { value: 'Search Rank Boost' } });
    expect((screen.getByLabelText(/^Key$/i) as HTMLInputElement).value).toBe('search-rank-boost');

    fireEvent.click(screen.getByRole('button', { name: /^Number$/i }));
    const valueInputs = screen.getAllByPlaceholderText('Value');
    fireEvent.change(valueInputs[0], { target: { value: 'not-a-number' } });
    fireEvent.click(screen.getByRole('button', { name: /Create flag/i }));
    expect(await screen.findByText(/must be a valid number/i)).toBeInTheDocument();

    // Switch to JSON type and test invalid JSON
    fireEvent.click(screen.getByRole('button', { name: /^JSON$/i }));
    const jsonInputs = screen.getAllByPlaceholderText('{"key": "value"}');
    fireEvent.change(jsonInputs[0], { target: { value: '{bad' } });
    fireEvent.click(screen.getByRole('button', { name: /Create flag/i }));
    expect(await screen.findByText(/valid JSON/i)).toBeInTheDocument();

    // Switch to String type, add and remove a variation, edit key/name/defaults/checkboxes, then submit cleanly
    fireEvent.click(screen.getByRole('button', { name: /^String$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add variation/i }));
    const removeBtns = screen.getAllByLabelText('Remove variation');
    fireEvent.click(removeBtns[0]);

    fireEvent.change(screen.getByLabelText(/^Key$/i), { target: { value: 'search-rank-boost-v2' } });
    const varNameInputs = screen.getAllByPlaceholderText('Variation name');
    fireEvent.change(varNameInputs[0], { target: { value: 'Control' } });

    const selects = screen.getAllByRole('combobox');
    if (selects.length >= 2) {
      fireEvent.change(selects[0], { target: { value: '0' } });
      fireEvent.change(selects[1], { target: { value: '1' } });
    }
    const checkboxes = screen.getAllByRole('checkbox');
    for (const cb of checkboxes) {
      fireEvent.click(cb);
    }

    fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: 'Experiment boost' } });
    fireEvent.change(screen.getByLabelText(/Tags/i), { target: { value: 'search, growth' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Create flag/i }));
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('FlagDetailView', () => {
  it('loads selected flag, switches tabs, edits description and tags in inspector, and toggles inspector', async () => {
    resetSandboxState();
    const firstFlagKey = (await import('../../src/services/sandboxEngine')).sandboxEngine.getFlags('default')[0].key;

    function DetailHarness() {
      const { activeProject, setSelectedFlagKey, selectedFlagKey } = useWorkspace();
      React.useEffect(() => {
        if (activeProject && !selectedFlagKey) {
          setSelectedFlagKey(firstFlagKey);
        }
      }, [activeProject, selectedFlagKey, setSelectedFlagKey]);
      if (!activeProject || !selectedFlagKey) return null;
      return (
        <>
          <FlagDetailView />
          <ReviewSaveModal />
        </>
      );
    }

    renderWithWorkspace(<DetailHarness />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Targeting$/i })).toBeInTheDocument();
    });

    // Switch through tabs
    fireEvent.click(screen.getByRole('button', { name: /^Variations/i }));
    expect(await screen.findByText(/Variations are shared across every environment/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Settings$/i }));
    expect(await screen.findByText(/General settings/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Change history$/i }));
    expect(await screen.findByText(/Change history/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Targeting$/i }));

    // Inspector interactions: copy key, copy reference, edit description, add/remove tag, advanced toggles
    fireEvent.click(screen.getByRole('button', { name: new RegExp(firstFlagKey, 'i') }));
    fireEvent.click(screen.getByTitle(/Copy flag reference/i));

    // Edit and cancel, then edit and save description in inspector
    fireEvent.click(screen.getByLabelText('Edit description'));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getByLabelText('Edit description'));
    const descBox = screen.getByPlaceholderText(/Describe what this flag controls/i);
    fireEvent.change(descBox, { target: { value: 'Updated inspector description' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    });
    await waitFor(() => {
      expect(screen.getByText('Updated inspector description')).toBeInTheDocument();
    });

    // Add (via Enter and via Add button) and remove tag in inspector
    fireEvent.click(screen.getByLabelText('Edit tags'));
    const tagInput = screen.getByPlaceholderText(/Add tag/i);
    fireEvent.change(tagInput, { target: { value: 'qa-verified' } });
    await act(async () => {
      fireEvent.keyDown(tagInput, { key: 'Enter' });
    });
    expect(await screen.findByText('qa-verified')).toBeInTheDocument();
    fireEvent.change(tagInput, { target: { value: 'release-2' } });
    const addTagBtn = tagInput.parentElement?.querySelector('button');
    if (addTagBtn) {
      await act(async () => {
        fireEvent.click(addTagBtn);
      });
    }
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove tag qa-verified'));
    });

    // Toggle Advanced controls switches and collapse/expand section
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Available on client-side SDKs'));
      fireEvent.click(screen.getByLabelText('Available on mobile SDKs'));
      fireEvent.click(screen.getByLabelText('Permanent flag'));
    });
    fireEvent.click(screen.getByRole('button', { name: /Advanced controls/i }));
    fireEvent.click(screen.getByRole('button', { name: /Advanced controls/i }));

    // More actions menu -> outside mousedown, Archive (confirm!), Delete (cancel)
    fireEvent.click(screen.getByTitle('More actions'));
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByTitle('More actions'));
    fireEvent.click(screen.getByRole('button', { name: /Archive flag/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const archComment = screen.queryByLabelText(/Audit log comment/i);
    if (archComment) fireEvent.change(archComment, { target: { value: 'Archive via detail view' } });
    await act(async () => {
      const dialog = screen.getByRole('dialog');
      const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
        /Archive flag|Confirm/i.test(b.textContent || '')
      );
      if (confirmBtn) fireEvent.click(confirmBtn);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle('More actions'));
    fireEvent.click(screen.getByRole('button', { name: /Delete flag/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Collapse & re-expand desktop inspector
    fireEvent.click(screen.getByTitle('Collapse inspector'));
    fireEvent.click(screen.getByTitle('Show flag inspector'));

    // Open mobile inspector sheet, click inside (stopPropagation), and close via Close button
    fireEvent.click(screen.getByLabelText('Open flag inspector'));
    const mobileSheet = screen.getByRole('dialog', { name: /Flag inspector details/i });
    expect(mobileSheet).toBeInTheDocument();
    if (mobileSheet.firstElementChild) fireEvent.click(mobileSheet.firstElementChild);
    const closeInspectorBtn = screen.queryByLabelText(/Close flag inspector/i);
    if (closeInspectorBtn) {
      fireEvent.click(closeInspectorBtn);
    } else {
      fireEvent.click(mobileSheet);
    }

    // Open Change History drawer button
    fireEvent.click(screen.getByLabelText('Open change history'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Click Back to flags button
    const backBtn = screen.queryByRole('button', { name: /Back to flags|Flags/i });
    if (backBtn) fireEvent.click(backBtn);
  });

  it('clears sandbox flags and loads live flags when connecting to a live account with the same project key (F-H1)', async () => {
    resetSandboxState();
    const { buildDefaultProviderConfig } = await import('../../src/config/providers');
    const liveProvider = buildDefaultProviderConfig('rest-v2', 'us');

    function ConnectHarness() {
      const { connectLiveApi, mode } = useWorkspace();
      return (
        <div>
          <span data-testid="workspace-mode">{mode}</span>
          <button
            type="button"
            onClick={() => void connectLiveApi('api-live-token-fh1', liveProvider, 1)}
          >
            Connect Live Same Project Key
          </button>
          <FlagsListView onOpenCreateFlag={vi.fn()} />
        </div>
      );
    }

    const { fetchSpy } = renderWithWorkspace(<ConnectHarness />);

    // 1. Wait for Sandbox flags in project "default" to render (desktop table + mobile card)
    expect((await screen.findAllByText('Checkout v2 Express Flow')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('workspace-mode')).toHaveTextContent('sandbox');

    // 2. Stub live endpoints returning the SAME project key ("default") with a completely different live flag
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      if (url.startsWith('/api/session') && method === 'POST') {
        return new Response(
          JSON.stringify({
            connected: true,
            region: 'us',
            provider: liveProvider,
            rememberDays: 1,
            expiresAt: Date.now() + 86_400_000,
            persistentSecretConfigured: true,
            callerIdentity: { email: 'live@acme.io' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/provider/projects')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                _id: 'live-proj-id',
                key: 'default',
                name: 'Live Default Project',
                tags: [],
                environments: {
                  items: [
                    {
                      _id: 'live-env-prod',
                      key: 'production',
                      name: 'Production',
                      color: '405BFF',
                      apiKey: 'sdk-live-prod',
                      mobileKey: 'mob-live-prod',
                      defaultTtl: 0,
                      critical: true,
                      requireComments: false,
                      confirmChanges: false,
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/provider/flags/default')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                key: 'live-billing-v3',
                name: 'Live Billing V3',
                description: 'Production-only live flag',
                kind: 'boolean',
                creationDate: Date.now(),
                temporary: false,
                archived: false,
                tags: ['billing'],
                variations: [
                  { _id: 'lv-1', value: true, name: 'Enabled' },
                  { _id: 'lv-2', value: false, name: 'Disabled' },
                ],
                environments: {
                  production: {
                    on: true,
                    archived: false,
                    lastModified: Date.now(),
                    version: 1,
                    offVariation: 1,
                    fallthrough: { variation: 0 },
                    prerequisites: [],
                    targets: [],
                    rules: [],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/provider/auditlog')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'operational',
            region: 'us',
            host: 'app.launchdarkly.com',
            endpoint: '/api/v2/caller-identity',
            authenticated: true,
            httpStatus: 200,
            latencyMs: 12,
            checkedAt: Date.now(),
            message: 'Operational',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ connected: false, persistentSecretConfigured: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 3. Connect to Live Mode
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect Live Same Project Key' }));
    });

    // 4. Verify live flag appears and sandbox flag is completely purged
    await waitFor(() => {
      expect(screen.getByTestId('workspace-mode')).toHaveTextContent('live');
      expect(screen.getAllByText('Live Billing V3').length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('Checkout v2 Express Flow')).not.toBeInTheDocument();
  });
});
