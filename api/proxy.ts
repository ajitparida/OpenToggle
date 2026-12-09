import type { ServerResponse } from 'node:http';
import { handleHealthCheckRequest } from './_lib/healthCheck.js';
import {
  handleProviderProxyRequest,
  type ProxyIncomingMessage,
} from './_lib/proxyHandler.js';
import { handleSessionRequest } from './_lib/sessionCrypto.js';

export default async function handler(req: ProxyIncomingMessage, res: ServerResponse) {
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

  await handleProviderProxyRequest(req, res);
}
