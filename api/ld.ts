import { Buffer } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';

const ALLOWED_LD_ORIGINS: Record<string, string> = {
  us: 'https://app.launchdarkly.com',
  eu: 'https://app.eu.launchdarkly.com',
};

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  'application/json; domain-model=launchdarkly.semanticpatch',
  'application/json-patch+json',
]);

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

type VercelIncomingMessage = IncomingMessage & {
  body?: unknown;
};

function getHeader(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readRequestBody(req: VercelIncomingMessage): Promise<string | undefined> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    return JSON.stringify(req.body);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) return undefined;
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req: VercelIncomingMessage, res: ServerResponse) {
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

    const apiKeyHeader = getHeader(req, 'x-ld-api-key')?.trim();
    if (!apiKeyHeader || apiKeyHeader.length > 512 || /[\r\n\x00-\x1f\x7f]/.test(apiKeyHeader)) {
      sendJson(res, 401, {
        code: 'unauthorized',
        message: 'Missing or invalid LaunchDarkly API Access Token.',
      });
      return;
    }

    const regionParam = (getHeader(req, 'x-ld-region') || 'us').toLowerCase();
    const baseOrigin = ALLOWED_LD_ORIGINS[regionParam];
    if (!baseOrigin) {
      sendJson(res, 400, {
        code: 'invalid_region',
        message: 'Region must be "us" or "eu".',
      });
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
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
      Authorization: apiKeyHeader,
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
      const bodyText = await readRequestBody(req);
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
