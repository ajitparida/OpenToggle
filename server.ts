import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_LD_ORIGINS,
  buildClearSessionCookieHeaders,
  handleSessionRequest,
  isHttpsRequest,
  isValidApiKeyFormat,
  readSessionFromRequest,
  verifySameOriginRequest,
  type LDRegion,
} from './api/_lib/sessionCrypto';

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

  // Secure LaunchDarkly REST API v2 proxy (Express 4 compatible)
  app.use('/api/ld', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');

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
      const { session, hadCookie } = readSessionFromRequest(req);
      let apiKey = session?.apiKey || '';
      let regionParam: string = session?.region || (req.header('x-ld-region') || 'us').toLowerCase();

      if (!apiKey) {
        const headerKey = req.header('x-ld-api-key')?.trim();
        if (isValidApiKeyFormat(headerKey)) {
          apiKey = headerKey.trim();
        }
      }

      if (!apiKey) {
        if (hadCookie) {
          res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttpsRequest(req)));
        }
        res.status(401).json({
          code: 'unauthorized',
          message: hadCookie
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
      const normalizedPath = pathnamePart.startsWith('/') ? pathnamePart : `/${pathnamePart}`;

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(normalizedPath);
      } catch {
        res.status(400).json({ code: 'invalid_path', message: 'Malformed URL encoding in API path.' });
        return;
      }

      // Block raw or percent-encoded path traversal, protocol injection, or control characters
      const hasUnsafeSegment = (p: string) =>
        p.includes('..') ||
        p.includes('//') ||
        p.includes('@') ||
        p.includes('\\') ||
        /[\x00-\x1f\x7f]/.test(p);

      if (hasUnsafeSegment(normalizedPath) || hasUnsafeSegment(decodedPath)) {
        res.status(400).json({ code: 'invalid_path', message: 'Invalid LaunchDarkly API path.' });
        return;
      }

      const targetUrl = new URL(`/api/v2${normalizedPath}`, baseOrigin);
      if (searchPart) {
        targetUrl.search = `?${searchPart}`;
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
      const message = err instanceof Error ? err.message : 'Unexpected proxy error.';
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
  console.error('Failed to start server:', err);
  process.exit(1);
});
