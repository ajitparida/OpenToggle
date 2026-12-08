import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleHealthCheckRequest } from './api/_lib/healthCheck.js';
import {
  buildProviderAuthHeaders,
  formatUpstreamNonJsonError,
  isHtmlResponseBody,
  MAX_PROXY_RESPONSE_BYTES,
  readResponseTextWithLimit,
  UPSTREAM_RESPONSE_TOO_LARGE_ERROR,
  validateProviderBaseUrlSync,
  verifyPublicProviderHost,
} from './api/_lib/providers.js';
import {
  buildClearSessionCookieHeaders,
  buildRefreshedPayload,
  buildSetSessionCookieHeader,
  checkProxyRateLimit,
  clampProviderQueryParams,
  computeEffectiveExpiry,
  handleSessionRequest,
  isAiStudioPreviewRuntime,
  isAllowedProviderPath,
  isEmbeddedPreviewRequest,
  isHttpsRequest,
  isPersistentSecretConfigured,
  isUnsafeProxyPath,
  readSessionFromRequest,
  sanitizeErrorMessage,
  sealSession,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_REFRESH_HEADER,
  shouldRefreshSessionCookie,
  verifySameOriginRequest,
} from './api/_lib/sessionCrypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const SEMANTIC_PATCH_CT = 'application/json; domain-model=launchdarkly.semanticpatch';

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  SEMANTIC_PATCH_CT,
  'application/json-patch+json',
]);

async function handleProviderProxy(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const isHttps = isHttpsRequest(req);
  const isEmbedded = isEmbeddedPreviewRequest(req);

  try {
    const method = req.method.toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      res.status(405).json({ code: 'method_not_allowed', message: `Method ${method} is not allowed.` });
      return;
    }

    // Enforce same-origin + custom header check on all proxy requests (including GET)
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      res.status(403).json({ code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }

    const rateLimit = checkProxyRateLimit(req);
    if (!rateLimit.allowed) {
      res.setHeader('Retry-After', String(rateLimit.retryAfterSec));
      res.status(429).json({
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
      res.status(401).json({
        code: ephemeralMismatch ? 'session_secret_missing' : 'unauthorized',
        message: ephemeralMismatch
          ? 'Session cookie could not be decrypted because SESSION_SECRET is not set on this server. Add a 32+ character SESSION_SECRET environment variable and restart/redeploy.'
          : hadCookie
            ? 'Your saved provider session has expired. Please reconnect your API key.'
            : 'Missing or invalid provider API session. Please connect your API key.',
      });
      return;
    }

    const { apiKey, provider } = session;
    const urlCheck = validateProviderBaseUrlSync(provider.apiBaseUrl);
    if (!urlCheck.ok) {
      res.status(400).json({ code: 'invalid_provider_url', message: urlCheck.message });
      return;
    }

    const dnsCheck = await verifyPublicProviderHost(urlCheck.hostname);
    if (!dnsCheck.ok) {
      res.status(403).json({ code: 'blocked_provider_host', message: dnsCheck.message });
      return;
    }

    // Extract relative provider API path safely from req.url (already stripped of mount prefix)
    const [pathnamePart, searchPart] = req.url.split('?');
    if (/^https?:\/\//i.test(pathnamePart.trim())) {
      res.status(400).json({
        code: 'invalid_path',
        message: 'Full URLs are not permitted in proxy requests.',
      });
      return;
    }

    const normalizedPath = pathnamePart.startsWith('/') ? pathnamePart : `/${pathnamePart}`;

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(normalizedPath);
    } catch {
      res.status(400).json({ code: 'invalid_path', message: 'Malformed URL encoding in API path.' });
      return;
    }

    if (isUnsafeProxyPath(normalizedPath) || isUnsafeProxyPath(decodedPath)) {
      res.status(400).json({ code: 'invalid_path', message: 'Invalid provider API path.' });
      return;
    }

    if (!isAllowedProviderPath(method, decodedPath)) {
      res.status(403).json({
        code: 'path_not_allowed',
        message: 'This provider API endpoint is not permitted by the proxy allowlist.',
      });
      return;
    }

    const targetPath = `${provider.apiPathPrefix}${normalizedPath}`;
    const targetUrl = new URL(targetPath, urlCheck.origin);
    if (searchPart) {
      const searchParams = new URLSearchParams(searchPart);
      clampProviderQueryParams(method, decodedPath, searchParams);
      const clampedSearch = searchParams.toString();
      if (clampedSearch) {
        targetUrl.search = `?${clampedSearch}`;
      }
    }

    const expectedPrefix = provider.apiPathPrefix ? `${provider.apiPathPrefix}/` : '/';
    if (
      targetUrl.origin !== urlCheck.origin ||
      targetUrl.protocol !== 'https:' ||
      !targetUrl.pathname.startsWith(expectedPrefix)
    ) {
      res.status(400).json({ code: 'invalid_target', message: 'Target host or path is not permitted.' });
      return;
    }

    const incomingContentType = (req.header('content-type') || 'application/json').toLowerCase().trim();
    let safeContentType = 'application/json';
    if (incomingContentType.includes('semanticpatch')) {
      safeContentType = SEMANTIC_PATCH_CT;
    } else if (incomingContentType.includes('application/json-patch+json')) {
      safeContentType = 'application/json-patch+json';
    } else if (ALLOWED_CONTENT_TYPES.has(incomingContentType)) {
      safeContentType = incomingContentType;
    }

    const betaRequested =
      req.header('x-provider-beta') === 'true' || req.header('x-ld-beta') === 'true';
    const headers = buildProviderAuthHeaders(provider, apiKey, { betaVersion: betaRequested });

    const fetchInit: RequestInit = {
      method,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    };

    if (method !== 'GET' && method !== 'DELETE' && req.body !== undefined) {
      headers['Content-Type'] = safeContentType;
      fetchInit.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }

    const upstreamRes = await fetch(targetUrl.toString(), fetchInit);

    // Never follow unexpected upstream redirects from the proxy
    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      await upstreamRes.body?.cancel().catch(() => undefined);
      res.status(502).json({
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
      res.status(204).end();
      return;
    }

    const rawBody = await readResponseTextWithLimit(upstreamRes, MAX_PROXY_RESPONSE_BYTES);
    const upstreamCt = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (!upstreamRes.ok && isHtmlResponseBody(upstreamCt, rawBody)) {
      res
        .status(upstreamRes.status)
        .json(formatUpstreamNonJsonError(upstreamRes.status, provider.providerName, method));
      return;
    }

    res.status(upstreamRes.status);
    res.setHeader(
      'Content-Type',
      upstreamCt.includes('application/json')
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8'
    );
    res.send(rawBody);
  } catch (err) {
    if (err instanceof Error && err.message === UPSTREAM_RESPONSE_TOO_LARGE_ERROR) {
      res.status(502).json({
        code: 'upstream_response_too_large',
        message: 'Upstream provider response exceeded the 10MB safety limit.',
      });
      return;
    }
    const message =
      err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unexpected proxy error.';
    res.status(502).json({
      code: 'upstream_error',
      message: `Unable to reach provider API: ${message}`,
    });
  }
}

async function createServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

    if (IS_PROD) {
      if (isHttpsRequest(req)) {
        res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
      }
      if (!isAiStudioPreviewRuntime() && process.env.ALLOW_EMBEDDED_IFRAME !== 'true') {
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
        );
      }
    }
    next();
  });
  app.use(express.json({ limit: '2mb', type: ['application/json', 'application/*+json'] }));

  app.get('/api/health', async (req: Request, res: Response) => {
    await handleHealthCheckRequest(req, res);
  });

  // Encrypted HttpOnly session cookie endpoints (GET restore, POST create, PATCH extend, DELETE forget)
  app.all('/api/session', async (req: Request, res: Response) => {
    await handleSessionRequest(req, res);
  });

  // Hardened provider REST API proxy (primary generic route + legacy alias)
  app.use('/api/provider', handleProviderProxy);
  app.use('/api/ld', handleProviderProxy);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const bodyErr = err as { type?: string; status?: number; statusCode?: number; message?: string };
    if (bodyErr?.type === 'entity.too.large' || bodyErr?.status === 413) {
      res.status(413).json({
        code: 'payload_too_large',
        message: 'Request body exceeds 2MB limit.',
      });
      return;
    }

    if (err instanceof SyntaxError && (bodyErr?.status === 400 || bodyErr?.statusCode === 400)) {
      res.status(400).json({
        code: 'invalid_json',
        message: 'Malformed JSON request body.',
      });
      return;
    }

    if (req.path.startsWith('/api/')) {
      const safeMsg =
        err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unexpected server error.';
      res.status(500).json({
        code: 'internal_error',
        message: safeMsg,
      });
      return;
    }

    next(err);
  });

  if (IS_PROD && !isPersistentSecretConfigured()) {
    console.warn(
      '[Feature Toggle Console] WARNING: SESSION_SECRET is not set (or shorter than 16 characters). ' +
        'Sessions are using an ephemeral key and will be invalidated on restart or across instances.'
    );
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Feature Toggle Console server running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error(
    'Failed to start server:',
    err instanceof Error ? sanitizeErrorMessage(err.message) : 'startup_error'
  );
  process.exit(1);
});
