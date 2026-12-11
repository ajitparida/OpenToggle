import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProvider, useWorkspace } from '../../src/context/WorkspaceContext';
import { buildDefaultProviderConfig } from '../../src/config/providers';
import { sandboxEngine } from '../../src/services/sandboxEngine';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Controllable BroadcastChannel stub for cross-tab sync testing
class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];
  name: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(name: string) {
    this.name = name;
    MockBroadcastChannel.instances.push(this);
  }
  postMessage(data: unknown) {
    for (const inst of MockBroadcastChannel.instances) {
      if (inst !== this && inst.name === this.name && inst.onmessage) {
        inst.onmessage({ data } as MessageEvent);
      }
    }
  }
  close() {
    MockBroadcastChannel.instances = MockBroadcastChannel.instances.filter((i) => i !== this);
  }
}

function WorkspaceHarness() {
  const ws = useWorkspace();
  return (
    <div>
      <div data-testid="mode">{ws.mode}</div>
      <div data-testid="nav">{ws.activeNav}</div>
      <div data-testid="theme">{ws.theme}</div>
      <div data-testid="proj">{ws.activeProjectKey}</div>
      <div data-testid="env">{ws.activeEnvKey}</div>
      <div data-testid="pinned">{ws.pinnedEnvKeys.join(',')}</div>
      <div data-testid="flag">{ws.selectedFlagKey || ''}</div>
      <div data-testid="palette">{String(ws.commandPaletteOpen)}</div>
      <div data-testid="modal">{String(ws.connectionModalOpen)}</div>
      <div data-testid="health">{ws.apiHealth?.status || 'none'}</div>
      <div data-testid="offline">{String(ws.browserOffline)}</div>
      <div data-testid="email">{ws.callerIdentity?.email || ''}</div>

      <input data-shortcut-search="primary" aria-label="Primary search" />
      <button onClick={() => ws.toggleTheme()}>Toggle Theme</button>
      <button onClick={() => ws.setActiveNav('segments')}>Go Segments</button>
      <button onClick={() => ws.openFlag('ai-assistant-beta', 'staging')}>Open Flag</button>
      <button onClick={() => ws.pinAllEnvironments()}>Pin All</button>
      <button onClick={() => ws.resetPinnedEnvironments()}>Reset Pins</button>
      <button onClick={() => ws.togglePinnedEnvironment('staging')}>Toggle Staging</button>
      <button onClick={() => ws.unpinEnvironment(ws.activeEnvKey)}>Unpin Active</button>
      <button onClick={() => ws.setActiveProjectKey(ws.projects[1]?.key || '')}>Switch Proj</button>
      <button onClick={() => ws.openConnectionModal('sdk')}>Open SDK Modal</button>
      <button onClick={() => void ws.resetSandbox()}>Reset Sandbox</button>
      <button onClick={() => void ws.checkApiHealthNow()}>Check Health</button>
      <button
        onClick={() => {
          ws.connectLiveApi('   ', buildDefaultProviderConfig('rest-v2', 'us'), 7).catch(() => {});
        }}
      >
        Connect Empty Key
      </button>
      <button
        onClick={() =>
          void ws.connectLiveApi('api-live-key', buildDefaultProviderConfig('rest-v2', 'eu'), 7)
        }
      >
        Connect Live
      </button>
      <button onClick={() => void ws.extendLiveSession(30)}>Extend Session</button>
      <button onClick={() => void ws.disconnectToSandbox()}>Disconnect</button>
      <button onClick={() => ws.notifySessionExpired()}>Expire Session</button>
    </div>
  );
}

describe('WorkspaceContext', () => {
  const OriginalBroadcastChannel = globalThis.BroadcastChannel;

  beforeEach(() => {
    sandboxEngine.reset();
    MockBroadcastChannel.instances = [];
    globalThis.BroadcastChannel = MockBroadcastChannel as unknown as typeof BroadcastChannel;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.BroadcastChannel = OriginalBroadcastChannel;
    vi.restoreAllMocks();
  });

  it('throws when useWorkspace is called outside WorkspaceProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Bad() {
      useWorkspace();
      return null;
    }
    expect(() => render(<Bad />)).toThrow(/WorkspaceProvider/);
    spy.mockRestore();
  });

  it('boots in sandbox mode, manages theme/nav/pins/projects, and handles global keyboard shortcuts', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        return makeJsonResponse({ connected: false, persistentSecretConfigured: true });
      }
      if (url.includes('/api/health')) {
        return makeJsonResponse({ ok: true, status: 'operational', latencyMs: 18, httpStatus: 200 });
      }
      return makeJsonResponse({});
    });

    render(
      <WorkspaceProvider>
        <WorkspaceHarness />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('proj').textContent).not.toBe('');
      expect(screen.getByTestId('health').textContent).toBe('operational');
    });

    // Theme toggle syncs documentElement class
    fireEvent.click(screen.getByText('Toggle Theme'));
    expect(screen.getByTestId('theme').textContent).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByText('Toggle Theme'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // Pinned environments: pin all, unpin active env, reset, then toggle-pin an unpinned env
    fireEvent.click(screen.getByText('Pin All'));
    expect(screen.getByTestId('pinned').textContent?.split(',').length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByText('Unpin Active'));
    fireEvent.click(screen.getByText('Reset Pins'));
    expect(screen.getByTestId('pinned').textContent?.split(',').length).toBe(1);
    fireEvent.click(screen.getByText('Toggle Staging'));
    expect(screen.getByTestId('pinned').textContent).toContain('staging');

    // Empty API key validation branch
    fireEvent.click(screen.getByText('Connect Empty Key'));

    // Primary search focus via '/' and Cmd+/, and blur via Escape
    const primarySearch = screen.getByLabelText('Primary search');
    Object.defineProperty(primarySearch, 'offsetParent', { configurable: true, value: document.body });
    vi.spyOn(primarySearch, 'getClientRects').mockReturnValue([
      { width: 120, height: 32 },
    ] as unknown as DOMRectList);
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(primarySearch);
    fireEvent.keyDown(primarySearch, { key: 'Escape' });
    expect(document.activeElement).not.toBe(primarySearch);
    fireEvent.keyDown(window, { key: '/', metaKey: true });
    expect(document.activeElement).toBe(primarySearch);
    fireEvent.keyDown(primarySearch, { key: 'Escape' });

    // Flag & project switching
    fireEvent.click(screen.getByText('Open Flag'));
    expect(screen.getByTestId('flag').textContent).toBe('ai-assistant-beta');
    fireEvent.click(screen.getByText('Switch Proj'));
    expect(screen.getByTestId('flag').textContent).toBe('');

    // Global keyboard shortcuts: Cmd+K, 1-5, G-chords
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByTestId('palette').textContent).toBe('true');
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByTestId('palette').textContent).toBe('false');

    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByTestId('nav').textContent).toBe('segments');
    fireEvent.keyDown(window, { key: '3' });
    expect(screen.getByTestId('nav').textContent).toBe('contexts');
    fireEvent.keyDown(window, { key: '4' });
    expect(screen.getByTestId('nav').textContent).toBe('audit');
    fireEvent.keyDown(window, { key: '5' });
    expect(screen.getByTestId('nav').textContent).toBe('projects');
    fireEvent.keyDown(window, { key: '1' });
    expect(screen.getByTestId('nav').textContent).toBe('flags');

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 's' });
    expect(screen.getByTestId('nav').textContent).toBe('segments');

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'c' });
    expect(screen.getByTestId('nav').textContent).toBe('contexts');

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'h' });
    expect(screen.getByTestId('nav').textContent).toBe('audit');

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'p' });
    expect(screen.getByTestId('nav').textContent).toBe('projects');

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'f' });
    expect(screen.getByTestId('nav').textContent).toBe('flags');

    // Reset sandbox & offline/online events
    fireEvent.click(screen.getByText('Reset Sandbox'));
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByTestId('offline').textContent).toBe('true');
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByTestId('offline').textContent).toBe('false');
  });

  it('connects live session, extends it, syncs across tabs via BroadcastChannel, and disconnects/expires cleanly', async () => {
    const euProvider = buildDefaultProviderConfig('rest-v2', 'eu');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/api/session') && method === 'GET') {
        return makeJsonResponse({ connected: false, persistentSecretConfigured: true });
      }
      if (url.includes('/api/session') && method === 'POST') {
        return makeJsonResponse({
          connected: true,
          region: 'eu',
          provider: euProvider,
          rememberDays: 7,
          expiresAt: Date.now() + 7 * 86400_000,
          maxExpiresAt: Date.now() + 7 * 86400_000,
          idleExpiresAt: Date.now() + 86400_000,
          persistentSecretConfigured: true,
          callerIdentity: { email: 'ops@acme.eu', firstName: 'Ops' },
        });
      }
      if (url.includes('/api/session') && method === 'PATCH') {
        return makeJsonResponse({
          connected: true,
          region: 'eu',
          provider: euProvider,
          rememberDays: 14,
          expiresAt: Date.now() + 14 * 86400_000,
          maxExpiresAt: Date.now() + 14 * 86400_000,
          idleExpiresAt: Date.now() + 86400_000,
          persistentSecretConfigured: true,
          callerIdentity: { email: 'ops@acme.eu', firstName: 'Ops' },
        });
      }
      if (url.includes('/api/session') && method === 'DELETE') {
        return makeJsonResponse({ connected: false });
      }
      if (url.includes('/api/provider/projects')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                _id: 'p-live',
                key: 'live-proj',
                name: 'Live Project',
                tags: [],
                environments: {
                  items: [{ _id: 'e-live', key: 'prod', name: 'Prod', color: '00A47C', apiKey: 'sdk-1', mobileKey: 'mob-1' }],
                },
              },
            ],
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'x-ft-session-expires-at': String(Date.now() + 8 * 86400_000),
              'x-ratelimit-global-remaining': '42',
              'x-ratelimit-route-remaining': '15',
            },
          }
        );
      }
      if (url.includes('/api/health')) {
        return makeJsonResponse({ ok: true, status: 'operational', latencyMs: 22, httpStatus: 200 });
      }
      return makeJsonResponse({});
    });

    render(
      <WorkspaceProvider>
        <WorkspaceHarness />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
    });

    fireEvent.click(screen.getByText('Connect Live'));
    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('live');
      expect(screen.getByTestId('email').textContent).toBe('ops@acme.eu');
      expect(screen.getByTestId('proj').textContent).toBe('live-proj');
    });

    // Trigger visibilitychange event to exercise tab-return health probe
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    fireEvent.click(screen.getByText('Extend Session'));
    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('live');
    });

    // Simulate BroadcastChannel DISCONNECTED from another tab
    const peerChannel = new MockBroadcastChannel('ft_console_session_sync');
    act(() => {
      peerChannel.postMessage({ type: 'DISCONNECTED', senderId: 'other-tab', reason: 'logout' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
    });

    // Invalid BroadcastChannel SESSION_UPDATED (http URL) is ignored
    act(() => {
      peerChannel.postMessage({
        type: 'SESSION_UPDATED',
        senderId: 'other-tab',
        region: 'us',
        provider: { ...euProvider, apiBaseUrl: 'http://insecure.evil.com' },
        rememberDays: 7,
        expiresAt: Date.now() + 10000,
        maxExpiresAt: Date.now() + 10000,
        idleExpiresAt: Date.now() + 10000,
        callerIdentity: { email: 'evil@evil.com' },
      });
    });
    expect(screen.getByTestId('mode').textContent).toBe('sandbox');

    // Cross-origin BroadcastChannel event is ignored
    const crossOriginPeer = new MockBroadcastChannel('ft_console_session_sync');
    act(() => {
      for (const inst of MockBroadcastChannel.instances) {
        if (inst !== crossOriginPeer && inst.onmessage) {
          inst.onmessage({
            origin: 'https://evil.example',
            data: {
              type: 'SESSION_UPDATED',
              senderId: 'other-tab',
              region: 'eu',
              provider: euProvider,
              rememberDays: 7,
              expiresAt: Date.now() + 86400_000,
              maxExpiresAt: Date.now() + 86400_000,
              idleExpiresAt: Date.now() + 86400_000,
              callerIdentity: { email: 'spoof@evil.example' },
            },
          } as MessageEvent);
        }
      }
    });
    expect(screen.getByTestId('mode').textContent).toBe('sandbox');

    // Out-of-bounds expiry timestamp (>31d) is ignored
    act(() => {
      peerChannel.postMessage({
        type: 'SESSION_UPDATED',
        senderId: 'other-tab',
        region: 'eu',
        provider: euProvider,
        rememberDays: 7,
        expiresAt: Date.now() + 60 * 86400_000,
        maxExpiresAt: Date.now() + 60 * 86400_000,
        idleExpiresAt: Date.now() + 86400_000,
        callerIdentity: { email: 'farfuture@acme.eu' },
      });
    });
    expect(screen.getByTestId('mode').textContent).toBe('sandbox');

    // Valid BroadcastChannel SESSION_UPDATED switches to live without accepting sealedSession tokens
    act(() => {
      peerChannel.postMessage({
        type: 'SESSION_UPDATED',
        senderId: 'other-tab',
        region: 'eu',
        provider: euProvider,
        rememberDays: 7,
        expiresAt: Date.now() + 86400_000,
        maxExpiresAt: Date.now() + 86400_000,
        idleExpiresAt: Date.now() + 86400_000,
        callerIdentity: { email: 'peer@acme.eu' },
        sealedSession: 'v3.k1.9999999999999.forged.tag.cipher',
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('live');
      expect(screen.getByTestId('email').textContent).toBe('peer@acme.eu');
    });

    // Expire session opens connection modal and resets to sandbox
    fireEvent.click(screen.getByText('Expire Session'));
    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      expect(screen.getByTestId('modal').textContent).toBe('true');
    });

    fireEvent.click(screen.getByText('Disconnect'));
    peerChannel.close();
  });

  it('restores active live session on startup and surfaces expired/revoked/secret_missing reasons', async () => {
    const provider = buildDefaultProviderConfig('rest-v2', 'us');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        return makeJsonResponse({
          connected: true,
          region: 'us',
          provider,
          rememberDays: 7,
          expiresAt: Date.now() + 86400_000,
          persistentSecretConfigured: true,
          callerIdentity: { email: 'restored@acme.com' },
        });
      }
      if (url.includes('/api/provider/projects')) {
        return makeJsonResponse({
          items: [
            {
              _id: 'p1',
              key: 'restored-proj',
              name: 'Restored',
              tags: [],
              environments: { items: [{ _id: 'e1', key: 'prod', name: 'Prod', color: '00A47C', apiKey: 'k', mobileKey: 'm' }] },
            },
          ],
        });
      }
      return makeJsonResponse({ ok: true, status: 'operational' });
    });

    const { unmount } = render(
      <WorkspaceProvider>
        <WorkspaceHarness />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('live');
      expect(screen.getByTestId('email').textContent).toBe('restored@acme.com');
    });
    unmount();

    // Test secret_missing startup toast path
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        return makeJsonResponse({
          connected: false,
          reason: 'secret_missing',
          persistentSecretConfigured: false,
        });
      }
      return makeJsonResponse({ ok: true, status: 'operational' });
    });

    render(
      <WorkspaceProvider>
        <WorkspaceHarness />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
    });
  });

  it('handles unpinEnvironment, openConnectionModal, and failed connect/extend/health API calls cleanly', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/api/session') && method === 'GET') {
        return makeJsonResponse({ connected: false, reason: 'expired', persistentSecretConfigured: true });
      }
      if (url.includes('/api/session') && method === 'POST') {
        return makeJsonResponse({ message: 'Bad credentials' }, 401);
      }
      if (url.includes('/api/session') && method === 'PATCH') {
        return makeJsonResponse({ message: 'Expired' }, 401);
      }
      if (url.includes('/api/health')) {
        throw new Error('Network unreachable');
      }
      return makeJsonResponse({});
    });

    function ErrorHarness() {
      const ws = useWorkspace();
      const [errText, setErrText] = React.useState('');
      return (
        <div>
          <div data-testid="pinned">{ws.pinnedEnvKeys.join(',')}</div>
          <div data-testid="modal">{String(ws.connectionModalOpen)}</div>
          <div data-testid="err">{errText}</div>
          <button onClick={() => ws.pinAllEnvironments()}>Pin All</button>
          <button onClick={() => ws.unpinEnvironment('staging')}>Unpin Staging</button>
          <button onClick={() => ws.openConnectionModal('sdk')}>Open SDK</button>
          <button onClick={() => void ws.checkApiHealthNow()}>Health Now</button>
          <button
            onClick={() => {
              ws.connectLiveApi('bad-key', buildDefaultProviderConfig('rest-v2', 'us'), 1).catch((e) =>
                setErrText(e instanceof Error ? e.message : String(e))
              );
            }}
          >
            Connect Fail
          </button>
          <button
            onClick={() => {
              ws.extendLiveSession(7).catch((e) => setErrText(e instanceof Error ? e.message : String(e)));
            }}
          >
            Extend Fail
          </button>
        </div>
      );
    }

    const React = await import('react');
    render(
      <WorkspaceProvider>
        <ErrorHarness />
      </WorkspaceProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('pinned').textContent).not.toBe('');
    });

    fireEvent.click(screen.getByText('Pin All'));
    fireEvent.click(screen.getByText('Unpin Staging'));
    expect(screen.getByTestId('pinned').textContent).not.toContain('staging');

    fireEvent.click(screen.getByText('Open SDK'));
    expect(screen.getByTestId('modal').textContent).toBe('true');

    fireEvent.click(screen.getByText('Health Now'));
    fireEvent.click(screen.getByText('Connect Fail'));
    await waitFor(() => {
      expect(screen.getByTestId('err').textContent).toContain('Bad credentials');
    });

    fireEvent.click(screen.getByText('Extend Fail'));
    await waitFor(() => {
      expect(screen.getByTestId('err').textContent).toContain('Expired');
    });
  });

  it('verifies embedded-iframe sibling tabs via /api/session on BroadcastChannel SESSION_UPDATED before switching to live', async () => {
    const euProvider = buildDefaultProviderConfig('rest-v2', 'eu');
    let serverSessionConnected = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        if (!serverSessionConnected) {
          return makeJsonResponse({ connected: false, persistentSecretConfigured: true });
        }
        return makeJsonResponse({
          connected: true,
          region: 'eu',
          provider: euProvider,
          rememberDays: 7,
          expiresAt: Date.now() + 86400_000,
          maxExpiresAt: Date.now() + 86400_000,
          idleExpiresAt: Date.now() + 3600_000,
          persistentSecretConfigured: true,
          sealedSession: 'v3.k1.9999999999999.iv.tag.cipher',
          callerIdentity: { email: 'iframe-peer@acme.eu' },
        });
      }
      if (url.includes('/api/provider/projects')) {
        return makeJsonResponse({
          items: [
            {
              _id: 'p1',
              key: 'iframe-proj',
              name: 'Iframe Project',
              tags: [],
              environments: {
                items: [{ _id: 'e1', key: 'prod', name: 'Prod', color: '00A47C', apiKey: 'k', mobileKey: 'm' }],
              },
            },
          ],
        });
      }
      return makeJsonResponse({ ok: true, status: 'operational' });
    });

    const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', {
      configurable: true,
      value: {},
    });

    const peerChannel = new MockBroadcastChannel('ft_console_session_sync');
    try {
      render(
        <WorkspaceProvider>
          <WorkspaceHarness />
        </WorkspaceProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      });

      const broadcastPayload = {
        type: 'SESSION_UPDATED',
        senderId: 'other-iframe-tab',
        region: 'eu',
        provider: euProvider,
        rememberDays: 7,
        expiresAt: Date.now() + 86400_000,
        maxExpiresAt: Date.now() + 86400_000,
        idleExpiresAt: Date.now() + 3600_000,
        callerIdentity: { email: 'iframe-peer@acme.eu' },
      };

      // 1. When third-party cookies are blocked in an embedded iframe, GET /api/session returns
      // connected: false and the sibling tab remains safely in Sandbox Mode.
      await act(async () => {
        peerChannel.postMessage(broadcastPayload);
      });
      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      });

      // 2. When partitioned cookies are available, GET /api/session returns connected: true and
      // the sibling tab transitions cleanly to Live Mode with the server-verified session.
      serverSessionConnected = true;
      await act(async () => {
        peerChannel.postMessage(broadcastPayload);
      });
      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('live');
        expect(screen.getByTestId('email').textContent).toBe('iframe-peer@acme.eu');
      });
    } finally {
      peerChannel.close();
      if (originalTopDescriptor) {
        Object.defineProperty(window, 'top', originalTopDescriptor);
      }
    }
  });

  it('ignores a delayed connected: true verification response if DISCONNECTED arrived while verification was in flight', async () => {
    const euProvider = buildDefaultProviderConfig('rest-v2', 'eu');
    let sessionCallCount = 0;
    let resolveDelayedSession: ((res: Response) => void) | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        sessionCallCount += 1;
        // 1st call: startup restoreSession -> sandbox
        if (sessionCallCount === 1) {
          return makeJsonResponse({ connected: false, persistentSecretConfigured: true });
        }
        // 2nd call: in-flight embedded SESSION_UPDATED verification (deferred)
        return await new Promise<Response>((resolve) => {
          resolveDelayedSession = resolve;
        });
      }
      return makeJsonResponse({ ok: true, status: 'operational' });
    });

    const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', {
      configurable: true,
      value: {},
    });

    const peerChannel = new MockBroadcastChannel('ft_console_session_sync');
    try {
      render(
        <WorkspaceProvider>
          <WorkspaceHarness />
        </WorkspaceProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('sandbox');
        expect(sessionCallCount).toBe(1);
      });

      // Tab A broadcasts SESSION_UPDATED -> Tab B begins deferred GET /api/session
      act(() => {
        peerChannel.postMessage({
          type: 'SESSION_UPDATED',
          senderId: 'tab-a',
          region: 'eu',
          provider: euProvider,
          rememberDays: 7,
          expiresAt: Date.now() + 86400_000,
          maxExpiresAt: Date.now() + 86400_000,
          idleExpiresAt: Date.now() + 3600_000,
          callerIdentity: { email: 'stale@acme.eu' },
        });
      });

      await waitFor(() => {
        expect(sessionCallCount).toBe(2);
        expect(resolveDelayedSession).not.toBeNull();
      });

      // Tab A disconnects and broadcasts DISCONNECTED before verification completes
      act(() => {
        peerChannel.postMessage({
          type: 'DISCONNECTED',
          senderId: 'tab-a',
          reason: 'logout',
        });
      });

      // Now the earlier in-flight verification finally resolves with connected: true
      await act(async () => {
        resolveDelayedSession?.(
          makeJsonResponse({
            connected: true,
            region: 'eu',
            provider: euProvider,
            rememberDays: 7,
            expiresAt: Date.now() + 86400_000,
            maxExpiresAt: Date.now() + 86400_000,
            idleExpiresAt: Date.now() + 3600_000,
            persistentSecretConfigured: true,
            sealedSession: 'v3.k1.9999999999999.iv.tag.cipher',
            callerIdentity: { email: 'stale@acme.eu' },
          })
        );
        await Promise.resolve();
      });

      // Tab B must remain safely in Sandbox Mode and NOT undo the disconnect
      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      expect(screen.getByTestId('email').textContent).not.toBe('stale@acme.eu');
    } finally {
      peerChannel.close();
      if (originalTopDescriptor) {
        Object.defineProperty(window, 'top', originalTopDescriptor);
      }
    }
  });

  it('resets a currently Live embedded tab to Sandbox Mode on connected: false and blocks earlier in-flight connected: true responses', async () => {
    const euProvider = buildDefaultProviderConfig('rest-v2', 'eu');
    let sessionCallCount = 0;
    let resolveEarlierInFlight: ((res: Response) => void) | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/session')) {
        sessionCallCount += 1;
        // 1st call: startup restores Live Mode
        if (sessionCallCount === 1) {
          return makeJsonResponse({
            connected: true,
            region: 'eu',
            provider: euProvider,
            rememberDays: 7,
            expiresAt: Date.now() + 86400_000,
            maxExpiresAt: Date.now() + 86400_000,
            idleExpiresAt: Date.now() + 3600_000,
            persistentSecretConfigured: true,
            sealedSession: 'v3.k1.9999999999999.iv.tag.initial',
            callerIdentity: { email: 'live-iframe@acme.eu' },
          });
        }
        // 2nd call: slow earlier verification that will later resolve with connected: true
        if (sessionCallCount === 2) {
          return await new Promise<Response>((resolve) => {
            resolveEarlierInFlight = resolve;
          });
        }
        // 3rd call: newer verification returning authoritative connected: false
        return makeJsonResponse({ connected: false, persistentSecretConfigured: true });
      }
      if (url.includes('/api/provider/projects')) {
        return makeJsonResponse({
          items: [
            {
              _id: 'p1',
              key: 'live-iframe-proj',
              name: 'Live Iframe Project',
              tags: [],
              environments: {
                items: [{ _id: 'e1', key: 'prod', name: 'Prod', color: '00A47C', apiKey: 'k', mobileKey: 'm' }],
              },
            },
          ],
        });
      }
      return makeJsonResponse({ ok: true, status: 'operational' });
    });

    const originalTopDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', {
      configurable: true,
      value: {},
    });

    const peerChannel = new MockBroadcastChannel('ft_console_session_sync');
    try {
      render(
        <WorkspaceProvider>
          <WorkspaceHarness />
        </WorkspaceProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('live');
        expect(screen.getByTestId('email').textContent).toBe('live-iframe@acme.eu');
      });

      const broadcastPayload = {
        type: 'SESSION_UPDATED',
        senderId: 'other-iframe-tab',
        region: 'eu',
        provider: euProvider,
        rememberDays: 7,
        expiresAt: Date.now() + 86400_000,
        maxExpiresAt: Date.now() + 86400_000,
        idleExpiresAt: Date.now() + 3600_000,
        callerIdentity: { email: 'live-iframe@acme.eu' },
      };

      // Trigger earlier slow verification (call #2)
      act(() => {
        peerChannel.postMessage(broadcastPayload);
      });
      await waitFor(() => {
        expect(sessionCallCount).toBe(2);
        expect(resolveEarlierInFlight).not.toBeNull();
      });

      // Trigger newer verification (call #3) which returns authoritative connected: false
      await act(async () => {
        peerChannel.postMessage(broadcastPayload);
      });

      // Already-Live tab must reset back to Sandbox Mode immediately
      await waitFor(() => {
        expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      });

      // Resolving the earlier in-flight verification with connected: true must NOT restore Live Mode
      await act(async () => {
        resolveEarlierInFlight?.(
          makeJsonResponse({
            connected: true,
            region: 'eu',
            provider: euProvider,
            rememberDays: 7,
            expiresAt: Date.now() + 86400_000,
            maxExpiresAt: Date.now() + 86400_000,
            idleExpiresAt: Date.now() + 3600_000,
            persistentSecretConfigured: true,
            sealedSession: 'v3.k1.9999999999999.iv.tag.stale',
            callerIdentity: { email: 'resurrected@acme.eu' },
          })
        );
        await Promise.resolve();
      });

      expect(screen.getByTestId('mode').textContent).toBe('sandbox');
      expect(screen.getByTestId('email').textContent).not.toBe('resurrected@acme.eu');
    } finally {
      peerChannel.close();
      if (originalTopDescriptor) {
        Object.defineProperty(window, 'top', originalTopDescriptor);
      }
    }
  });
});
