import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleHealthCheckRequest } from './_lib/healthCheck.js';
import {
  buildProviderAuthHeaders,
  formatUpstreamNonJsonError,
  isHtmlResponseBody,
  MAX_PROXY_RESPONSE_BYTES,
  readResponseTextWithLimit,
  UPSTREAM_RESPONSE_TOO_LARGE_ERROR,
  validateProviderBaseUrlSync,
  verifyPublicProviderHost,
} from './_lib/providers.js';
import {
  buildClearSessionCookieHeaders,
  buildRefreshedPayload,
  buildSetSessionCookieHeader,
  checkProxyRateLimit,
  clampProviderQueryParams,
  computeEffectiveExpiry,
  getHeader,
  handleSessionRequest,
  isAllowedProviderPath,
  isEmbeddedPreviewRequest,
  isHttpsRequest,
  isUnsafeProxyPath,
  readRawRequestBody,
  readSessionFromRequest,
  sanitizeErrorMessage,
  sealSession,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_REFRESH_HEADER,
  shouldRefreshSessionCookie,
  verifySameOriginRequest,
} from './_lib/sessionCrypto.js';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const SEMANTIC_PATCH_CT = 'application/json; domain-model=launchdarkly.semanticpatch';

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  SEMANTIC_PATCH_CT,
  'application/json-patch+json',
]);

type VercelIncomingMessage = IncomingMessage & {
  body?: unknown;
};

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelIncomingMessage, res: ServerResponse) {
  const parsedUrl = new URL(req.url || '/', 'http://localhost');

  // Share the same serverless function for /api/session and /api/health on Vercel.
  // Never allow a client-supplied __route query parameter to hijack /api/provider/* rewrites
  // that already carry __proxy_path or __ld_path.
  const hasProxyPathParam =
    parsedUrl.searchParams.has('__proxy_path') || parsedUrl.searchParams.has('__ld_path');
  const routeParam = parsedUrl.searchParams.get('__route');

  if (parsedUrl.pathname === '/api/session' || (!hasProxyPathParam && routeParam === 'session')) {
    await handleSessionRequest(req, res);
    return;
  }

  if (parsedUrl.pathname === '/api/health' || (!hasProxyPathParam && routeParam === 'health')) {
    await handleHealthCheckRequest(req, res);
    return;
  }

  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const isHttps = isHttpsRequest(req);
  const isEmbedded = isEmbeddedPreviewRequest(req);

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
    const { session, hadCookie, ephemeralMismatch } = readResult;

    if (!session) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 401, {
        code: ephemeralMismatch ? 'session_secret_missing' : 'unauthorized',
        message: ephemeralMismatch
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

    let rawProxyPath =
      parsedUrl.searchParams.get('__proxy_path') ?? parsedUrl.searchParams.get('__ld_path');
    parsedUrl.searchParams.delete('__route');
    if (rawProxyPath !== null) {
      parsedUrl.searchParams.delete('__proxy_path');
      parsedUrl.searchParams.delete('__ld_path');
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
    if (
      targetUrl.origin !== urlCheck.origin ||
      targetUrl.protocol !== 'https:' ||
      !targetUrl.pathname.startsWith(expectedPrefix)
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
      const bodyText = await readRawRequestBody(req);
      if (bodyText !== undefined && bodyText.length > 0) {
        headers['Content-Type'] = safeContentType;
        fetchInit.body = bodyText;
      }
    }

    const upstreamRes = await fetch(targetUrl.toString(), fetchInit);

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      await upstreamRes.body?.cancel().catch(() => undefined);
      sendJson(res, 502, {
        code: 'unexpected_redirect',
        message: `Upstream ${provider.providerName} API returned an unexpected redirect.`,
      });
      return;
    }

    // ONLY 401 clears the session cookie; 403 and 429 preserve it
    if (upstreamRes.status === 401) {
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
      if (isEmbedded) {
        res.setHeader(SESSION_REFRESH_HEADER, refreshedSealed);
      }
    }

    const rateLimitHeaders = [
      'x-ratelimit-route-remaining',
      'x-ratelimit-global-remaining',
      'x-ratelimit-reset',
      'retry-after',
    ];
    for (const h of rateLimitHeaders) {
      const val = upstreamRes.headers.get(h);
      if (val) {
        res.setHeader(h, val);
      }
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
