import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  buildProviderAuthHeaders,
  formatUpstreamNonJsonError,
  isHtmlResponseBody,
  MAX_PROXY_RESPONSE_BYTES,
  pinnedHttpsFetch,
  readResponseTextWithLimit,
  UPSTREAM_RESPONSE_TOO_LARGE_ERROR,
  validateProviderBaseUrlSync,
  verifyPublicProviderHost,
} from './providers.js';
import {
  buildClearSessionCookieHeaders,
  buildRefreshedPayload,
  buildSetSessionCookieHeader,
  checkProxyRateLimit,
  clampProviderQueryParams,
  computeEffectiveExpiry,
  getHeader,
  isAllowedProviderPath,
  isEmbeddedPreviewRequest,
  isHttpsRequest,
  isSealedTokenFallbackAllowed,
  isUnsafeProxyPath,
  readRawRequestBody,
  readSessionFromRequest,
  revokeSession,
  sanitizeErrorMessage,
  sanitizeRetryAfterHeader,
  sealSession,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_REFRESH_HEADER,
  shouldRefreshSessionCookie,
  verifySameOriginRequest,
} from './sessionCrypto.js';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const SEMANTIC_PATCH_CT = 'application/json; domain-model=launchdarkly.semanticpatch';

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  SEMANTIC_PATCH_CT,
  'application/json-patch+json',
]);

export type ProxyIncomingMessage = IncomingMessage & {
  body?: unknown;
};

export interface ProviderProxyOptions {
  /**
   * True when invoked behind Express `express.json()` middleware (which initializes
   * `req.body = {}` even on bodyless POST requests). When true, empty default objects
   * without a Content-Type/Content-Length/Transfer-Encoding header are not forwarded.
   */
  expressParsed?: boolean;
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function isEmptyExpressDefaultBody(req: ProxyIncomingMessage): boolean {
  const hasBodyHeader =
    Boolean(getHeader(req, 'content-type')) ||
    Number(getHeader(req, 'content-length') || '0') > 0 ||
    Boolean(getHeader(req, 'transfer-encoding'));
  if (hasBodyHeader) return false;
  return (
    typeof req.body === 'object' &&
    req.body !== null &&
    !Array.isArray(req.body) &&
    !Buffer.isBuffer(req.body) &&
    Object.keys(req.body as Record<string, unknown>).length === 0
  );
}

/**
 * Unified hardened provider REST API proxy handler shared by both Express (`server.ts`)
 * and Vercel Serverless (`api/proxy.ts`).
 */
export async function handleProviderProxyRequest(
  req: ProxyIncomingMessage,
  res: ServerResponse,
  options: ProviderProxyOptions = {}
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const isHttps = isHttpsRequest(req);
  const isEmbedded = isEmbeddedPreviewRequest(req);
  const allowTokenFallback = isSealedTokenFallbackAllowed(req);

  try {
    const method = (req.method || 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      sendJson(res, 405, {
        code: 'method_not_allowed',
        message: `Method ${method} is not allowed.`,
      });
      return;
    }

    // Enforce same-origin + custom header check on all proxy requests (including GET)
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }

    const rateLimit = checkProxyRateLimit(req);
    if (!rateLimit.allowed) {
      res.setHeader('Retry-After', String(rateLimit.retryAfterSec));
      sendJson(res, 429, {
        code: 'rate_limited',
        message: 'Too many proxy requests. Please slow down and try again shortly.',
      });
      return;
    }

    // Strictly require a decrypted server-sealed HttpOnly session cookie
    const readResult = readSessionFromRequest(req);
    const { session, hadCookie, ephemeralMismatch, revoked } = readResult;

    if (!session) {
      if (hadCookie || revoked) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 401, {
        code: revoked
          ? 'session_revoked'
          : ephemeralMismatch
            ? 'session_secret_missing'
            : 'unauthorized',
        message: revoked
          ? 'Your saved provider session was revoked. Please reconnect your API key.'
          : ephemeralMismatch
            ? 'Session cookie could not be decrypted because SESSION_SECRET is not set on this server. Add a 32+ character SESSION_SECRET environment variable and redeploy.'
            : hadCookie
              ? 'Your saved provider session has expired. Please reconnect your API key.'
              : 'Missing or invalid provider API session. Please connect your API key.',
      });
      return;
    }

    const { apiKey, provider } = session;
    const urlCheck = validateProviderBaseUrlSync(provider.apiBaseUrl);
    if (!urlCheck.ok) {
      sendJson(res, 400, {
        code: 'invalid_provider_url',
        message: urlCheck.message,
      });
      return;
    }

    const dnsCheck = await verifyPublicProviderHost(urlCheck.hostname);
    if (!dnsCheck.ok) {
      sendJson(res, 403, {
        code: 'blocked_provider_host',
        message: dnsCheck.message,
      });
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const proxyPathValues = parsedUrl.searchParams.getAll('__proxy_path');
    const legacyPathValues = parsedUrl.searchParams.getAll('__ld_path');
    parsedUrl.searchParams.delete('__route');
    parsedUrl.searchParams.delete('__proxy_path');
    parsedUrl.searchParams.delete('__ld_path');

    let rawProxyPath: string;
    if (options.expressParsed) {
      // On Express, the mount pathname is authoritative; never allow query params to override it.
      rawProxyPath = parsedUrl.pathname.replace(/^\/api\/(?:provider|ld)\/?/, '');
    } else if (proxyPathValues.length > 0 || legacyPathValues.length > 0) {
      if (
        proxyPathValues.length > 1 ||
        legacyPathValues.length > 1 ||
        (proxyPathValues.length > 0 && legacyPathValues.length > 0)
      ) {
        sendJson(res, 400, {
          code: 'invalid_path',
          message: 'Ambiguous proxy path parameters are not permitted.',
        });
        return;
      }
      rawProxyPath = proxyPathValues[0] ?? legacyPathValues[0] ?? '';
    } else {
      rawProxyPath = parsedUrl.pathname.replace(/^\/api\/(?:provider|ld)\/?/, '');
    }

    if (/^https?:\/\//i.test(rawProxyPath.trim())) {
      sendJson(res, 400, {
        code: 'invalid_path',
        message: 'Full URLs are not permitted in proxy requests.',
      });
      return;
    }

    const normalizedPath = rawProxyPath.startsWith('/') ? rawProxyPath : `/${rawProxyPath}`;

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(normalizedPath);
    } catch {
      sendJson(res, 400, {
        code: 'invalid_path',
        message: 'Malformed URL encoding in API path.',
      });
      return;
    }

    if (isUnsafeProxyPath(normalizedPath) || isUnsafeProxyPath(decodedPath)) {
      sendJson(res, 400, {
        code: 'invalid_path',
        message: 'Invalid provider API path.',
      });
      return;
    }

    if (!isAllowedProviderPath(method, decodedPath)) {
      sendJson(res, 403, {
        code: 'path_not_allowed',
        message: 'This provider API endpoint is not permitted by the proxy allowlist.',
      });
      return;
    }

    clampProviderQueryParams(method, decodedPath, parsedUrl.searchParams);

    const targetPath = `${provider.apiPathPrefix}${normalizedPath}`;
    const targetUrl = new URL(targetPath, urlCheck.origin);
    const searchString = parsedUrl.searchParams.toString();
    if (searchString) {
      targetUrl.search = `?${searchString}`;
    }

    const expectedPrefix = provider.apiPathPrefix ? `${provider.apiPathPrefix}/` : '/';
    const resolvedRelativePath = provider.apiPathPrefix
      ? targetUrl.pathname.slice(provider.apiPathPrefix.length)
      : targetUrl.pathname;
    let decodedResolvedPath = resolvedRelativePath;
    try {
      decodedResolvedPath = decodeURIComponent(resolvedRelativePath);
    } catch {
      sendJson(res, 400, {
        code: 'invalid_path',
        message: 'Malformed URL encoding in API path.',
      });
      return;
    }
    if (
      targetUrl.origin !== urlCheck.origin ||
      targetUrl.protocol !== 'https:' ||
      !targetUrl.pathname.startsWith(expectedPrefix) ||
      !isAllowedProviderPath(method, decodedResolvedPath)
    ) {
      sendJson(res, 400, {
        code: 'invalid_target',
        message: 'Target host or path is not permitted.',
      });
      return;
    }

    const incomingContentType = (getHeader(req, 'content-type') || 'application/json')
      .toLowerCase()
      .trim();
    let safeContentType = 'application/json';
    if (incomingContentType.includes('semanticpatch')) {
      safeContentType = SEMANTIC_PATCH_CT;
    } else if (incomingContentType.includes('application/json-patch+json')) {
      safeContentType = 'application/json-patch+json';
    } else if (ALLOWED_CONTENT_TYPES.has(incomingContentType)) {
      safeContentType = incomingContentType;
    }

    const betaRequested =
      getHeader(req, 'x-provider-beta') === 'true' || getHeader(req, 'x-ld-beta') === 'true';
    const headers = buildProviderAuthHeaders(provider, apiKey, { betaVersion: betaRequested });

    const fetchInit: RequestInit = {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    };

    if (method !== 'GET' && method !== 'DELETE') {
      if (!(options.expressParsed && isEmptyExpressDefaultBody(req))) {
        const bodyText = await readRawRequestBody(req);
        if (bodyText !== undefined && bodyText.length > 0) {
          headers['Content-Type'] = safeContentType;
          fetchInit.body = bodyText;
        }
      }
    }

    const upstreamRes = await pinnedHttpsFetch(
      targetUrl.toString(),
      fetchInit,
      dnsCheck.addresses
    );

    // Never follow unexpected upstream redirects from the proxy
    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      await upstreamRes.body?.cancel().catch(() => undefined);
      sendJson(res, 502, {
        code: 'unexpected_redirect',
        message: `Upstream ${provider.providerName} API returned an unexpected redirect.`,
      });
      return;
    }

    // ONLY 401 revokes & clears the session cookie; 403 and 429 preserve it
    if (upstreamRes.status === 401) {
      if (session) {
        revokeSession(session, readResult.sealedToken);
      }
      if (hadCookie || session) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
    } else if (session && shouldRefreshSessionCookie(readResult)) {
      const refreshedPayload = buildRefreshedPayload(session);
      const refreshedSealed = sealSession(refreshedPayload);
      res.setHeader(
        'Set-Cookie',
        buildSetSessionCookieHeader(refreshedSealed, refreshedPayload, isHttps, isEmbedded)
      );
      res.setHeader(SESSION_EXPIRES_AT_HEADER, String(computeEffectiveExpiry(refreshedPayload)));
      if (allowTokenFallback) {
        res.setHeader(SESSION_REFRESH_HEADER, refreshedSealed);
      }
    }

    const numericRateLimitHeaders = [
      'x-ratelimit-route-remaining',
      'x-ratelimit-global-remaining',
      'x-ratelimit-reset',
    ];
    for (const h of numericRateLimitHeaders) {
      const val = upstreamRes.headers.get(h)?.trim();
      if (val && /^\d{1,16}$/.test(val)) {
        res.setHeader(h, val);
      }
    }
    const safeRetryAfter = sanitizeRetryAfterHeader(upstreamRes.headers.get('retry-after'));
    if (safeRetryAfter) {
      res.setHeader('retry-after', safeRetryAfter);
    }

    if (upstreamRes.status === 204) {
      res.statusCode = 204;
      res.end();
      return;
    }

    const rawBody = await readResponseTextWithLimit(upstreamRes, MAX_PROXY_RESPONSE_BYTES);
    const upstreamCt = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (!upstreamRes.ok && isHtmlResponseBody(upstreamCt, rawBody)) {
      sendJson(
        res,
        upstreamRes.status,
        formatUpstreamNonJsonError(upstreamRes.status, provider.providerName, method)
      );
      return;
    }

    res.statusCode = upstreamRes.status;
    res.setHeader(
      'Content-Type',
      upstreamCt.includes('application/json')
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8'
    );
    res.end(rawBody);
  } catch (err) {
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, {
        code: 'payload_too_large',
        message: 'Request body exceeds 2MB limit.',
      });
      return;
    }
    if (err instanceof Error && err.message === UPSTREAM_RESPONSE_TOO_LARGE_ERROR) {
      sendJson(res, 502, {
        code: 'upstream_response_too_large',
        message: 'Upstream provider response exceeded the 10MB safety limit.',
      });
      return;
    }
    const message =
      err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unexpected proxy error.';
    sendJson(res, 502, {
      code: 'upstream_error',
      message: `Unable to reach provider API: ${message}`,
    });
  }
}
