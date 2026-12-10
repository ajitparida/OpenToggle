import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ALLOWED_PROVIDER_IDS,
  buildDefaultServerProviderConfig,
  buildProviderAuthHeaders,
  getServerProviderPreset,
  pinnedHttpsFetch,
  validateProviderBaseUrlSync,
  verifyPublicProviderHost,
  type ApiRegion,
  type ProviderId,
} from './providers.js';
import {
  getClientIp,
  readSessionFromRequest,
  sanitizeErrorMessage,
  verifySameOriginRequest,
} from './sessionCrypto.js';

export type HealthStatus = 'operational' | 'degraded' | 'unauthorized' | 'unreachable';

export interface HealthCheckResponse {
  ok: boolean;
  status: HealthStatus;
  providerId: ProviderId;
  providerName: string;
  region: ApiRegion;
  host: string;
  endpoint: string;
  authenticated: boolean;
  httpStatus: number | null;
  latencyMs: number;
  checkedAt: number;
  message: string;
}

const HEALTH_TIMEOUT_MS = 8_000;
const DEGRADED_LATENCY_MS = 2_500;
const HEALTH_WINDOW_MS = 60 * 1000;
const HEALTH_MAX_ATTEMPTS = 30;
const MAX_HEALTH_IPS = 2000;
const healthHits = new Map<string, number[]>();

function checkHealthRateLimit(
  req: IncomingMessage
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - HEALTH_WINDOW_MS;
  const ip = getClientIp(req);

  const existing = (healthHits.get(ip) || []).filter((ts) => ts > cutoff);
  if (existing.length >= HEALTH_MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((existing[0] + HEALTH_WINDOW_MS - now) / 1000));
    healthHits.set(ip, existing);
    return { allowed: false, retryAfterSec };
  }

  existing.push(now);
  healthHits.set(ip, existing);

  if (healthHits.size > MAX_HEALTH_IPS) {
    for (const [key, timestamps] of healthHits) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        healthHits.delete(key);
      } else {
        healthHits.set(key, fresh);
      }
      if (healthHits.size <= MAX_HEALTH_IPS * 0.8) break;
    }
  }

  return { allowed: true };
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export async function handleHealthCheckRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    sendJson(res, 405, {
      ok: false,
      code: 'method_not_allowed',
      message: `Method ${method} is not allowed.`,
    });
    return;
  }

  const rateLimit = checkHealthRateLimit(req);
  if (!rateLimit.allowed) {
    res.setHeader('Retry-After', String(rateLimit.retryAfterSec));
    sendJson(res, 429, {
      ok: false,
      status: 'degraded',
      message: `Health check rate limit exceeded. Retry in ${rateLimit.retryAfterSec}s.`,
    });
    return;
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const requestedRegionParam = (parsedUrl.searchParams.get('region') || '').toLowerCase().trim();
  const requestedRegion: ApiRegion = requestedRegionParam === 'eu' ? 'eu' : 'us';
  const requestedProviderParam = (parsedUrl.searchParams.get('provider') || '').toLowerCase().trim();
  const requestedProviderId: ProviderId = ALLOWED_PROVIDER_IDS.has(
    requestedProviderParam as ProviderId
  )
    ? (requestedProviderParam as ProviderId)
    : 'rest-v2';

  // Only inspect the encrypted session cookie when called from same-origin app requests
  const sameOriginOk = verifySameOriginRequest(req).ok;
  const session = sameOriginOk ? readSessionFromRequest(req).session : null;

  const activeProvider = session
    ? session.provider
    : buildDefaultServerProviderConfig(
        requestedProviderId === 'custom' ? 'rest-v2' : requestedProviderId,
        requestedRegion
      );

  const preset = getServerProviderPreset(activeProvider.providerId);
  const authenticated = Boolean(session);

  const urlCheck = validateProviderBaseUrlSync(activeProvider.apiBaseUrl);
  if (!urlCheck.ok) {
    sendJson(res, 200, {
      ok: false,
      status: 'unreachable',
      providerId: activeProvider.providerId,
      providerName: activeProvider.providerName,
      region: activeProvider.region,
      host: activeProvider.apiBaseUrl,
      endpoint: activeProvider.apiPathPrefix || '/',
      authenticated,
      httpStatus: null,
      latencyMs: 1,
      checkedAt: Date.now(),
      message: urlCheck.message,
    } satisfies HealthCheckResponse);
    return;
  }

  const dnsCheck = await verifyPublicProviderHost(urlCheck.hostname);
  if (!dnsCheck.ok) {
    sendJson(res, 200, {
      ok: false,
      status: 'unreachable',
      providerId: activeProvider.providerId,
      providerName: activeProvider.providerName,
      region: activeProvider.region,
      host: urlCheck.hostname,
      endpoint: activeProvider.apiPathPrefix || '/',
      authenticated,
      httpStatus: null,
      latencyMs: 1,
      checkedAt: Date.now(),
      message: dnsCheck.message,
    } satisfies HealthCheckResponse);
    return;
  }

  const probeSubPath = authenticated
    ? preset.healthAuthPath
    : preset.healthPublicPath || preset.healthAuthPath;
  const endpoint = `${activeProvider.apiPathPrefix}${probeSubPath}`;
  const targetUrl = `${urlCheck.origin}${endpoint}`;
  const host = new URL(urlCheck.origin).host;
  const providerLabel = activeProvider.providerName || preset.name;

  const headers: Record<string, string> = session
    ? buildProviderAuthHeaders(activeProvider, session.apiKey)
    : {
        Accept: 'application/json',
        ...(activeProvider.apiVersionHeader && activeProvider.apiVersionValue
          ? { [activeProvider.apiVersionHeader]: activeProvider.apiVersionValue }
          : {}),
      };

  const startedAt = Date.now();

  try {
    const upstreamRes = await pinnedHttpsFetch(
      targetUrl,
      {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      },
      dnsCheck.addresses
    );

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const checkedAt = Date.now();
    const httpStatus = upstreamRes.status;

    try {
      await upstreamRes.body?.cancel();
    } catch {
      // Ignore stream close failures on health probe
    }

    let status: HealthStatus;
    let ok = false;
    let message: string;

    if (httpStatus >= 200 && httpStatus < 300) {
      if (latencyMs >= DEGRADED_LATENCY_MS) {
        status = 'degraded';
        ok = true;
        message = `${providerLabel} API responded slowly (${latencyMs}ms).`;
      } else {
        status = 'operational';
        ok = true;
        message = authenticated
          ? `${providerLabel} API is reachable and your session key is valid.`
          : `${providerLabel} API is reachable and responding normally.`;
      }
    } else if (httpStatus === 401 && !authenticated && !preset.healthPublicPath) {
      // Unauthenticated probe on providers without a public endpoint confirms API reachability
      status = latencyMs >= DEGRADED_LATENCY_MS ? 'degraded' : 'operational';
      ok = true;
      message = `${providerLabel} API is reachable (authentication required for requests).`;
    } else if (httpStatus === 401 && authenticated) {
      status = 'unauthorized';
      ok = false;
      message = `${providerLabel} API is reachable, but your API key was rejected (401).`;
    } else if (httpStatus === 429) {
      status = 'degraded';
      ok = false;
      message = `${providerLabel} API is rate limiting requests (429).`;
    } else if (httpStatus >= 300 && httpStatus < 400) {
      status = 'degraded';
      ok = false;
      message = `${providerLabel} API returned an unexpected redirect (${httpStatus}).`;
    } else if (httpStatus >= 500) {
      status = 'unreachable';
      ok = false;
      message = `${providerLabel} API returned a server error (${httpStatus}).`;
    } else {
      status = 'degraded';
      ok = false;
      message = `${providerLabel} API returned HTTP ${httpStatus}.`;
    }

    const payload: HealthCheckResponse = {
      ok,
      status,
      providerId: activeProvider.providerId,
      providerName: providerLabel,
      region: activeProvider.region,
      host,
      endpoint,
      authenticated,
      httpStatus,
      latencyMs,
      checkedAt,
      message,
    };
    sendJson(res, 200, payload);
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const checkedAt = Date.now();
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const detail = err instanceof Error ? sanitizeErrorMessage(err.message) : 'Connection failed';

    const payload: HealthCheckResponse = {
      ok: false,
      status: 'unreachable',
      providerId: activeProvider.providerId,
      providerName: providerLabel,
      region: activeProvider.region,
      host,
      endpoint,
      authenticated,
      httpStatus: null,
      latencyMs,
      checkedAt,
      message: isTimeout
        ? `${providerLabel} API timed out after ${Math.round(HEALTH_TIMEOUT_MS / 1000)}s.`
        : `Unable to reach ${providerLabel} API: ${detail}`,
    };
    sendJson(res, 200, payload);
  }
}
