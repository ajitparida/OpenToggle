// @vitest-environment node
import dns from 'node:dns/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleHealthCheckRequest } from '../../api/_lib/healthCheck';
import { buildDefaultServerProviderConfig } from '../../api/_lib/providers';
import {
  CLIENT_CSRF_HEADER,
  CLIENT_CSRF_VALUE,
  createSessionPayload,
  DEV_SESSION_COOKIE_NAME,
  sealSession,
} from '../../api/_lib/sessionCrypto';

let ipCounter = 1;
function createMockReq(overrides?: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  ip?: string;
}): IncomingMessage {
  const remoteAddress = overrides?.ip ?? `198.51.100.${(ipCounter++ % 240) + 1}`;
  return {
    method: overrides?.method ?? 'GET',
    url: overrides?.url ?? '/api/health',
    headers: {
      host: 'localhost:3000',
      ...(overrides?.headers ?? {}),
    },
    socket: { remoteAddress },
  } as unknown as IncomingMessage;
}

function createMockRes() {
  const headers: Record<string, string | string[]> = {};
  let body = '';
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
    },
    end(chunk?: string) {
      body = chunk ?? '';
    },
  } as unknown as ServerResponse;
  return {
    res,
    headers,
    getBody: () => JSON.parse(body),
  };
}

describe('api/_lib/healthCheck', () => {
  beforeEach(() => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }] as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects non-GET methods with 405', async () => {
    const req = createMockReq({ method: 'POST' });
    const { res, getBody } = createMockRes();
    await handleHealthCheckRequest(req, res);
    expect(res.statusCode).toBe(405);
    expect(getBody().code).toBe('method_not_allowed');
  });

  it('reports operational on 200 unauthenticated probe (US & EU)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const req = createMockReq({ url: '/api/health?region=eu&provider=rest-v2' });
    const { res, getBody } = createMockRes();
    await handleHealthCheckRequest(req, res);

    expect(res.statusCode).toBe(200);
    const body = getBody();
    expect(body.ok).toBe(true);
    expect(body.status).toBe('operational');
    expect(body.region).toBe('eu');
    expect(body.authenticated).toBe(false);
  });

  it('treats 401 on unauthenticated provider without public endpoint (flagsmith) as operational', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('auth required', { status: 401 }));
    const req = createMockReq({ url: '/api/health?provider=flagsmith' });
    const { res, getBody } = createMockRes();
    await handleHealthCheckRequest(req, res);

    const body = getBody();
    expect(body.ok).toBe(true);
    expect(body.status).toBe('operational');
    expect(body.providerId).toBe('flagsmith');
  });

  it('reports unauthorized when authenticated session gets 401', async () => {
    const payload = createSessionPayload('api-live-token-1234', buildDefaultServerProviderConfig('rest-v2', 'us'), 1);
    const sealed = sealSession(payload);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

    const req = createMockReq({
      headers: {
        cookie: `${DEV_SESSION_COOKIE_NAME}=${sealed}`,
        origin: 'http://localhost:3000',
        [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
      },
    });
    const { res, getBody } = createMockRes();
    await handleHealthCheckRequest(req, res);

    const body = getBody();
    expect(body.authenticated).toBe(true);
    expect(body.ok).toBe(false);
    expect(body.status).toBe('unauthorized');
  });

  it('classifies 429, 3xx redirect, 500 server error, 404, DNS block, and timeouts accurately', async () => {
    const statuses: Array<[number, string, boolean]> = [
      [429, 'degraded', false],
      [302, 'degraded', false],
      [503, 'unreachable', false],
      [404, 'degraded', false],
    ];

    for (const [httpStatus, expectedStatus, expectedOk] of statuses) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: httpStatus }));
      const req = createMockReq();
      const { res, getBody } = createMockRes();
      await handleHealthCheckRequest(req, res);
      expect(getBody().status).toBe(expectedStatus);
      expect(getBody().ok).toBe(expectedOk);
    }

    // DNS failure
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never);
    const dnsReq = createMockReq();
    const dnsRes = createMockRes();
    await handleHealthCheckRequest(dnsReq, dnsRes.res);
    expect(dnsRes.getBody().status).toBe('unreachable');

    // Timeout error
    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(timeoutErr);
    const timeoutReq = createMockReq();
    const timeoutRes = createMockRes();
    await handleHealthCheckRequest(timeoutReq, timeoutRes.res);
    expect(timeoutRes.getBody().status).toBe('unreachable');
    expect(timeoutRes.getBody().message).toContain('timed out');

    // Network error
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED api-secret12345'));
    const netReq = createMockReq();
    const netRes = createMockRes();
    await handleHealthCheckRequest(netReq, netRes.res);
    expect(netRes.getBody().status).toBe('unreachable');
    expect(netRes.getBody().message).not.toContain('secret12345');
  });

  it('enforces per-IP health check rate limit after 30 requests', async () => {
    const sharedIp = '203.0.113.250';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('ok', { status: 200 }));

    for (let i = 0; i < 30; i += 1) {
      const req = createMockReq({ ip: sharedIp });
      const { res } = createMockRes();
      await handleHealthCheckRequest(req, res);
      expect(res.statusCode).toBe(200);
    }

    const req31 = createMockReq({ ip: sharedIp });
    const res31 = createMockRes();
    await handleHealthCheckRequest(req31, res31.res);
    expect(res31.res.statusCode).toBe(429);
    expect(res31.headers['retry-after']).toBeDefined();
  });
});
