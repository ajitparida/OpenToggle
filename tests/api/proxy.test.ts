// @vitest-environment node
import dns from 'node:dns/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDefaultServerProviderConfig } from '../../api/_lib/providers';
import {
  CLIENT_CSRF_HEADER,
  CLIENT_CSRF_VALUE,
  createSessionPayload,
  DEV_SESSION_COOKIE_NAME,
  IDLE_REFRESH_THROTTLE_MS,
  sealSession,
  SESSION_EXPIRES_AT_HEADER,
} from '../../api/_lib/sessionCrypto';
import { handleProviderProxyRequest } from '../../api/_lib/proxyHandler';
import proxyHandler from '../../api/proxy';

let proxyIpCounter = 1;
function makeProxyReq(opts: {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  ip?: string;
}): IncomingMessage & { body?: unknown } {
  return {
    method: opts.method ?? 'GET',
    url: opts.url,
    headers: {
      host: 'localhost:3000',
      ...(opts.headers ?? {}),
    },
    body: opts.body,
    socket: { remoteAddress: opts.ip ?? `198.51.100.${(proxyIpCounter++ % 220) + 1}` },
  } as unknown as IncomingMessage & { body?: unknown };
}

function makeProxyRes() {
  const headers: Record<string, string | string[]> = {};
  let body = '';
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk?: string) {
      body = chunk ?? '';
    },
  } as unknown as ServerResponse;
  return {
    res,
    headers,
    getText: () => body,
    getJson: () => (body ? JSON.parse(body) : null),
  };
}

describe('api/proxy', () => {
  const savedEnv = { ...process.env };
  let validCookie: string;

  beforeEach(() => {
    process.env.SESSION_SECRET = 'proxy-test-primary-secret-at-least-32-chars!!';
    delete process.env.K_SERVICE;
    delete process.env.APP_URL;
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }] as never);
    const payload = createSessionPayload(
      'api-proxy-secret-123456',
      buildDefaultServerProviderConfig('rest-v2', 'us'),
      7
    );
    validCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(payload)}`;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  const authHeaders = () => ({
    origin: 'http://localhost:3000',
    [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
    cookie: validCookie,
  });

  it('routes /api/session and /api/health and prevents __route query hijack on proxy requests', async () => {
    // Direct __route=health works
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const healthRes = makeProxyRes();
    await proxyHandler(makeProxyReq({ url: '/api/proxy?__route=health' }), healthRes.res);
    expect(healthRes.res.statusCode).toBe(200);
    expect(healthRes.getJson().status).toBe('operational');

    // Direct __route=session works
    const sessRes = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/proxy?__route=session',
        headers: { origin: 'http://localhost:3000', [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE },
      }),
      sessRes.res
    );
    expect(sessRes.res.statusCode).toBe(200);
    expect(sessRes.getJson().connected).toBe(false);

    // Hijack attempt with __proxy_path + __route=health must NOT route to health
    const hijackRes = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ url: '/api/proxy?__proxy_path=flags/p1&__route=health' }),
      hijackRes.res
    );
    expect(hijackRes.res.statusCode).toBe(403);
    expect(hijackRes.getJson().code).toBe('csrf_rejected');
  });

  it('rejects disallowed methods, missing CSRF, missing/expired session, DNS blocks, and unsafe/disallowed paths', async () => {
    const r405 = makeProxyRes();
    await proxyHandler(makeProxyReq({ method: 'OPTIONS', url: '/api/provider/projects' }), r405.res);
    expect(r405.res.statusCode).toBe(405);

    const r401 = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/provider/projects',
        headers: { origin: 'http://localhost:3000', [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE },
      }),
      r401.res
    );
    expect(r401.res.statusCode).toBe(401);

    // Expired/corrupt cookie clears cookie
    const rExpired = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/provider/projects',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie: `${DEV_SESSION_COOKIE_NAME}=invalid-token`,
        },
      }),
      rExpired.res
    );
    expect(rExpired.res.statusCode).toBe(401);
    expect(rExpired.headers['set-cookie']).toBeDefined();

    // Private DNS target blocked
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 }] as never);
    const rDns = makeProxyRes();
    await proxyHandler(makeProxyReq({ url: '/api/provider/projects', headers: authHeaders() }), rDns.res);
    expect(rDns.res.statusCode).toBe(403);
    expect(rDns.getJson().code).toBe('blocked_provider_host');

    // Full URL in path blocked
    const rFullUrl = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ url: '/api/proxy?__proxy_path=https://evil.com/p', headers: authHeaders() }),
      rFullUrl.res
    );
    expect(rFullUrl.res.statusCode).toBe(400);

    // Malformed percent encoding blocked
    const rBadEnc = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ url: '/api/proxy?__proxy_path=flags/%E0%A4%A', headers: authHeaders() }),
      rBadEnc.res
    );
    expect(rBadEnc.res.statusCode).toBe(400);

    // Path traversal blocked
    const rTrav = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ url: '/api/proxy?__proxy_path=flags/p/%2e%2e/tokens', headers: authHeaders() }),
      rTrav.res
    );
    expect(rTrav.res.statusCode).toBe(400);

    // Disallowed endpoint blocked
    const rNotAllowed = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ url: '/api/proxy?__proxy_path=tokens', headers: authHeaders() }),
      rNotAllowed.res
    );
    expect(rNotAllowed.res.statusCode).toBe(403);
  });

  it('forwards allowed GET and PATCH requests, clamps params, refreshes idle cookie, and handles 204/3xx/401/HTML/oversize', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. Successful GET with clamped segments limit & rate-limit headers
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [{ key: 'seg1' }] }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-global-remaining': '95',
        },
      })
    );
    const rGet = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/proxy?__proxy_path=segments/proj1/prod&limit=500&__route=ignored',
        headers: authHeaders(),
      }),
      rGet.res
    );
    expect(rGet.res.statusCode).toBe(200);
    expect(rGet.headers['x-ratelimit-global-remaining']).toBe('95');
    const calledUrl = String(fetchSpy.mock.calls[0][0]);
    expect(calledUrl).toContain('limit=50');
    expect(calledUrl).not.toContain('__route');

    // 2. PATCH with semanticpatch + sliding idle session refresh
    const base30 = createSessionPayload('api-proxy-secret-123456', buildDefaultServerProviderConfig('rest-v2', 'us'), 30);
    const stalePayload = {
      ...base30,
      idleExp: Date.now() + 3 * 24 * 60 * 60 * 1000,
      lastRefreshAt: Date.now() - IDLE_REFRESH_THROTTLE_MS - 10_000,
    };
    const staleCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(stalePayload)}`;
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ key: 'flag1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const rPatch = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'PATCH',
        url: '/api/provider/flags/proj1/flag1',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie: staleCookie,
          'content-type': 'application/json; domain-model=launchdarkly.semanticpatch',
          'x-provider-beta': 'true',
        },
        body: { environmentKey: 'prod', instructions: [{ kind: 'turnFlagOn' }] },
      }),
      rPatch.res
    );
    expect(rPatch.res.statusCode).toBe(200);
    expect(rPatch.headers[SESSION_EXPIRES_AT_HEADER]).toBeDefined();

    // 3. 204 No Content
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const r204 = makeProxyRes();
    await proxyHandler(
      makeProxyReq({ method: 'DELETE', url: '/api/provider/flags/proj1/flag1', headers: authHeaders() }),
      r204.res
    );
    expect(r204.res.statusCode).toBe(204);

    // 4. 302 redirect -> 502 unexpected_redirect (including body.cancel rejection fallback)
    fetchSpy.mockResolvedValueOnce({
      status: 302,
      ok: false,
      headers: new Headers({ location: 'https://evil.com' }),
      body: { cancel: () => Promise.reject(new Error('stream closed')) },
    } as unknown as Response);
    const r302 = makeProxyRes();
    await proxyHandler(makeProxyReq({ url: '/api/provider/projects', headers: authHeaders() }), r302.res);
    expect(r302.res.statusCode).toBe(502);
    expect(r302.getJson().code).toBe('unexpected_redirect');

    // 5. Upstream 401 HTML -> revokes session, clears cookie & returns formatted JSON
    const revokePayload = createSessionPayload('api-live-html-401', buildDefaultServerProviderConfig('rest-v2', 'us'), 1);
    const revokeCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(revokePayload)}`;
    fetchSpy.mockResolvedValueOnce(
      new Response('<html><body>Unauthorized</body></html>', {
        status: 401,
        headers: { 'content-type': 'text/html' },
      })
    );
    const r401Html = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/provider/projects',
        headers: { ...authHeaders(), cookie: revokeCookie },
      }),
      r401Html.res
    );
    expect(r401Html.res.statusCode).toBe(401);
    expect(r401Html.headers['set-cookie']).toBeDefined();
    expect(r401Html.getJson().code).toBe('unauthorized');

    // 6. Oversized upstream response -> 502 upstream_response_too_large
    fetchSpy.mockResolvedValueOnce(
      new Response('ok', { status: 200, headers: { 'content-length': String(12 * 1024 * 1024) } })
    );
    const rTooLarge = makeProxyRes();
    await proxyHandler(makeProxyReq({ url: '/api/provider/projects', headers: authHeaders() }), rTooLarge.res);
    expect(rTooLarge.res.statusCode).toBe(502);
    expect(rTooLarge.getJson().code).toBe('upstream_response_too_large');

    // 7. Network error sanitized
    fetchSpy.mockRejectedValueOnce(new Error('socket hang up api-secret99999'));
    const rNetErr = makeProxyRes();
    await proxyHandler(makeProxyReq({ url: '/api/provider/projects', headers: authHeaders() }), rNetErr.res);
    expect(rNetErr.res.statusCode).toBe(502);
    expect(rNetErr.getJson().message).not.toContain('secret99999');

    // 8. PATCH with application/json-patch+json + embedded refresh header (requires ALLOW_EMBEDDED_TOKEN_FALLBACK=true)
    process.env.ALLOW_EMBEDDED_IFRAME = 'true';
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ key: 'flag1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const rEmbNoFallback = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'PATCH',
        url: '/api/provider/flags/proj1/flag1',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie: staleCookie,
          'sec-fetch-dest': 'iframe',
          'content-type': 'application/json-patch+json',
        },
        body: [{ op: 'replace', path: '/name', value: 'New' }],
      }),
      rEmbNoFallback.res
    );
    expect(rEmbNoFallback.res.statusCode).toBe(200);
    expect(rEmbNoFallback.headers['x-ft-session-refresh']).toBeUndefined();

    process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK = 'true';
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ key: 'flag1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const rEmb = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'PATCH',
        url: '/api/provider/flags/proj1/flag1',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie: staleCookie,
          'sec-fetch-dest': 'iframe',
          'content-type': 'application/json-patch+json',
        },
        body: [{ op: 'replace', path: '/name', value: 'New' }],
      }),
      rEmb.res
    );
    expect(rEmb.res.statusCode).toBe(200);
    expect(rEmb.headers['x-ft-session-refresh']).toBeDefined();
    delete process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK;
    delete process.env.ALLOW_EMBEDDED_IFRAME;

    // 9. Oversized request body -> 413 payload_too_large
    const r413 = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'POST',
        url: '/api/provider/flags/proj1',
        headers: authHeaders(),
        body: 'x'.repeat(2 * 1024 * 1024 + 32),
      }),
      r413.res
    );
    expect(r413.res.statusCode).toBe(413);
    expect(r413.getJson().code).toBe('payload_too_large');
  });

  it('skips fabricated Express empty JSON bodies on bodyless POST and clamps /auditlog limits', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Express bodyless POST (express.json sets req.body = {} without Content-Type/Content-Length)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ key: 'prod', apiKey: 'sdk-new' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const rRotate = makeProxyRes();
    await handleProviderProxyRequest(
      makeProxyReq({
        method: 'POST',
        url: '/projects/proj1/environments/prod/apiKey',
        headers: authHeaders(),
        body: {},
      }),
      rRotate.res,
      { expressParsed: true }
    );
    expect(rRotate.res.statusCode).toBe(200);
    const rotateInit = fetchSpy.mock.calls[0][1] as RequestInit;
    expect(rotateInit.body).toBeUndefined();

    // Express POST with explicit JSON body still forwards body & clamps /auditlog?limit=500 -> 20
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const rAudit = makeProxyRes();
    await handleProviderProxyRequest(
      makeProxyReq({
        method: 'POST',
        url: '/auditlog?limit=500',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: [{ effect: 'allow', resources: ['proj/p1:env/prod:flag/*'], actions: ['*'] }],
      }),
      rAudit.res,
      { expressParsed: true }
    );
    expect(rAudit.res.statusCode).toBe(200);
    expect(String(fetchSpy.mock.calls[1][0])).toContain('limit=20');
    const auditInit = fetchSpy.mock.calls[1][1] as RequestInit;
    expect(typeof auditInit.body).toBe('string');
  });

  it('blocks duplicate proxy path params, Express query path overrides, single-dot segments, and malformed upstream rate-limit headers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Duplicate __proxy_path parameter pollution rejected
    const rDup = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/proxy?__proxy_path=projects&__proxy_path=flags/p1',
        headers: authHeaders(),
      }),
      rDup.res
    );
    expect(rDup.res.statusCode).toBe(400);
    expect(rDup.getJson().code).toBe('invalid_path');

    // Mixed __proxy_path and __ld_path rejected
    const rMixed = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/proxy?__proxy_path=projects&__ld_path=flags/p1',
        headers: authHeaders(),
      }),
      rMixed.res
    );
    expect(rMixed.res.statusCode).toBe(400);

    // Single-dot segment cannot bypass DELETE /flags/{proj} allowlist restriction
    const rDotParam = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'DELETE',
        url: '/api/proxy?__proxy_path=flags/proj1/.',
        headers: authHeaders(),
      }),
      rDotParam.res
    );
    expect(rDotParam.res.statusCode).toBe(400);
    expect(rDotParam.getJson().code).toBe('invalid_path');

    const rDotPath = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        method: 'DELETE',
        url: '/api/provider/flags/proj1/.',
        headers: authHeaders(),
      }),
      rDotPath.res
    );
    expect(rDotPath.res.statusCode).toBe(403);
    expect(rDotPath.getJson().code).toBe('path_not_allowed');

    // Express ignores client-supplied __proxy_path query override and strips it before forwarding
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-global-remaining': 'not-a-number',
          'x-ratelimit-route-remaining': '42',
          'retry-after': 'bad;header=value',
        },
      })
    );
    const rExpressOverride = makeProxyRes();
    await handleProviderProxyRequest(
      makeProxyReq({
        url: '/projects?__proxy_path=auditlog',
        headers: authHeaders(),
      }),
      rExpressOverride.res,
      { expressParsed: true }
    );
    expect(rExpressOverride.res.statusCode).toBe(200);
    const forwardedUrl = String(fetchSpy.mock.calls[0][0]);
    expect(forwardedUrl).toMatch(/\/api\/v2\/projects$/);
    expect(forwardedUrl).not.toContain('__proxy_path');
    expect(rExpressOverride.headers['x-ratelimit-global-remaining']).toBeUndefined();
    expect(rExpressOverride.headers['x-ratelimit-route-remaining']).toBe('42');
    expect(rExpressOverride.headers['retry-after']).toBeUndefined();
  });

  it('revokes session server-side on upstream 401 so replayed cookie is blocked immediately (M2)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
    const payload = createSessionPayload('api-proxy-401-revoke', provider, 1);
    const cookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(payload)}`;

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'unauthorized', message: 'Token revoked' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    );

    const rFirst = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/provider/projects',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie,
        },
      }),
      rFirst.res
    );
    expect(rFirst.res.statusCode).toBe(401);

    // Replaying the same cookie MUST be rejected locally with session_revoked (zero upstream fetches)
    const fetchCount = fetchSpy.mock.calls.length;
    const rReplay = makeProxyRes();
    await proxyHandler(
      makeProxyReq({
        url: '/api/provider/projects',
        headers: {
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie,
        },
      }),
      rReplay.res
    );
    expect(rReplay.res.statusCode).toBe(401);
    expect(rReplay.getJson().code).toBe('session_revoked');
    expect(fetchSpy.mock.calls.length).toBe(fetchCount);
  });
});
