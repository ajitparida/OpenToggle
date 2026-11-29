import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ALLOWED_LD_ORIGINS,
  buildClearSessionCookieHeaders,
  getHeader,
  handleSessionRequest,
  isHttpsRequest,
  isValidApiKeyFormat,
  readRawRequestBody,
  readSessionFromRequest,
  verifySameOriginRequest,
  type LDRegion,
} from './_lib/sessionCrypto';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  'application/json; domain-model=launchdarkly.semanticpatch',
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

  // Share the same serverless function for /api/session on Vercel so fallback keys stay consistent
  if (parsedUrl.searchParams.get('__route') === 'session') {
    await handleSessionRequest(req, res);
    return;
  }

  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  try {
    const method = (req.method || 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      sendJson(res, 405, {
        code: 'method_not_allowed',
        message: `Method ${method} is not allowed.`,
      });
      return;
    }

    // Enforce same-origin + custom header check on all state-changing proxy requests
    if (method !== 'GET') {
      const csrfCheck = verifySameOriginRequest(req);
      if (!csrfCheck.ok) {
        sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
        return;
      }
    }

    // Prefer decrypted HttpOnly session cookie (or sealed header fallback in strict iframes)
    const { session, hadCookie } = readSessionFromRequest(req);
    let apiKey = session?.apiKey || '';
    let regionParam: string = session?.region || (getHeader(req, 'x-ld-region') || 'us').toLowerCase();

    if (!apiKey) {
      const headerKey = getHeader(req, 'x-ld-api-key')?.trim();
      if (isValidApiKeyFormat(headerKey)) {
        apiKey = headerKey.trim();
      }
    }

    if (!apiKey) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttpsRequest(req)));
      }
      sendJson(res, 401, {
        code: 'unauthorized',
        message: hadCookie
          ? 'Your saved LaunchDarkly session has expired. Please reconnect your Access Token.'
          : 'Missing or invalid LaunchDarkly API Access Token.',
      });
      return;
    }

    const baseOrigin = ALLOWED_LD_ORIGINS[regionParam as LDRegion];
    if (!baseOrigin) {
      sendJson(res, 400, {
        code: 'invalid_region',
        message: 'Region must be "us" or "eu".',
      });
      return;
    }

    let rawLdPath = parsedUrl.searchParams.get('__ld_path');
    if (rawLdPath !== null) {
      parsedUrl.searchParams.delete('__ld_path');
    } else {
      rawLdPath = parsedUrl.pathname.replace(/^\/api\/ld\/?/, '');
    }

    const normalizedPath = rawLdPath.startsWith('/') ? rawLdPath : `/${rawLdPath}`;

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

    const hasUnsafeSegment = (p: string) =>
      p.includes('..') ||
      p.includes('//') ||
      p.includes('@') ||
      p.includes('\\') ||
      /[\x00-\x1f\x7f]/.test(p);

    if (hasUnsafeSegment(normalizedPath) || hasUnsafeSegment(decodedPath)) {
      sendJson(res, 400, {
        code: 'invalid_path',
        message: 'Invalid LaunchDarkly API path.',
      });
      return;
    }

    const targetUrl = new URL(`/api/v2${normalizedPath}`, baseOrigin);
    const searchString = parsedUrl.searchParams.toString();
    if (searchString) {
      targetUrl.search = `?${searchString}`;
    }

    if (
      targetUrl.origin !== baseOrigin ||
      targetUrl.protocol !== 'https:' ||
      !targetUrl.pathname.startsWith('/api/v2/')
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
    if (incomingContentType.includes('domain-model=launchdarkly.semanticpatch')) {
      safeContentType = 'application/json; domain-model=launchdarkly.semanticpatch';
    } else if (incomingContentType.includes('application/json-patch+json')) {
      safeContentType = 'application/json-patch+json';
    } else if (ALLOWED_CONTENT_TYPES.has(incomingContentType)) {
      safeContentType = incomingContentType;
    }

    const headers: Record<string, string> = {
      Authorization: apiKey,
      Accept: 'application/json',
      'LD-API-Version': '20240415',
    };

    if (getHeader(req, 'x-ld-beta') === 'true') {
      headers['LD-API-Version'] = 'beta';
    }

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
      sendJson(res, 502, {
        code: 'unexpected_redirect',
        message: 'Upstream LaunchDarkly API returned an unexpected redirect.',
      });
      return;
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

    const rawBody = await upstreamRes.text();
    res.statusCode = upstreamRes.status;
    const upstreamCt = (upstreamRes.headers.get('content-type') || '').toLowerCase();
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
    const message = err instanceof Error ? err.message : 'Unexpected proxy error.';
    sendJson(res, 502, {
      code: 'upstream_error',
      message: `Unable to reach LaunchDarkly API: ${message}`,
    });
  }
}
