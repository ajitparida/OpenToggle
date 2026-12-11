// @vitest-environment node
import dns from 'node:dns/promises';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDefaultServerProviderConfig } from '../../api/_lib/providers';
import {
  buildClearSessionCookieHeaders,
  buildRefreshedPayload,
  buildSetSessionCookieHeader,
  checkProxyRateLimit,
  checkSessionPatchRateLimit,
  checkSessionPostRateLimit,
  clampProviderQueryParams,
  CLIENT_CONTEXT_HEADER,
  CLIENT_CSRF_HEADER,
  CLIENT_CSRF_VALUE,
  computeEffectiveExpiry,
  createSessionPayload,
  DEV_SESSION_COOKIE_NAME,
  getClientIp,
  handleSessionRequest,
  IDLE_REFRESH_THROTTLE_MS,
  isAllowedProviderPath,
  isEmbeddedPreviewRequest,
  isHttpsRequest,
  isPersistentSecretRequired,
  isSealedTokenFallbackAllowed,
  isSessionRevoked,
  isUnsafeProxyPath,
  isValidApiKeyFormat,
  MAX_RATE_LIMIT_IPS,
  normalizeDurationDays,
  parseCookieValue,
  parseExtendDurationDays,
  readRawRequestBody,
  readSessionFromRequest,
  revokeSession,
  sanitizeErrorMessage,
  sanitizeRetryAfterHeader,
  SEALED_SESSION_HEADER,
  sealSession,
  SECURE_SESSION_COOKIE_NAME,
  shouldRefreshSessionCookie,
  unsealSession,
  verifyProviderCredentials,
  verifySameOriginRequest,
} from '../../api/_lib/sessionCrypto';

let ipSeed = 1;
function makeReq(opts?: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawStream?: string;
  ip?: string;
}): IncomingMessage & { body?: unknown } {
  const ip = opts?.ip ?? `198.51.100.${(ipSeed++ % 240) + 1}`;
  if (opts?.rawStream !== undefined) {
    const stream = Readable.from([Buffer.from(opts.rawStream)]) as unknown as IncomingMessage & {
      body?: unknown;
    };
    stream.method = opts.method ?? 'POST';
    stream.url = opts.url ?? '/api/session';
    stream.headers = { host: 'localhost:3000', ...(opts.headers ?? {}) };
    (stream as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: ip };
    return stream;
  }
  return {
    method: opts?.method ?? 'GET',
    url: opts?.url ?? '/api/session',
    headers: { host: 'localhost:3000', ...(opts?.headers ?? {}) },
    body: opts?.body,
    socket: { remoteAddress: ip },
  } as unknown as IncomingMessage & { body?: unknown };
}

function makeRes() {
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
  return { res, headers, getJson: () => (body ? JSON.parse(body) : null) };
}

const SAME_ORIGIN_HEADERS = {
  origin: 'http://localhost:3000',
  [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
};

describe('api/_lib/sessionCrypto', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.SESSION_SECRET = 'test-primary-session-secret-at-least-32-chars!!';
    process.env.SESSION_SECRET_KID = 'k1';
    delete process.env.SESSION_SECRET_PREVIOUS;
    delete process.env.SESSION_SECRET_PREVIOUS_KID;
    delete process.env.K_SERVICE;
    delete process.env.APP_URL;
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    delete process.env.ALLOW_EMBEDDED_IFRAME;
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }] as never);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  describe('pure helpers & redaction', () => {
    it('redacts tokens, bearer headers, and API key headers from error strings', () => {
      const msg = sanitizeErrorMessage(
        'err api-secret12345 sdk-99887766 mob-11223344 ser.abcdef1234 *:*.unleash12345 Bearer jwtToken99 X-API-Key: topSecretKey'
      );
      expect(msg).not.toContain('secret12345');
      expect(msg).not.toContain('99887766');
      expect(msg).not.toContain('11223344');
      expect(msg).not.toContain('abcdef1234');
      expect(msg).not.toContain('unleash12345');
      expect(msg).not.toContain('jwtToken99');
      expect(msg).not.toContain('topSecretKey');
    });

    it('normalizes durations, validates API key format, and parses cookies', () => {
      expect(normalizeDurationDays(0)).toBe(0);
      expect(normalizeDurationDays(7)).toBe(7);
      expect(normalizeDurationDays(30)).toBe(30);
      expect(normalizeDurationDays(99)).toBe(1);

      expect(parseExtendDurationDays(1)).toBe(1);
      expect(parseExtendDurationDays(7)).toBe(7);
      expect(parseExtendDurationDays(30)).toBe(30);
      expect(parseExtendDurationDays(0)).toBeNull();

      expect(isValidApiKeyFormat('api-valid-key-123456')).toBe(true);
      expect(isValidApiKeyFormat('')).toBe(false);
      expect(isValidApiKeyFormat('bad\nnewline-token')).toBe(false);
      expect(isValidApiKeyFormat('api-key-with-emoji-🔑')).toBe(false);
      expect(isValidApiKeyFormat('x'.repeat(513))).toBe(false);
      expect(isValidApiKeyFormat(123)).toBe(false);

      expect(parseCookieValue('a=1; ft_console_session=abc=1; b=2', DEV_SESSION_COOKIE_NAME)).toBe(
        'abc=1'
      );
      expect(parseCookieValue(undefined, DEV_SESSION_COOKIE_NAME)).toBeNull();
    });

    it('validates proxy paths and clamps query parameters', () => {
      expect(isUnsafeProxyPath('/flags/proj/my-flag')).toBe(false);
      expect(isUnsafeProxyPath('https://evil.com/x')).toBe(true);
      expect(isUnsafeProxyPath('/flags/../admin')).toBe(true);
      expect(isUnsafeProxyPath('/flags/proj/.')).toBe(true);
      expect(isUnsafeProxyPath('/./projects')).toBe(true);
      expect(isUnsafeProxyPath('/flags//double')).toBe(true);
      expect(isUnsafeProxyPath('/flags/user@host')).toBe(true);
      expect(isUnsafeProxyPath('/flags/a\\b')).toBe(true);
      expect(isUnsafeProxyPath('/flags/%2e%2e/admin')).toBe(true);
      expect(isUnsafeProxyPath('/flags/%252e%252e/admin')).toBe(true);
      expect(isUnsafeProxyPath('/flags/\x00null')).toBe(true);

      expect(sanitizeRetryAfterHeader('120')).toBe('120');
      expect(sanitizeRetryAfterHeader('Wed, 21 Oct 2026 07:28:00 GMT')).toBe('Wed, 21 Oct 2026 07:28:00 GMT');
      expect(sanitizeRetryAfterHeader('bad;injected=1')).toBeNull();
      expect(sanitizeRetryAfterHeader('')).toBeNull();

      expect(isAllowedProviderPath('GET', '/projects')).toBe(true);
      expect(isAllowedProviderPath('PATCH', '/flags/proj1/flag1')).toBe(true);
      expect(isAllowedProviderPath('DELETE', '/auditlog')).toBe(false);
      expect(isAllowedProviderPath('GET', '/tokens')).toBe(false);

      const segParams = new URLSearchParams({ limit: '500' });
      clampProviderQueryParams('GET', '/segments/p1/prod', segParams);
      expect(segParams.get('limit')).toBe('50');

      const negSegParams = new URLSearchParams({ limit: '-5' });
      clampProviderQueryParams('GET', '/segments/p1/prod', negSegParams);
      expect(negSegParams.get('limit')).toBe('50');

      const okSegParams = new URLSearchParams({ limit: '12.9' });
      clampProviderQueryParams('GET', '/segments/p1/prod', okSegParams);
      expect(okSegParams.get('limit')).toBe('12');

      const auditHigh = new URLSearchParams({ limit: '500' });
      clampProviderQueryParams('GET', '/auditlog', auditHigh);
      expect(auditHigh.get('limit')).toBe('20');

      const auditNeg = new URLSearchParams({ limit: '-3' });
      clampProviderQueryParams('POST', '/auditlog', auditNeg);
      expect(auditNeg.get('limit')).toBe('0');

      const auditNan = new URLSearchParams({ limit: 'abc' });
      clampProviderQueryParams('GET', '/auditlog', auditNan);
      expect(auditNan.get('limit')).toBe('20');

      const auditOk = new URLSearchParams({ limit: '15.8' });
      clampProviderQueryParams('POST', '/auditlog', auditOk);
      expect(auditOk.get('limit')).toBe('15');
    });
  });

  describe('sealSession, unsealSession & key rotation', () => {
    it('seals, unseals, and rotates sessions seamlessly with SESSION_SECRET_PREVIOUS', () => {
      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
      const payload = createSessionPayload('api-live-secret-987654', provider, 7);
      const sealed = sealSession(payload);

      const opened = unsealSession(sealed);
      expect(opened).not.toBeNull();
      expect(opened?.payload.apiKey).toBe('api-live-secret-987654');
      expect(opened?.rotatedKey).toBe(false);

      // Rotate primary secret and keep previous secret
      process.env.SESSION_SECRET_PREVIOUS = process.env.SESSION_SECRET;
      process.env.SESSION_SECRET_PREVIOUS_KID = 'k1';
      process.env.SESSION_SECRET = 'brand-new-rotated-primary-secret-32-chars!!';
      process.env.SESSION_SECRET_KID = 'k2';

      const rotated = unsealSession(sealed);
      expect(rotated).not.toBeNull();
      expect(rotated?.rotatedKey).toBe(true);
      expect(rotated?.payload.apiKey).toBe('api-live-secret-987654');

      // Tampered token rejected
      expect(unsealSession(`${sealed}tampered`)).toBeNull();
      expect(unsealSession('invalid')).toBeNull();

      // Expired payload rejected
      const expiredPayload = { ...payload, exp: Date.now() - 10_000 };
      const expiredSealed = sealSession(expiredPayload);
      expect(unsealSession(expiredSealed)).toBeNull();
    });

    it('detects when sliding idle refresh is needed and builds refreshed payload & cookie headers', () => {
      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
      const payload = createSessionPayload('api-live-secret-987654', provider, 30);
      const stalePayload = {
        ...payload,
        idleExp: Date.now() + 3 * 24 * 60 * 60 * 1000,
        lastRefreshAt: Date.now() - IDLE_REFRESH_THROTTLE_MS - 5_000,
      };
      const sealed = sealSession(stalePayload);

      const req = makeReq({
        headers: { cookie: `${DEV_SESSION_COOKIE_NAME}=${sealed}` },
      });
      const readRes = readSessionFromRequest(req);
      expect(readRes.session?.apiKey).toBe('api-live-secret-987654');
      expect(shouldRefreshSessionCookie(readRes)).toBe(true);

      const refreshed = buildRefreshedPayload(stalePayload);
      expect(computeEffectiveExpiry(refreshed)).toBeGreaterThan(computeEffectiveExpiry(stalePayload));

      const httpsCookie = buildSetSessionCookieHeader(sealed, refreshed, true, false);
      expect(httpsCookie).toContain(SECURE_SESSION_COOKIE_NAME);
      expect(httpsCookie).toContain('HttpOnly');
      expect(httpsCookie).toContain('SameSite=Lax');

      const embeddedCookie = buildSetSessionCookieHeader(sealed, refreshed, true, true);
      expect(embeddedCookie).toContain('SameSite=None');
      expect(embeddedCookie).toContain('Partitioned');

      const clearHeaders = buildClearSessionCookieHeaders(true, true);
      expect(clearHeaders.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('proxy header trust, same-origin checks & rate limits', () => {
    it('rejects spoofed proxy headers when not in trusted proxy runtime and trusts them when configured', () => {
      const req = makeReq({
        headers: {
          'x-forwarded-host': 'ais-dev-fake.run.app',
          'x-forwarded-proto': 'https',
          'x-forwarded-for': '1.2.3.4',
        },
        ip: '203.0.113.77',
      });
      expect(isEmbeddedPreviewRequest(req)).toBe(false);
      expect(isHttpsRequest(req)).toBe(false);
      expect(getClientIp(req)).toBe('203.0.113.77');

      process.env.TRUST_PROXY = 'true';
      expect(isHttpsRequest(req)).toBe(true);
      expect(getClientIp(req)).toBe('1.2.3.4');

      // M3: Spoofed X-Real-IP must be ignored in favor of rightmost X-Forwarded-For hop
      const spoofedRealIpReq = makeReq({
        headers: {
          'x-real-ip': '198.51.100.99',
          'x-forwarded-for': '203.0.113.10, 198.51.100.42',
        },
        ip: '127.0.0.1',
      });
      expect(getClientIp(spoofedRealIpReq)).toBe('198.51.100.42');

      process.env.ALLOW_EMBEDDED_IFRAME = 'true';
      expect(isEmbeddedPreviewRequest(makeReq({ headers: { 'sec-fetch-dest': 'iframe' } }))).toBe(true);
      // M1: Spoofed client context headers must NOT enable embedded mode or sealed token fallback
      expect(
        isEmbeddedPreviewRequest(makeReq({ headers: { [CLIENT_CONTEXT_HEADER]: 'embedded' } }))
      ).toBe(false);
      expect(
        isSealedTokenFallbackAllowed(makeReq({ headers: { 'sec-fetch-dest': 'iframe' } }))
      ).toBe(false);
      process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK = 'true';
      expect(
        isSealedTokenFallbackAllowed(makeReq({ headers: { 'sec-fetch-dest': 'iframe' } }))
      ).toBe(true);
      delete process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK;
      delete process.env.ALLOW_EMBEDDED_IFRAME;
    });

    it('enforces CSRF header, Origin, Referer, and Sec-Fetch-Site rules', () => {
      expect(verifySameOriginRequest(makeReq()).ok).toBe(false);
      expect(
        verifySameOriginRequest(
          makeReq({ headers: { [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE, origin: 'https://evil.test' } })
        ).ok
      ).toBe(false);
      expect(
        verifySameOriginRequest(
          makeReq({ headers: { [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE, referer: 'https://evil.test/x' } })
        ).ok
      ).toBe(false);
      expect(
        verifySameOriginRequest(
          makeReq({ headers: { [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE, 'sec-fetch-site': 'cross-site' } })
        ).ok
      ).toBe(false);
      expect(verifySameOriginRequest(makeReq({ headers: SAME_ORIGIN_HEADERS })).ok).toBe(true);

      // Reject HTTP Origin/Referer downgrade when request is over HTTPS
      process.env.TRUST_PROXY = 'true';
      expect(
        verifySameOriginRequest(
          makeReq({
            headers: {
              host: 'app.example.com',
              'x-forwarded-proto': 'https',
              [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
              origin: 'http://app.example.com',
            },
          })
        ).ok
      ).toBe(false);
      expect(
        verifySameOriginRequest(
          makeReq({
            headers: {
              host: 'app.example.com',
              'x-forwarded-proto': 'https',
              [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
              referer: 'http://app.example.com/flags',
            },
          })
        ).ok
      ).toBe(false);
      expect(
        verifySameOriginRequest(
          makeReq({
            headers: {
              host: 'app.example.com',
              'x-forwarded-proto': 'https',
              [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
              origin: 'https://app.example.com',
            },
          })
        ).ok
      ).toBe(true);
      delete process.env.TRUST_PROXY;
    });

    it('reads raw request bodies from pre-parsed body, stream, and rejects oversized payloads', async () => {
      expect(await readRawRequestBody(makeReq({ body: { a: 1 } }))).toBe('{"a":1}');
      expect(await readRawRequestBody(makeReq({ body: 'hello' }))).toBe('hello');
      expect(await readRawRequestBody(makeReq({ rawStream: '{"ok":true}' }))).toBe('{"ok":true}');
      await expect(
        readRawRequestBody(makeReq({ rawStream: 'x'.repeat(2 * 1024 * 1024 + 16) }))
      ).rejects.toThrow('PAYLOAD_TOO_LARGE');
    });

    it('enforces rate limits on session POST, PATCH, and proxy requests', () => {
      const ipPost = '198.51.100.201';
      for (let i = 0; i < 8; i++) {
        expect(checkSessionPostRateLimit(makeReq({ ip: ipPost })).allowed).toBe(true);
      }
      expect(checkSessionPostRateLimit(makeReq({ ip: ipPost })).allowed).toBe(false);

      const ipPatch = '198.51.100.202';
      for (let i = 0; i < 15; i++) {
        expect(checkSessionPatchRateLimit(makeReq({ ip: ipPatch })).allowed).toBe(true);
      }
      expect(checkSessionPatchRateLimit(makeReq({ ip: ipPatch })).allowed).toBe(false);

      const ipProxy = '198.51.100.203';
      for (let i = 0; i < 180; i++) {
        expect(checkProxyRateLimit(makeReq({ ip: ipProxy })).allowed).toBe(true);
      }
      expect(checkProxyRateLimit(makeReq({ ip: ipProxy })).allowed).toBe(false);
    });
  });

  describe('verifyProviderCredentials & handleSessionRequest', () => {
    it('verifies credentials with member identity, fallback endpoint, and error statuses', async () => {
      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ memberId: 'm1', tokenName: 'Prod Token' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ _id: 'm1', firstName: 'Jane', lastName: 'Doe', email: 'jane@acme.io', role: 'admin' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      const id = await verifyProviderCredentials('api-token-123456', provider);
      expect(id.email).toBe('jane@acme.io');
      expect(id.tokenName).toBe('Prod Token');

      // 404 on primary -> 200 on fallback
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      const fallbackId = await verifyProviderCredentials('api-token-123456', provider);
      expect(fallbackId.tokenName).toContain('LaunchDarkly');

      // 401 unauthorized
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('denied', { status: 401 }));
      await expect(verifyProviderCredentials('api-bad-123456', provider)).rejects.toMatchObject({
        status: 401,
      });

      // 429 rate limited
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('slow down', { status: 429, headers: { 'retry-after': '12' } })
      );
      await expect(verifyProviderCredentials('api-token-123456', provider)).rejects.toMatchObject({
        status: 429,
        retryAfter: '12',
      });
    });

    it('handles GET, POST, PATCH, DELETE, and 405 on /api/session', async () => {
      // GET without CSRF -> 403
      const r403 = makeRes();
      await handleSessionRequest(makeReq({ method: 'GET' }), r403.res);
      expect(r403.res.statusCode).toBe(403);

      // GET with no cookie -> connected: false
      const rNoCookie = makeRes();
      await handleSessionRequest(makeReq({ method: 'GET', headers: SAME_ORIGIN_HEADERS }), rNoCookie.res);
      expect(rNoCookie.res.statusCode).toBe(200);
      expect(rNoCookie.getJson().connected).toBe(false);

      // POST valid -> sets encrypted cookie
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ email: 'dev@acme.io', firstName: 'Dev' }), { status: 200 })
      );
      const rPost = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          headers: SAME_ORIGIN_HEADERS,
          body: { apiKey: 'api-live-token-12345678', provider: { providerId: 'rest-v2', region: 'us' }, rememberDays: 7 },
        }),
        rPost.res
      );
      expect(rPost.res.statusCode).toBe(200);
      expect(rPost.getJson().connected).toBe(true);
      expect(rPost.headers['set-cookie']).toBeDefined();
      const setCookie = String(rPost.headers['set-cookie']);
      const cookiePair = setCookie.split(';')[0];

      // GET with valid cookie -> connected: true
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ email: 'dev@acme.io' }), { status: 200 })
      );
      const rGetValid = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'GET', headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair } }),
        rGetValid.res
      );
      expect(rGetValid.getJson().connected).toBe(true);

      // GET when upstream returns 401 -> revokes session & clears cookie
      const revGetCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(
        createSessionPayload('api-get-401-token', buildDefaultServerProviderConfig('rest-v2', 'us'), 1)
      )}`;
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('revoked', { status: 401 }));
      const rRevoked = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'GET', headers: { ...SAME_ORIGIN_HEADERS, cookie: revGetCookie } }),
        rRevoked.res
      );
      expect(rRevoked.getJson()).toMatchObject({ connected: false, reason: 'revoked' });

      // PATCH valid session -> extends by 30 days
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ email: 'dev@acme.io' }), { status: 200 })
      );
      const rPatch = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair },
          body: { rememberDays: 30 },
        }),
        rPatch.res
      );
      expect(rPatch.res.statusCode).toBe(200);
      expect(rPatch.getJson().rememberDays).toBe(30);

      // PATCH invalid duration -> 400
      const rBadDur = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair },
          body: { rememberDays: 0 },
        }),
        rBadDur.res
      );
      expect(rBadDur.res.statusCode).toBe(400);

      // M1: Embedded header fallback is rejected with ALLOW_EMBEDDED_IFRAME alone and requires explicit opt-in
      process.env.ALLOW_EMBEDDED_IFRAME = 'true';
      const embeddedPayload = createSessionPayload(
        'api-embedded-123456',
        buildDefaultServerProviderConfig('rest-v2', 'us'),
        1
      );
      const embeddedSealed = sealSession(embeddedPayload);
      const blockedRead = readSessionFromRequest(
        makeReq({
          headers: {
            [SEALED_SESSION_HEADER]: embeddedSealed,
            'sec-fetch-dest': 'iframe',
            [CLIENT_CONTEXT_HEADER]: 'embedded',
          },
        })
      );
      expect(blockedRead.session).toBeNull();

      process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK = 'true';
      const embeddedRead = readSessionFromRequest(
        makeReq({ headers: { [SEALED_SESSION_HEADER]: embeddedSealed, 'sec-fetch-dest': 'iframe' } })
      );
      expect(embeddedRead.session?.apiKey).toBe('api-embedded-123456');
      delete process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK;
      delete process.env.ALLOW_EMBEDDED_IFRAME;

      // DELETE -> clears cookie and revokes session server-side
      const rDel = makeRes();
      await handleSessionRequest(makeReq({ method: 'DELETE', headers: SAME_ORIGIN_HEADERS }), rDel.res);
      expect(rDel.res.statusCode).toBe(200);
      expect(rDel.getJson().connected).toBe(false);

      // PUT -> 405
      const r405 = makeRes();
      await handleSessionRequest(makeReq({ method: 'PUT', headers: SAME_ORIGIN_HEADERS }), r405.res);
      expect(r405.res.statusCode).toBe(405);
    });

    it('covers verifyProviderCredentials error/fallback branches and pre-parsed Buffer/oversized body', async () => {
      // Pre-parsed Buffer body & oversized pre-parsed string
      expect(await readRawRequestBody(makeReq({ body: Buffer.from('buf-ok', 'utf8') }))).toBe('buf-ok');
      await expect(
        readRawRequestBody(makeReq({ body: 'a'.repeat(2 * 1024 * 1024 + 10) }))
      ).rejects.toThrow('PAYLOAD_TOO_LARGE');

      // Invalid provider URL & blocked DNS host
      const badUrlProvider = { ...buildDefaultServerProviderConfig('rest-v2', 'us'), apiBaseUrl: 'http://bad.test' };
      await expect(verifyProviderCredentials('api-123456', badUrlProvider)).rejects.toMatchObject({
        status: 400,
        code: 'invalid_provider_url',
      });

      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
      vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never);
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({
        status: 400,
        code: 'blocked_provider_host',
      });

      // Non-rest-v2 provider ok
      const fsProvider = buildDefaultServerProviderConfig('flagsmith', 'us');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
      const fsId = await verifyProviderCredentials('ser.validtoken123', fsProvider);
      expect(fsId.role).toBe('api');

      // Member lookup fails (non-ok and network throw) + invalid primary JSON fallback
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ memberId: 'm2', tokenName: 'T2' }), { status: 200 }))
        .mockResolvedValueOnce(new Response('nope', { status: 403 }));
      const mFail = await verifyProviderCredentials('api-123456', provider);
      expect(mFail.tokenName).toBe('T2');

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(JSON.stringify({ memberId: 'm3', tokenName: 'T3' }), { status: 200 }))
        .mockRejectedValueOnce(new Error('timeout'));
      const mThrow = await verifyProviderCredentials('api-123456', provider);
      expect(mThrow.tokenName).toBe('T3');

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('not-json', { status: 200 }));
      const badJsonId = await verifyProviderCredentials('api-123456', provider);
      expect(badJsonId.role).toBe('api');

      // Fallback 401, 429, 403, and primary 500
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
        .mockResolvedValueOnce(new Response('unauth', { status: 401 }));
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({ status: 401 });

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
        .mockResolvedValueOnce(new Response('slow', { status: 429, headers: { 'retry-after': '5' } }));
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({
        status: 429,
        retryAfter: '5',
      });

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
        .mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({ status: 403 });

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('boom', { status: 500 }));
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({
        status: 500,
        code: 'verification_failed',
      });
    });

    it('covers handleSessionRequest GET reseal/500/invalid-cookie, POST/PATCH/DELETE error & rate-limit paths', async () => {
      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');

      // GET with corrupt cookie clears cookie and returns expired
      const rCorrupt = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'GET',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: `${DEV_SESSION_COOKIE_NAME}=bad-cookie` },
        }),
        rCorrupt.res
      );
      expect(rCorrupt.getJson()).toMatchObject({ connected: false, reason: 'expired' });
      expect(rCorrupt.headers['set-cookie']).toBeDefined();

      // GET with stale 30d cookie triggers reseal on both 200 and non-401 upstream error (500)
      const base30 = createSessionPayload('api-reseal-123456', provider, 30);
      const stale = {
        ...base30,
        idleExp: Date.now() + 3 * 24 * 60 * 60 * 1000,
        lastRefreshAt: Date.now() - IDLE_REFRESH_THROTTLE_MS - 5_000,
      };
      const staleCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(stale)}`;

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ email: 'r@acme.io' }), { status: 200 })
      );
      const rResealOk = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'GET', headers: { ...SAME_ORIGIN_HEADERS, cookie: staleCookie } }),
        rResealOk.res
      );
      expect(rResealOk.headers['set-cookie']).toBeDefined();
      expect(rResealOk.getJson().connected).toBe(true);

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('err', { status: 500 }));
      const rReseal500 = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'GET', headers: { ...SAME_ORIGIN_HEADERS, cookie: staleCookie } }),
        rReseal500.res
      );
      expect(rReseal500.headers['set-cookie']).toBeDefined();
      expect(rReseal500.getJson().connected).toBe(true);

      // POST CSRF reject -> 403
      const rPostCsrf = makeRes();
      await handleSessionRequest(makeReq({ method: 'POST', ip: '198.51.100.210' }), rPostCsrf.res);
      expect(rPostCsrf.res.statusCode).toBe(403);

      // POST invalid token -> 400
      const rPostBadKey = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'POST', ip: '198.51.100.211', headers: SAME_ORIGIN_HEADERS, body: { apiKey: '' } }),
        rPostBadKey.res
      );
      expect(rPostBadKey.res.statusCode).toBe(400);

      // POST invalid provider config -> 400
      const rPostBadProv = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.212',
          headers: SAME_ORIGIN_HEADERS,
          body: { apiKey: 'api-good-1234', provider: { providerId: 'custom', apiBaseUrl: 'http://nope.test' } },
        }),
        rPostBadProv.res
      );
      expect(rPostBadProv.res.statusCode).toBe(400);

      // POST invalid JSON -> 400
      const rPostBadJson = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.213',
          headers: SAME_ORIGIN_HEADERS,
          rawStream: '{bad-json',
        }),
        rPostBadJson.res
      );
      expect(rPostBadJson.res.statusCode).toBe(400);

      // POST upstream 429 -> 429 with Retry-After
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('slow', { status: 429, headers: { 'retry-after': '17' } })
      );
      const rPost429 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.214',
          headers: SAME_ORIGIN_HEADERS,
          body: { apiKey: 'api-good-1234', provider: { providerId: 'rest-v2', region: 'us' } },
        }),
        rPost429.res
      );
      expect(rPost429.res.statusCode).toBe(429);
      expect(rPost429.headers['retry-after']).toBe('17');

      // POST network throw -> 502
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network down'));
      const rPost502 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.215',
          headers: SAME_ORIGIN_HEADERS,
          body: { apiKey: 'api-good-1234', provider: { providerId: 'rest-v2', region: 'us' } },
        }),
        rPost502.res
      );
      expect(rPost502.res.statusCode).toBe(502);

      // POST rate limited -> 429
      const postRlIp = '198.51.100.216';
      for (let i = 0; i < 8; i++) checkSessionPostRateLimit(makeReq({ ip: postRlIp }));
      const rPostRl = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'POST', ip: postRlIp, headers: SAME_ORIGIN_HEADERS, body: { apiKey: 'x' } }),
        rPostRl.res
      );
      expect(rPostRl.res.statusCode).toBe(429);

      // PATCH CSRF reject -> 403
      const rPatchCsrf = makeRes();
      await handleSessionRequest(makeReq({ method: 'PATCH', ip: '198.51.100.220' }), rPatchCsrf.res);
      expect(rPatchCsrf.res.statusCode).toBe(403);

      // PATCH rate limited -> 429
      const patchRlIp = '198.51.100.221';
      for (let i = 0; i < 15; i++) checkSessionPatchRateLimit(makeReq({ ip: patchRlIp }));
      const rPatchRl = makeRes();
      await handleSessionRequest(
        makeReq({ method: 'PATCH', ip: patchRlIp, headers: SAME_ORIGIN_HEADERS }),
        rPatchRl.res
      );
      expect(rPatchRl.res.statusCode).toBe(429);

      // PATCH with invalid cookie -> 401 + clear cookie
      const rPatchNoSess = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.222',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: `${DEV_SESSION_COOKIE_NAME}=expired` },
        }),
        rPatchNoSess.res
      );
      expect(rPatchNoSess.res.statusCode).toBe(401);
      expect(rPatchNoSess.headers['set-cookie']).toBeDefined();

      // PATCH at 30d hard cap -> 400 max_lifetime_reached
      const nearCapPayload = { ...base30, maxExp: Date.now() + 10_000 };
      const rPatchCap = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.223',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: `${DEV_SESSION_COOKIE_NAME}=${sealSession(nearCapPayload)}` },
          body: { rememberDays: 7 },
        }),
        rPatchCap.res
      );
      expect(rPatchCap.res.statusCode).toBe(400);
      expect(rPatchCap.getJson().code).toBe('max_lifetime_reached');

      // PATCH invalid JSON -> 400
      const validCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(base30)}`;
      const rPatchBadJson = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.224',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: validCookie },
          rawStream: '{bad',
        }),
        rPatchBadJson.res
      );
      expect(rPatchBadJson.res.statusCode).toBe(400);

      // PATCH upstream 401 -> revokes & clears cookie, 429 -> Retry-After, network error -> 502
      const patch401Cookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(
        createSessionPayload('api-patch-401-token', buildDefaultServerProviderConfig('rest-v2', 'us'), 7)
      )}`;
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('denied', { status: 401 }));
      const rPatch401 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.225',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: patch401Cookie },
          body: { rememberDays: 7 },
        }),
        rPatch401.res
      );
      expect(rPatch401.res.statusCode).toBe(401);
      expect(rPatch401.headers['set-cookie']).toBeDefined();

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('slow', { status: 429, headers: { 'retry-after': '9' } })
      );
      const rPatch429 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.226',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: validCookie },
          body: { rememberDays: 7 },
        }),
        rPatch429.res
      );
      expect(rPatch429.res.statusCode).toBe(429);
      expect(rPatch429.headers['retry-after']).toBe('9');

      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('socket err'));
      const rPatch502 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.227',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: validCookie },
          body: { rememberDays: 7 },
        }),
        rPatch502.res
      );
      expect(rPatch502.res.statusCode).toBe(502);

      // DELETE CSRF reject -> 403
      const rDelCsrf = makeRes();
      await handleSessionRequest(makeReq({ method: 'DELETE' }), rDelCsrf.res);
      expect(rDelCsrf.res.statusCode).toBe(403);

      // Ephemeral cookie detection when SESSION_SECRET is unset
      const savedSecret = process.env.SESSION_SECRET;
      delete process.env.SESSION_SECRET;
      const ephRead = readSessionFromRequest(
        makeReq({ headers: { cookie: `${DEV_SESSION_COOKIE_NAME}=v2.ephemeral.invalid.payload` } })
      );
      expect(ephRead.session).toBeNull();
      expect(ephRead.hadCookie).toBe(true);
      expect(ephRead.ephemeralMismatch).toBe(true);
      process.env.SESSION_SECRET = savedSecret;

      // Trigger MAX_RATE_LIMIT_IPS (>2000 unique IPs) pruning branch
      for (let i = 0; i < 2005; i++) {
        checkProxyRateLimit(makeReq({ ip: `10.${Math.floor(i / 256)}.${i % 256}.1` }));
      }
    });

    it('handles oversized 413 bodies, non-object JSON payloads, and fallback 3xx redirects cleanly on /api/session', async () => {
      const provider = buildDefaultServerProviderConfig('rest-v2', 'us');
      const base30 = createSessionPayload('api-live-123456', provider, 30);
      const validCookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(base30)}`;

      // POST oversized body -> 413 payload_too_large (not 502)
      const rPost413 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.230',
          headers: SAME_ORIGIN_HEADERS,
          body: 'x'.repeat(2 * 1024 * 1024 + 32),
        }),
        rPost413.res
      );
      expect(rPost413.res.statusCode).toBe(413);
      expect(rPost413.getJson().code).toBe('payload_too_large');

      // POST JSON null -> 400 invalid_json (not 502 TypeError)
      const rPostNull = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.231',
          headers: SAME_ORIGIN_HEADERS,
          rawStream: 'null',
        }),
        rPostNull.res
      );
      expect(rPostNull.res.statusCode).toBe(400);
      expect(rPostNull.getJson().code).toBe('invalid_json');

      // PATCH oversized body -> 413 payload_too_large
      const rPatch413 = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.232',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: validCookie },
          body: 'y'.repeat(2 * 1024 * 1024 + 32),
        }),
        rPatch413.res
      );
      expect(rPatch413.res.statusCode).toBe(413);
      expect(rPatch413.getJson().code).toBe('payload_too_large');

      // PATCH JSON array -> 400 invalid_json
      const rPatchArr = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.233',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: validCookie },
          rawStream: '[]',
        }),
        rPatchArr.res
      );
      expect(rPatchArr.res.statusCode).toBe(400);
      expect(rPatchArr.getJson().code).toBe('invalid_json');

      // Fallback 302 redirect during verification -> 502 unexpected_redirect (not 302)
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
        .mockResolvedValueOnce(
          new Response(null, { status: 302, headers: { location: 'https://evil.example' } })
        );
      await expect(verifyProviderCredentials('api-123456', provider)).rejects.toMatchObject({
        status: 502,
        code: 'unexpected_redirect',
      });
    });

    it('revokes sessions server-side on DELETE and upstream 401 so replayed tokens are rejected (M2)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ email: 'rev@acme.io' }), { status: 200 })
      );

      // 1. Mint a live session via POST /api/session
      const rPost = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'POST',
          ip: '198.51.100.241',
          headers: SAME_ORIGIN_HEADERS,
          body: {
            apiKey: 'api-revoke-test-token',
            provider: { providerId: 'rest-v2', region: 'us' },
            rememberDays: 7,
          },
        }),
        rPost.res
      );
      expect(rPost.res.statusCode).toBe(200);
      const cookiePair = String(rPost.headers['set-cookie']).split(';')[0];

      // 2. Disconnect via DELETE /api/session
      const rDel = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'DELETE',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair },
        }),
        rDel.res
      );
      expect(rDel.res.statusCode).toBe(200);

      // 3. Replaying the copied cookie against GET /api/session is rejected immediately without calling upstream
      const fetchCallsBeforeReplay = fetchSpy.mock.calls.length;
      const rReplayGet = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'GET',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair },
        }),
        rReplayGet.res
      );
      expect(rReplayGet.getJson()).toMatchObject({ connected: false, reason: 'revoked' });
      expect(fetchSpy.mock.calls.length).toBe(fetchCallsBeforeReplay);

      // 4. Replaying the copied cookie against PATCH /api/session returns 401 session_revoked
      const rReplayPatch = makeRes();
      await handleSessionRequest(
        makeReq({
          method: 'PATCH',
          ip: '198.51.100.242',
          headers: { ...SAME_ORIGIN_HEADERS, cookie: cookiePair },
          body: { rememberDays: 7 },
        }),
        rReplayPatch.res
      );
      expect(rReplayPatch.res.statusCode).toBe(401);
      expect(rReplayPatch.getJson().code).toBe('session_revoked');

      // 5. Direct revokeSession / isSessionRevoked helper check
      const p = createSessionPayload('api-direct-rev', buildDefaultServerProviderConfig('rest-v2', 'us'), 1);
      expect(p.jti).toBeTruthy();
      expect(isSessionRevoked(p)).toBe(false);
      revokeSession(p);
      expect(isSessionRevoked(p)).toBe(true);
    });

    it('refuses to mint live sessions on Vercel / strict serverless when SESSION_SECRET is missing (M5)', async () => {
      const prevSecret = process.env.SESSION_SECRET;
      const prevVercel = process.env.VERCEL;
      delete process.env.SESSION_SECRET;
      process.env.VERCEL = '1';

      try {
        expect(isPersistentSecretRequired()).toBe(true);
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const r503 = makeRes();
        await handleSessionRequest(
          makeReq({
            method: 'POST',
            ip: '198.51.100.245',
            headers: {
              ...SAME_ORIGIN_HEADERS,
              origin: 'https://localhost:3000',
            },
            body: {
              apiKey: 'api-vercel-nosecret',
              provider: { providerId: 'rest-v2', region: 'us' },
              rememberDays: 1,
            },
          }),
          r503.res
        );
        expect(r503.res.statusCode).toBe(503);
        expect(r503.getJson().code).toBe('session_secret_missing');
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        if (prevSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSecret;
        if (prevVercel === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = prevVercel;
      }
    });

    it('evicts oldest active IP entries when rate-limit map exceeds MAX_RATE_LIMIT_IPS (M4)', () => {
      // Saturate a sentinel IP up to the limit, then flood > MAX_RATE_LIMIT_IPS distinct active IPs
      const sentinelIp = '10.250.0.1';
      for (let i = 0; i < 8; i++) {
        expect(checkSessionPostRateLimit(makeReq({ ip: sentinelIp })).allowed).toBe(true);
      }
      expect(checkSessionPostRateLimit(makeReq({ ip: sentinelIp })).allowed).toBe(false);

      // Flood active unique IPs past MAX_RATE_LIMIT_IPS so LRU eviction drops the oldest buckets
      for (let i = 0; i < MAX_RATE_LIMIT_IPS + 25; i++) {
        checkSessionPostRateLimit(makeReq({ ip: `10.251.${Math.floor(i / 250)}.${(i % 250) + 1}` }));
      }
      // Sentinel IP was evicted to keep memory strictly bounded
      expect(checkSessionPostRateLimit(makeReq({ ip: sentinelIp })).allowed).toBe(true);
    });
  });
});
