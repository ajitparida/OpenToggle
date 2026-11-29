import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_LD_ORIGINS,
  buildClearSessionCookieHeaders,
  buildRefreshedPayload,
  buildSetSessionCookieHeader,
  clampLaunchDarklyQueryParams,
  computeEffectiveExpiry,
  handleSessionRequest,
  isAllowedLaunchDarklyPath,
  isEmbeddedPreviewRequest,
  isHttpsRequest,
  isUnsafeProxyPath,
  isValidApiKeyFormat,
  readSessionFromRequest,
  sanitizeErrorMessage,
  sealSession,
  SESSION_EXPIRES_AT_HEADER,
  SESSION_REFRESH_HEADER,
  shouldRefreshSessionCookie,
  verifySameOriginRequest,
  type LDRegion,
} from './api/_lib/sessionCrypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  'application/json; domain-model=launchdarkly.semanticpatch',
  'application/json-patch+json',
]);

async function createServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '2mb', type: ['application/json', 'application/*+json'] }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  // Encrypted HttpOnly session cookie endpoints (GET restore, POST create, PATCH extend, DELETE forget)
  app.all('/api/session', async (req: Request, res: Response) => {
    await handleSessionRequest(req, res);
  });

  // Hardened LaunchDarkly REST API v2 proxy (Express 4 compatible)
  app.use('/api/ld', async (req: Request, res: Response) => {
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

      if (method !== 'GET') {
        const csrfCheck = verifySameOriginRequest(req);
        if (!csrfCheck.ok) {
          res.status(403).json({ code: 'csrf_rejected', message: csrfCheck.message });
          return;
        }
      }

      // Prefer decrypted HttpOnly session cookie (or sealed header fallback in strict iframes)
      const readResult = readSessionFromRequest(req);
      const { session, hadCookie, ephemeralMismatch } = readResult;
      let apiKey = session?.apiKey || '';
      // Strictly pin upstream host region to the sealed session whenever a session is active
      const regionParam: string = session
        ? session.region
        : (req.header('x-ld-region') || 'us').toLowerCase();

      if (!apiKey) {
        const headerKey = req.header('x-ld-api-key')?.trim();
        if (isValidApiKeyFormat(headerKey)) {
          apiKey = headerKey.trim();
        }
      }

      if (!apiKey) {
        if (hadCookie) {
          res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
        }
        res.status(401).json({
          code: ephemeralMismatch ? 'session_secret_missing' : 'unauthorized',
          message: ephemeralMismatch
            ? 'Session cookie could not be decrypted because SESSION_SECRET is not set on this server. Add a 32+ character SESSION_SECRET environment variable and restart/redeploy.'
            : hadCookie
              ? 'Your saved LaunchDarkly session has expired. Please reconnect your Access Token.'
              : 'Missing or invalid LaunchDarkly API Access Token.',
        });
        return;
      }

      const baseOrigin = ALLOWED_LD_ORIGINS[regionParam as LDRegion];
      if (!baseOrigin) {
        res.status(400).json({
          code: 'invalid_region',
          message: 'Region must be "us" or "eu".',
        });
        return;
      }

      // Extract relative LaunchDarkly API path safely from req.url (already stripped of /api/ld)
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
        res.status(400).json({ code: 'invalid_path', message: 'Invalid LaunchDarkly API path.' });
        return;
      }

      if (!isAllowedLaunchDarklyPath(method, decodedPath)) {
        res.status(403).json({
          code: 'path_not_allowed',
          message: 'This LaunchDarkly API endpoint is not permitted by the proxy allowlist.',
        });
        return;
      }

      const targetUrl = new URL(`/api/v2${normalizedPath}`, baseOrigin);
      if (searchPart) {
        const searchParams = new URLSearchParams(searchPart);
        clampLaunchDarklyQueryParams(method, decodedPath, searchParams);
        const clampedSearch = searchParams.toString();
        if (clampedSearch) {
          targetUrl.search = `?${clampedSearch}`;
        }
      }

      // Strict host & /api/v2/ path confinement check
      if (
        targetUrl.origin !== baseOrigin ||
        targetUrl.protocol !== 'https:' ||
        !targetUrl.pathname.startsWith('/api/v2/')
      ) {
        res.status(400).json({ code: 'invalid_target', message: 'Target host or path is not permitted.' });
        return;
      }

      const incomingContentType = (req.header('content-type') || 'application/json').toLowerCase().trim();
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

      if (req.header('x-ld-beta') === 'true') {
        headers['LD-API-Version'] = 'beta';
      }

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
        res.status(502).json({
          code: 'unexpected_redirect',
          message: 'Upstream LaunchDarkly API returned an unexpected redirect.',
        });
        return;
      }

      // Handle 401, 403, and 429 distinctly: ONLY 401 clears the session cookie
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

      // Forward useful rate-limit headers without leaking credentials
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

      const rawBody = await upstreamRes.text();
      res.status(upstreamRes.status);
      const upstreamCt = (upstreamRes.headers.get('content-type') || '').toLowerCase();
      res.setHeader(
        'Content-Type',
        upstreamCt.includes('application/json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'
      );
      res.send(rawBody);
    } catch (err) {
      const message =
        err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unexpected proxy error.';
      res.status(502).json({
        code: 'upstream_error',
        message: `Unable to reach LaunchDarkly API: ${message}`,
      });
    }
  });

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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LaunchDarkly Console server running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? sanitizeErrorMessage(err.message) : 'startup_error');
  process.exit(1);
});
