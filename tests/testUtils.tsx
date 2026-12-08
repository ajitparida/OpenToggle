import { render, type RenderOptions } from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { ToastProvider } from '../src/context/ToastContext';
import { WorkspaceProvider } from '../src/context/WorkspaceContext';
import { sandboxEngine } from '../src/services/sandboxEngine';
import { queryCache } from '../src/utils/queryCache';

export function mockDefaultApiFetch() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/session')) {
      return new Response(
        JSON.stringify({
          connected: false,
          persistentSecretConfigured: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/health')) {
      return new Response(
        JSON.stringify({
          status: 'operational',
          region: 'us',
          providerId: 'rest-v2',
          providerName: 'LaunchDarkly / REST v2',
          mode: 'sandbox',
          httpStatus: 200,
          latencyMs: 24,
          checkedAt: Date.now(),
          message: 'API reachable',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

export function resetSandboxState() {
  sandboxEngine.reset();
  queryCache.clear();
}

export function renderWithWorkspace(
  ui: React.ReactElement,
  options?: Omit<RenderOptions, 'wrapper'> & {
    fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  }
) {
  resetSandboxState();
  const { fetchImpl, ...renderOptions } = options || {};
  const fetchSpy = fetchImpl
    ? vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl)
    : mockDefaultApiFetch();
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <WorkspaceProvider>{children}</WorkspaceProvider>
  );
  return {
    fetchSpy,
    ...render(ui, { wrapper: Wrapper, ...renderOptions }),
  };
}

export function renderWithToast(
  ui: React.ReactElement,
  options?: Omit<RenderOptions, 'wrapper'>
) {
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <ToastProvider>{children}</ToastProvider>
  );
  return render(ui, { wrapper: Wrapper, ...options });
}
