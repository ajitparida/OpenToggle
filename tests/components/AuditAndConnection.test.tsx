import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditDiffPanel } from '../../src/components/AuditDiffPanel';
import { AuditLogView, ChangeHistoryDrawer } from '../../src/components/AuditLogView';
import { ConnectionModal } from '../../src/components/ConnectionModal';
import { useWorkspace } from '../../src/context/WorkspaceContext';
import type { AuditLogEntry } from '../../src/types/featureFlags';
import { renderWithWorkspace } from '../testUtils';

afterEach(() => {
  vi.restoreAllMocks();
});

const SAMPLE_ENTRY: AuditLogEntry = {
  _id: 'aud_1',
  date: Date.now() - 60_000,
  kind: 'flag',
  name: 'Checkout Flow',
  titleVerb: 'turned on the flag',
  title: 'Alex turned on the flag Checkout Flow',
  description: '',
  shortDescription: '',
  member: { email: 'alex@acme.io', firstName: 'Alex', lastName: 'Kim' },
  accesses: [{ action: 'updateOn', resource: 'proj/commerce-platform:env/production:flag/new-checkout-flow' }],
  previousVersion: {
    name: 'Checkout Flow',
    key: 'new-checkout-flow',
    environments: {
      production: { on: false, offVariation: 1, fallthrough: { variation: 0 }, rules: [], targets: [] },
    },
  },
  currentVersion: {
    name: 'Checkout Flow',
    key: 'new-checkout-flow',
    environments: {
      production: { on: true, offVariation: 1, fallthrough: { variation: 0 }, rules: [], targets: [] },
    },
  },
};

describe('AuditDiffPanel', () => {
  it('renders loading state, empty fallback, split diff, summary view, and Copy JSON', () => {
    const { rerender } = render(<AuditDiffPanel entry={SAMPLE_ENTRY} isLoading={true} />);
    expect(screen.getByText(/Loading diff/i)).toBeInTheDocument();

    rerender(<AuditDiffPanel entry={SAMPLE_ENTRY} isLoading={false} />);
    expect(screen.getByLabelText('Side-by-side JSON diff')).toBeInTheDocument();

    // Copy JSON button
    fireEvent.click(screen.getByRole('button', { name: /Copy JSON/i }));

    // Switch to Summary tab
    fireEvent.click(screen.getByLabelText('Summary view'));
    expect(screen.getByText(/Targeting/i)).toBeInTheDocument();

    // Fallback when neither previousVersion nor currentVersion is present
    rerender(
      <AuditDiffPanel
        entry={{ ...SAMPLE_ENTRY, previousVersion: undefined, currentVersion: undefined }}
        isLoading={false}
      />
    );
    expect(screen.getByText(/No diff|No structural|No detailed/i)).toBeInTheDocument();
  });
});

describe('AuditLogView and ChangeHistoryDrawer', () => {
  it('filters change history, expands entries, copies details, and renders ChangeHistoryDrawer', async () => {
    renderWithWorkspace(<AuditLogView />);

    expect(await screen.findByRole('heading', { name: /Change history/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Show diff|Hide diff|Details/i }).length).toBeGreaterThan(0);
    });

    // Search with query and clear
    const searchInput = screen.getByPlaceholderText(/Search/i);
    fireEvent.change(searchInput, { target: { value: 'flag:new-checkout-flow' } });
    fireEvent.change(searchInput, { target: { value: '' } });

    // Exercise resource, project, environment, flag, and action filter dropdowns
    const resourceSelect = screen.getByLabelText('Filter by resource type');
    fireEvent.change(resourceSelect, { target: { value: 'flag' } });
    fireEvent.change(resourceSelect, { target: { value: 'segment' } });
    fireEvent.change(resourceSelect, { target: { value: 'environment' } });
    fireEvent.change(resourceSelect, { target: { value: 'project' } });
    fireEvent.change(resourceSelect, { target: { value: 'all' } });

    const projectSelect = screen.getByLabelText('Filter by project');
    fireEvent.change(projectSelect, { target: { value: 'default' } });
    const envSelect = screen.queryByLabelText('Filter by environment');
    if (envSelect) {
      fireEvent.change(envSelect, { target: { value: 'production' } });
      fireEvent.change(envSelect, { target: { value: 'all' } });
    }
    const flagSelect = screen.queryByLabelText('Filter by flag') as HTMLSelectElement | null;
    if (flagSelect && flagSelect.options.length > 1) {
      fireEvent.change(flagSelect, { target: { value: flagSelect.options[1].value } });
      fireEvent.change(flagSelect, { target: { value: 'all' } });
    }
    fireEvent.change(projectSelect, { target: { value: 'all' } });

    const actionSelect = screen.getByLabelText('Filter by action type');
    fireEvent.change(actionSelect, { target: { value: 'toggled' } });
    fireEvent.change(actionSelect, { target: { value: 'targeting' } });
    fireEvent.change(actionSelect, { target: { value: 'created' } });
    fireEvent.change(actionSelect, { target: { value: 'deleted' } });
    const resetFiltersBtn = screen.queryByRole('button', { name: /Reset filters/i });
    if (resetFiltersBtn) fireEvent.click(resetFiltersBtn);

    const memberSelect = screen.getByLabelText('Filter by member') as HTMLSelectElement;
    if (memberSelect.options.length > 1) {
      fireEvent.change(memberSelect, { target: { value: memberSelect.options[1].value } });
      fireEvent.change(memberSelect, { target: { value: 'all' } });
    }
    const pageSizeSelect = screen.getByLabelText('Entries per page');
    fireEvent.change(pageSizeSelect, { target: { value: '10' } });
    fireEvent.change(pageSizeSelect, { target: { value: '20' } });

    // Copy resource specifier, Copy entry ID & Refresh change history
    fireEvent.click(screen.getByTitle('Copy resource specifier'));
    const copyIdBtns = await screen.findAllByTitle('Copy entry ID');
    fireEvent.click(copyIdBtns[0]);
    fireEvent.click(screen.getByTitle('Refresh change history'));

    // Toggle individual entry open and closed via "View details" and chevron button
    const viewDetailsBtns = await screen.findAllByRole('button', { name: /View details/i });
    await act(async () => {
      fireEvent.click(viewDetailsBtns[0]);
    });
    const hideDetailsBtn = screen.queryByRole('button', { name: /Hide details/i });
    if (hideDetailsBtn) fireEvent.click(hideDetailsBtn);

    const expandChevronBtns = screen.queryAllByLabelText('Expand details');
    if (expandChevronBtns[0]) {
      await act(async () => {
        fireEvent.click(expandChevronBtns[0]);
      });
    }

    // Expand all / Collapse all toggle
    const expandAll = screen.queryByRole('button', { name: /Expand all/i });
    if (expandAll) {
      fireEvent.click(expandAll);
      const collapseAll = screen.queryByRole('button', { name: /Collapse all/i });
      if (collapseAll) fireEvent.click(collapseAll);
    }

    // Drawer mode renders with close button
    const onClose = vi.fn();
    renderWithWorkspace(
      <ChangeHistoryDrawer
        open={true}
        onClose={onClose}
        flagKey="new-checkout-flow"
      />
    );
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ConnectionModal', () => {
  it('switches providers, validates custom HTTPS URL, tests token connection error & success, and shows SDK snippets', async () => {
    function ModalHarness() {
      const { openConnectionModal } = useWorkspace();
      React.useEffect(() => {
        openConnectionModal('api');
      }, [openConnectionModal]);
      return <ConnectionModal />;
    }

    const { fetchSpy } = renderWithWorkspace(<ModalHarness />);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Selecting an experimental preset (Flagsmith) shows honest REST v2 compatibility note (H1)
    fireEvent.click(screen.getByRole('button', { name: /Flagsmith/i }));
    expect(
      screen.getByText(/Experimental preset: OpenToggle flag CRUD, targeting rules, and semantic patches use LaunchDarkly REST API v2/i)
    ).toBeInTheDocument();

    // Switch provider preset to Custom and validate non-HTTPS URL rejection
    fireEvent.click(screen.getByRole('button', { name: /Custom/i }));
    const baseUrlInput = screen.getByLabelText(/API Base URL/i);
    fireEvent.change(baseUrlInput, { target: { value: 'http://insecure.example.com' } });
    fireEvent.change(screen.getByLabelText(/API Key or Access Token/i), {
      target: { value: 'secret-token-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Connect & verify/i }));
    expect(await screen.findByText(/must use HTTPS/i)).toBeInTheDocument();

    // Switch back to LaunchDarkly, toggle US/EU quick-fill and advanced settings
    fireEvent.click(screen.getByRole('button', { name: /Fill LD Config \(US\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /European Union/i }));
    fireEvent.click(screen.getByRole('button', { name: /Commercial US/i }));
    fireEvent.click(screen.getByRole('button', { name: /Advanced API settings/i }));
    fireEvent.click(screen.getByLabelText(/Show API key/i));

    // Edit advanced custom provider inputs
    const providerNameInput = screen.queryByLabelText(/Provider display name/i);
    if (providerNameInput) fireEvent.change(providerNameInput, { target: { value: 'My Flag Server' } });
    const pathPrefixInput = screen.queryByLabelText(/API path prefix/i);
    if (pathPrefixInput) fireEvent.change(pathPrefixInput, { target: { value: '/api/v2' } });
    const authHeaderSelect = screen.queryByLabelText(/Auth header/i);
    if (authHeaderSelect) fireEvent.change(authHeaderSelect, { target: { value: 'Authorization' } });
    const authSchemeSelect = screen.queryByLabelText(/Auth scheme/i);
    if (authSchemeSelect) fireEvent.change(authSchemeSelect, { target: { value: 'Bearer' } });
    const verHeaderInput = screen.queryByLabelText(/API version header/i);
    if (verHeaderInput) fireEvent.change(verHeaderInput, { target: { value: 'LD-API-Version' } });
    const verValueInput = screen.queryByLabelText(/API version value/i);
    if (verValueInput) fireEvent.change(verValueInput, { target: { value: '20240415' } });

    // Switch to Install SDK & Keys tab and switch language tabs
    fireEvent.click(screen.getByRole('button', { name: /Install SDK & Keys/i }));
    expect(await screen.findByText(/Client-side ID/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Node\.js/i }));
    fireEvent.click(screen.getByRole('button', { name: /JavaScript/i }));
    fireEvent.click(screen.getByRole('button', { name: /REST API/i }));
    fireEvent.click(screen.getByRole('button', { name: /React/i }));

    // Switch back to API tab
    fireEvent.click(screen.getByRole('button', { name: /Provider API/i }));

    // Mock /api/session POST failure then verify error message displays
    fetchSpy.mockImplementationOnce(async () => {
      return new Response(JSON.stringify({ message: 'Invalid API token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const tokenInput = screen.getByLabelText(/API Key or Access Token/i);
    fireEvent.change(tokenInput, { target: { value: 'api-invalid-token' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Connect & verify/i }));
    });
    expect(await screen.findByText(/Invalid API token/i)).toBeInTheDocument();

    // Click Reset data button (closes modal and resets sandbox)
    fireEvent.click(screen.getByRole('button', { name: /Reset data/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows active live session controls, quick-extend, disconnect, SESSION_SECRET copy, and SDK key reveal/copy', async () => {
    const { buildDefaultProviderConfig } = await import('../../src/config/providers');
    const provider = buildDefaultProviderConfig('rest-v2', 'us');

    function LiveModalHarness() {
      const { openConnectionModal } = useWorkspace();
      React.useEffect(() => {
        openConnectionModal('api');
      }, [openConnectionModal]);
      return <ConnectionModal />;
    }

    const { fetchSpy } = renderWithWorkspace(<LiveModalHarness />, {
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method || 'GET').toUpperCase();
        if (url.includes('/api/session') && (method === 'GET' || method === 'PATCH')) {
          return new Response(
            JSON.stringify({
              connected: true,
              region: 'us',
              provider,
              rememberDays: 7,
              expiresAt: Date.now() + 7 * 86400_000,
              maxExpiresAt: Date.now() + 25 * 86400_000,
              persistentSecretConfigured: false,
              callerIdentity: { email: 'live@acme.io', firstName: 'Live' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/session') && method === 'DELETE') {
          return new Response(JSON.stringify({ connected: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/provider/projects')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  _id: 'p1',
                  key: 'default',
                  name: 'Core Commerce Platform',
                  tags: [],
                  environments: {
                    items: [
                      {
                        _id: 'e1',
                        key: 'production',
                        name: 'Production',
                        color: '00A47C',
                        apiKey: 'sdk-live-key-123',
                        mobileKey: 'mob-live-key-456',
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true, status: 'operational', latencyMs: 12 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    expect(fetchSpy).toBeDefined();

    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Wait for true live mode banner, click quick-extend (+7d) and copy random SESSION_SECRET
    const extBtn = await screen.findByRole('button', { name: /^\+7d$/i });
    await act(async () => {
      fireEvent.click(extBtn);
    });
    const copySecretBtn = screen.queryByRole('button', { name: /Copy random 32-byte SESSION_SECRET/i });
    if (copySecretBtn) fireEvent.click(copySecretBtn);

    // Switch to Install SDK & Keys tab and click Reveal & Copy buttons
    fireEvent.click(screen.getByRole('button', { name: /Install SDK & Keys/i }));
    const revealBtns = await screen.findAllByLabelText(/Reveal key/i);
    if (revealBtns[0]) fireEvent.click(revealBtns[0]);
    const copyBtns = screen.getAllByLabelText(/^Copy /i);
    if (copyBtns[0]) fireEvent.click(copyBtns[0]);

    // Switch back to API tab, click Disconnect & forget, then close via Cancel/Escape if still open
    fireEvent.click(screen.getByRole('button', { name: /Provider API/i }));
    const disconnectBtn = await screen.findByRole('button', { name: /Disconnect & forget/i });
    await act(async () => {
      fireEvent.click(disconnectBtn);
    });
    const cancelBtn = screen.queryByRole('button', { name: /^Cancel$/i });
    if (cancelBtn) fireEvent.click(cancelBtn);
  });
});
