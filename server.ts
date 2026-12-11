import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleHealthCheckRequest } from './api/_lib/healthCheck.js';
import { handleProviderProxyRequest } from './api/_lib/proxyHandler.js';
import {
  BASE_SECURITY_HEADERS,
  buildProductionSecurityHeaders,
  resolveFramingPolicy,
} from './api/_lib/securityHeaders.js';
import {
  handleSessionRequest,
  isAiStudioPreviewRuntime,
  isHttpsRequest,
  isPersistentSecretConfigured,
  sanitizeErrorMessage,
} from './api/_lib/sessionCrypto.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function handleProviderProxy(req: Request, res: Response) {
  await handleProviderProxyRequest(req, res, { expressParsed: true });
}

async function createServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (IS_PROD) {
      const headers = buildProductionSecurityHeaders({
        isHttps: isHttpsRequest(req),
        isAiStudioPreview: isAiStudioPreviewRuntime(),
        env: process.env,
      });
      for (const header of headers) {
        res.setHeader(header.key, header.value);
      }
    } else {
      for (const header of BASE_SECURITY_HEADERS) {
        res.setHeader(header.key, header.value);
      }
    }
    next();
  });
  app.use(express.json({ limit: '2mb', type: ['application/json', 'application/*+json'] }));

  app.all('/api/health', async (req: Request, res: Response) => {
    await handleHealthCheckRequest(req, res);
  });

  // Encrypted HttpOnly session cookie endpoints (GET restore, POST create, PATCH extend, DELETE forget)
  app.all('/api/session', async (req: Request, res: Response) => {
    await handleSessionRequest(req, res);
  });

  // Hardened provider REST API proxy (primary generic route + legacy alias)
  app.use('/api/provider', handleProviderProxy);
  app.use('/api/ld', handleProviderProxy);

  // Return clean JSON 404 for unknown /api/* routes instead of falling through to SPA index.html
  app.all('/api/*', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');
    res.status(404).json({
      code: 'not_found',
      message: 'API endpoint not found.',
    });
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

  if (IS_PROD && process.env.ALLOW_EMBEDDED_IFRAME === 'true' && !isAiStudioPreviewRuntime()) {
    const framing = resolveFramingPolicy({ isAiStudioPreview: false, env: process.env });
    if (framing.mode === 'deny') {
      console.warn(
        '[Feature Toggle Console] WARNING: ALLOW_EMBEDDED_IFRAME=true is set, but framing remains ' +
          `DENIED (${framing.reason}). Set ALLOWED_FRAME_ANCESTORS to a comma-separated list of ` +
          'trusted HTTPS origins (e.g. https://portal.example.com) to allow embedding.'
      );
    }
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
