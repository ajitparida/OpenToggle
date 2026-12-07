import dns from 'node:dns/promises';
import net from 'node:net';

export type ApiRegion = 'us' | 'eu' | 'custom';
export type ProviderId = 'rest-v2' | 'flagsmith' | 'unleash' | 'growthbook' | 'split' | 'custom';
export type AuthHeaderName = 'Authorization' | 'X-API-Key' | 'Api-Key' | 'X-Auth-Token';
export type AuthScheme = 'raw' | 'Bearer' | 'Token' | 'Api-Key';

export interface ServerProviderConfig {
  providerId: ProviderId;
  providerName: string;
  region: ApiRegion;
  apiBaseUrl: string;
  apiPathPrefix: string;
  authHeaderName: AuthHeaderName;
  authScheme: AuthScheme;
  apiVersionHeader?: string;
  apiVersionValue?: string;
}

interface ServerProviderPreset {
  id: ProviderId;
  name: string;
  supportsRegions: boolean;
  defaultBaseUrl: string;
  euBaseUrl?: string;
  defaultPathPrefix: string;
  defaultAuthHeaderName: AuthHeaderName;
  defaultAuthScheme: AuthScheme;
  defaultApiVersionHeader?: string;
  defaultApiVersionValue?: string;
  healthAuthPath: string;
  healthPublicPath?: string;
  fallbackVerifyPath: string;
}

export const DEFAULT_PROVIDER_ID: ProviderId = 'rest-v2';

function resolveServerHttpsOrigin(candidate: string | undefined, fallback: string): string {
  const trimmed = candidate?.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.hostname.includes('.')) {
      return parsed.origin;
    }
  } catch {
    // Ignore non-URL placeholder values
  }
  return fallback;
}

const DEFAULT_US_ORIGIN = resolveServerHttpsOrigin(
  process.env.FLAG_API_US_BASE_URL,
  'https://app.launchdarkly.com'
);
const DEFAULT_EU_ORIGIN = resolveServerHttpsOrigin(
  process.env.FLAG_API_EU_BASE_URL,
  'https://app.eu.launchdarkly.com'
);

export const ALLOWED_PROVIDER_IDS = new Set<ProviderId>([
  'rest-v2',
  'flagsmith',
  'unleash',
  'growthbook',
  'split',
  'custom',
]);

export const ALLOWED_AUTH_HEADERS = new Set<AuthHeaderName>([
  'Authorization',
  'X-API-Key',
  'Api-Key',
  'X-Auth-Token',
]);

export const ALLOWED_AUTH_SCHEMES = new Set<AuthScheme>(['raw', 'Bearer', 'Token', 'Api-Key']);

const FORBIDDEN_VERSION_HEADERS = new Set([
  'host',
  'cookie',
  'set-cookie',
  'origin',
  'referer',
  'authorization',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
  'proxy-authorization',
]);

const SERVER_PROVIDER_PRESETS: Record<ProviderId, ServerProviderPreset> = {
  'rest-v2': {
    id: 'rest-v2',
    name: 'LaunchDarkly',
    supportsRegions: true,
    defaultBaseUrl: DEFAULT_US_ORIGIN,
    euBaseUrl: DEFAULT_EU_ORIGIN,
    defaultPathPrefix: '/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'raw',
    defaultApiVersionHeader: 'LD-API-Version',
    defaultApiVersionValue: '20240415',
    healthAuthPath: '/caller-identity',
    healthPublicPath: '/public-ip-list',
    fallbackVerifyPath: '/projects?limit=1',
  },
  flagsmith: {
    id: 'flagsmith',
    name: 'Flagsmith',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.flagsmith.com',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Token',
    healthAuthPath: '/projects/',
    fallbackVerifyPath: '/organisations/',
  },
  unleash: {
    id: 'unleash',
    name: 'Unleash',
    supportsRegions: false,
    defaultBaseUrl: 'https://app.unleash-hosted.com',
    defaultPathPrefix: '/api/admin',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'raw',
    healthAuthPath: '/projects',
    fallbackVerifyPath: '/features',
  },
  growthbook: {
    id: 'growthbook',
    name: 'GrowthBook',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.growthbook.io',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    healthAuthPath: '/projects',
    fallbackVerifyPath: '/features',
  },
  split: {
    id: 'split',
    name: 'Split / Harness FME',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.split.io',
    defaultPathPrefix: '/internal/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    healthAuthPath: '/workspaces',
    fallbackVerifyPath: '/environments',
  },
  custom: {
    id: 'custom',
    name: 'Custom Provider',
    supportsRegions: false,
    defaultBaseUrl: '',
    defaultPathPrefix: '/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    healthAuthPath: '/projects',
    fallbackVerifyPath: '/caller-identity',
  },
};

export function getServerProviderPreset(providerId: ProviderId): ServerProviderPreset {
  return SERVER_PROVIDER_PRESETS[providerId] || SERVER_PROVIDER_PRESETS['rest-v2'];
}

export function buildDefaultServerProviderConfig(
  providerId: ProviderId = 'rest-v2',
  region: ApiRegion = 'us'
): ServerProviderConfig {
  const preset = getServerProviderPreset(providerId);
  const normalizedRegion: ApiRegion = preset.supportsRegions
    ? region === 'eu'
      ? 'eu'
      : 'us'
    : 'custom';
  const apiBaseUrl =
    preset.supportsRegions && normalizedRegion === 'eu' && preset.euBaseUrl
      ? preset.euBaseUrl
      : preset.defaultBaseUrl;

  return {
    providerId: preset.id,
    providerName: preset.name,
    region: normalizedRegion,
    apiBaseUrl,
    apiPathPrefix: preset.defaultPathPrefix,
    authHeaderName: preset.defaultAuthHeaderName,
    authScheme: preset.defaultAuthScheme,
    apiVersionHeader: preset.defaultApiVersionHeader,
    apiVersionValue: preset.defaultApiVersionValue,
  };
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0) return true; // 192.0.0.0/16 reserved
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 unique local
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (lower.startsWith('ff')) return true; // multicast
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIpv4(mapped);
    }
  }
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIpv4(ip);
  if (family === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return true;
  if (net.isIP(host) !== 0) return true; // Block raw IP literals in user-supplied URLs
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    !host.includes('.')
  ) {
    return true;
  }
  return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host);
}

/**
 * Validates and normalizes an upstream provider base URL to prevent SSRF and open-proxy abuse.
 * Enforces HTTPS, public FQDN, no credentials/query/hash, and safe port restrictions.
 */
export function validateProviderBaseUrlSync(
  rawUrl: unknown
): { ok: true; origin: string; hostname: string } | { ok: false; message: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, message: 'Provider API Base URL is required.' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 256 || /[\r\n\x00-\x1f\x7f\s]/.test(trimmed)) {
    return { ok: false, message: 'Provider API Base URL contains invalid characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Provider API Base URL must be a valid HTTPS URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, message: 'Provider API Base URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, message: 'Credentials must not be embedded in the API Base URL.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, message: 'API Base URL must not include query parameters or fragments.' };
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '8443') {
    return { ok: false, message: 'Only standard HTTPS ports (443 or 8443) are permitted.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      message: 'Private, loopback, link-local, or raw IP addresses are not permitted for Provider API URLs.',
    };
  }

  return {
    ok: true,
    origin: parsed.origin,
    hostname: parsed.hostname.toLowerCase(),
  };
}

/**
 * Resolves DNS for a provider hostname and blocks any loopback, link-local, or private IP targets.
 */
export async function verifyPublicProviderHost(
  hostname: string
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (isBlockedHostname(hostname)) {
    return {
      ok: false,
      message: 'Provider host is not a permitted public domain.',
    };
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      return { ok: false, message: `Unable to resolve provider host "${hostname}".` };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          message: 'Provider host resolves to a private or reserved network address and was blocked.',
        };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, message: `Unable to resolve provider host "${hostname}".` };
  }
}

export function normalizePathPrefix(
  rawPrefix: unknown,
  fallback: string
): { ok: true; prefix: string } | { ok: false; message: string } {
  if (rawPrefix === undefined || rawPrefix === null) {
    return { ok: true, prefix: fallback };
  }
  if (typeof rawPrefix !== 'string') {
    return { ok: false, message: 'API path prefix must be a string.' };
  }
  const trimmed = rawPrefix.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') {
    return { ok: true, prefix: '' };
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (
    withLeading.includes('..') ||
    withLeading.includes('//') ||
    !/^(\/[a-zA-Z0-9._-]+){1,4}$/.test(withLeading)
  ) {
    return {
      ok: false,
      message: 'API path prefix must contain only clean path segments (e.g. /api/v2).',
    };
  }
  return { ok: true, prefix: withLeading };
}

export function validateProviderConfigInput(raw: {
  providerId?: unknown;
  providerName?: unknown;
  region?: unknown;
  apiBaseUrl?: unknown;
  apiPathPrefix?: unknown;
  authHeaderName?: unknown;
  authScheme?: unknown;
  apiVersionHeader?: unknown;
  apiVersionValue?: unknown;
}): { ok: true; config: ServerProviderConfig } | { ok: false; message: string } {
  const normalizedRawId =
    typeof raw.providerId === 'string' ? raw.providerId.trim().toLowerCase() : '';
  const rawProviderId: ProviderId =
    normalizedRawId === 'launchdarkly'
      ? DEFAULT_PROVIDER_ID
      : ALLOWED_PROVIDER_IDS.has(normalizedRawId as ProviderId)
        ? (normalizedRawId as ProviderId)
        : DEFAULT_PROVIDER_ID;

  const preset = getServerProviderPreset(rawProviderId);

  const rawRegion = typeof raw.region === 'string' ? raw.region.toLowerCase().trim() : 'us';
  let region: ApiRegion;
  if (preset.supportsRegions) {
    if (rawRegion === 'us' || rawRegion === 'eu' || rawRegion === 'custom') {
      region = rawRegion;
    } else {
      return { ok: false, message: 'Region must be "us", "eu", or "custom".' };
    }
  } else {
    region = 'custom';
  }

  let candidateBaseUrl: string;
  if (typeof raw.apiBaseUrl === 'string' && raw.apiBaseUrl.trim().length > 0) {
    candidateBaseUrl = raw.apiBaseUrl.trim();
  } else if (preset.supportsRegions && region === 'eu' && preset.euBaseUrl) {
    candidateBaseUrl = preset.euBaseUrl;
  } else {
    candidateBaseUrl = preset.defaultBaseUrl;
  }

  const urlCheck = validateProviderBaseUrlSync(candidateBaseUrl);
  if (!urlCheck.ok) {
    return urlCheck;
  }

  const prefixCheck = normalizePathPrefix(raw.apiPathPrefix, preset.defaultPathPrefix);
  if (!prefixCheck.ok) {
    return prefixCheck;
  }

  const authHeaderName: AuthHeaderName =
    typeof raw.authHeaderName === 'string' &&
    ALLOWED_AUTH_HEADERS.has(raw.authHeaderName as AuthHeaderName)
      ? (raw.authHeaderName as AuthHeaderName)
      : preset.defaultAuthHeaderName;

  const authScheme: AuthScheme =
    typeof raw.authScheme === 'string' && ALLOWED_AUTH_SCHEMES.has(raw.authScheme as AuthScheme)
      ? (raw.authScheme as AuthScheme)
      : preset.defaultAuthScheme;

  let apiVersionHeader: string | undefined;
  let apiVersionValue: string | undefined;

  const rawVerHeader =
    raw.apiVersionHeader === undefined
      ? preset.defaultApiVersionHeader
      : typeof raw.apiVersionHeader === 'string'
        ? raw.apiVersionHeader.trim()
        : '';
  const rawVerValue =
    raw.apiVersionValue === undefined
      ? preset.defaultApiVersionValue
      : typeof raw.apiVersionValue === 'string'
        ? raw.apiVersionValue.trim()
        : '';

  if (rawVerHeader) {
    if (
      !/^[A-Za-z0-9-]{2,40}$/.test(rawVerHeader) ||
      FORBIDDEN_VERSION_HEADERS.has(rawVerHeader.toLowerCase())
    ) {
      return { ok: false, message: 'API version header name is not allowed.' };
    }
    if (rawVerValue) {
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(rawVerValue)) {
        return { ok: false, message: 'API version header value contains invalid characters.' };
      }
      apiVersionHeader = rawVerHeader;
      apiVersionValue = rawVerValue;
    }
  }

  const customName =
    typeof raw.providerName === 'string' && raw.providerName.trim()
      ? raw.providerName.trim().slice(0, 48)
      : preset.name;

  return {
    ok: true,
    config: {
      providerId: preset.id,
      providerName: customName,
      region,
      apiBaseUrl: urlCheck.origin,
      apiPathPrefix: prefixCheck.prefix,
      authHeaderName,
      authScheme,
      apiVersionHeader,
      apiVersionValue,
    },
  };
}

export function buildProviderAuthHeaders(
  provider: ServerProviderConfig,
  apiKey: string,
  options?: { betaVersion?: boolean }
): Record<string, string> {
  const token = apiKey.trim();
  const formattedAuth =
    provider.authScheme === 'raw' ? token : `${provider.authScheme} ${token}`;

  const headers: Record<string, string> = {
    [provider.authHeaderName]: formattedAuth,
    Accept: 'application/json',
    'User-Agent': 'FeatureToggleConsole/1.0',
  };

  if (provider.apiVersionHeader && provider.apiVersionValue) {
    headers[provider.apiVersionHeader] = options?.betaVersion ? 'beta' : provider.apiVersionValue;
  }

  return headers;
}

export function isHtmlResponseBody(contentType: string, body: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  const trimmed = body.trim().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    /<(html|head|body|title|h1)\b/i.test(trimmed)
  );
}

export function formatUpstreamNonJsonError(
  status: number,
  providerName: string,
  method: string
): { code: string; message: string } {
  if (status === 401) {
    return {
      code: 'unauthorized',
      message: `${providerName} rejected the API key (401 Unauthorized). Please reconnect with a valid token.`,
    };
  }
  if (status === 403) {
    return {
      code: 'forbidden',
      message: `Access denied by ${providerName} (403 Forbidden) on ${method}. Your API token may lack write permissions for this resource, or a network firewall/proxy blocked the request.`,
    };
  }
  if (status === 404) {
    return {
      code: 'not_found',
      message: `The requested resource was not found on ${providerName} (404 Not Found).`,
    };
  }
  if (status === 429) {
    return {
      code: 'rate_limited',
      message: `${providerName} API rate limit exceeded (429). Please wait a moment and try again.`,
    };
  }
  if (status >= 500) {
    return {
      code: 'upstream_unavailable',
      message: `${providerName} returned a server error (${status}). Please try again shortly.`,
    };
  }
  return {
    code: 'upstream_error',
    message: `${providerName} returned an unexpected error (HTTP ${status}).`,
  };
}
