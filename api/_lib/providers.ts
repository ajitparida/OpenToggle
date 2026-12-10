import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

export interface PinnedHostAddress {
  address: string;
  family: 4 | 6;
}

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
  'x-api-key',
  'api-key',
  'x-auth-token',
  'accept',
  'user-agent',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'te',
  'upgrade',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-vercel-forwarded-for',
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
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 this network
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 & 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved / broadcast
  return false;
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  const ip = rawIp.trim().toLowerCase();
  if (!ip || ip.includes('%')) {
    // Zone-scoped IPv6 addresses (e.g., fe80::1%eth0) are never public routable hosts
    return null;
  }

  let normalized = ip;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map((n) => Number(n));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };

  let groups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0]);
    const right = parseGroups(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const all = parseGroups(doubleColonParts[0]);
    if (!all || all.length !== 8) return null;
    groups = all;
  }

  let value = 0n;
  for (const g of groups) {
    value = (value << 16n) | BigInt(g);
  }
  return value;
}

function ipv4FromLow32Bits(v6: bigint): string {
  const low32 = Number(v6 & 0xffffffffn);
  return [
    (low32 >>> 24) & 0xff,
    (low32 >>> 16) & 0xff,
    (low32 >>> 8) & 0xff,
    low32 & 0xff,
  ].join('.');
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const val = parseIpv6ToBigInt(ip);
  if (val === null) return true; // Fail closed on unparseable or zone-scoped IPv6

  // ::/128 unspecified & ::1/128 loopback
  if (val === 0n || val === 1n) return true;

  // ::ffff:0:0/96 IPv4-mapped IPv6 (covers both ::ffff:169.254.169.254 and ::ffff:a9fe:a9fe)
  if (val >> 32n === 0xffffn) {
    return isPrivateOrReservedIpv4(ipv4FromLow32Bits(val));
  }

  // ::/96 deprecated IPv4-compatible IPv6
  if (val >> 32n === 0n) return true;

  // ::ffff:0:0:0/96 IPv4-translated (SIIT)
  if (val >> 32n === 0xffff0000n) return true;

  // 64:ff9b::/96 well-known NAT64 & 64:ff9b:1::/48 local-use NAT64
  if (val >> 32n === 0x0064ff9b0000000000000000n) return true;
  if (val >> 80n === 0x0064ff9b0001n) return true;

  // 100::/64 discard-only prefix
  if (val >> 64n === 0x0100000000000000n) return true;

  // 2001::/32 Teredo, 2001:2::/48 benchmarking, 2001:db8::/32 documentation
  const top32 = val >> 96n;
  if (top32 === 0x20010000n || top32 === 0x20010db8n) return true;
  if (val >> 80n === 0x200100020000n) return true;

  // 2002::/16 6to4 (can embed arbitrary private IPv4 targets)
  if (val >> 112n === 0x2002n) return true;

  // fc00::/7 unique local addresses (fc00:: - fdff::)
  if (val >> 121n === 0x7en) return true;

  // fe80::/10 link-local & fec0::/10 deprecated site-local
  const top10 = val >> 118n;
  if (top10 === 0x3fan || top10 === 0x3fbn) return true;

  // ff00::/8 multicast
  if (val >> 120n === 0xffn) return true;

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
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
 * Resolves DNS for a provider hostname, validates every returned record against private/reserved
 * IPv4/IPv6 ranges, and returns the validated addresses for connection pinning.
 */
export async function verifyPublicProviderHost(
  hostname: string
): Promise<{ ok: true; addresses: PinnedHostAddress[] } | { ok: false; message: string }> {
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
    const seen = new Set<string>();
    const addresses: PinnedHostAddress[] = [];
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          message: 'Provider host resolves to a private or reserved network address and was blocked.',
        };
      }
      const detectedFamily = net.isIP(rec.address);
      const family: 4 | 6 = rec.family === 6 || detectedFamily === 6 ? 6 : 4;
      if (!seen.has(rec.address)) {
        seen.add(rec.address);
        addresses.push({ address: rec.address, family });
      }
    }
    if (!addresses.length) {
      return { ok: false, message: `Unable to resolve provider host "${hostname}".` };
    }
    return { ok: true, addresses };
  } catch {
    return { ok: false, message: `Unable to resolve provider host "${hostname}".` };
  }
}

type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | PinnedHostAddress[],
  family?: number
) => void;

/**
 * Builds a Node.js `net.connect` lookup callback strictly pinned to pre-validated public IPs.
 * Prevents DNS rebinding by ensuring outbound sockets never perform a second DNS lookup.
 */
export function createPinnedLookup(addresses: PinnedHostAddress[]) {
  if (!addresses.length || addresses.some((a) => isPrivateOrReservedIp(a.address))) {
    throw new Error('Blocked outbound connection: unvalidated or private target IP address.');
  }
  const frozen: PinnedHostAddress[] = addresses.map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

  return function pinnedLookup(
    _hostname: string,
    options: number | { family?: number; all?: boolean } | PinnedLookupCallback,
    callback?: PinnedLookupCallback
  ) {
    let cb: PinnedLookupCallback | undefined = callback;
    let requestedFamily: 4 | 6 | undefined;
    let wantAll = false;

    if (typeof options === 'function') {
      cb = options;
    } else if (typeof options === 'number') {
      requestedFamily = options === 4 || options === 6 ? options : undefined;
    } else if (options && typeof options === 'object') {
      requestedFamily = options.family === 4 || options.family === 6 ? options.family : undefined;
      wantAll = Boolean(options.all);
    }

    if (!cb) return;

    const matching = requestedFamily
      ? frozen.filter((a) => a.family === requestedFamily)
      : frozen;

    if (!matching.length) {
      const err = new Error(
        'No pinned public IP address matches the requested address family.'
      ) as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      cb(err, wantAll ? [] : '', 0);
      return;
    }

    if (wantAll) {
      cb(
        null,
        matching.map((a) => ({ address: a.address, family: a.family }))
      );
    } else {
      cb(null, matching[0].address, matching[0].family);
    }
  };
}

function normalizeOutboundHeaders(rawHeaders: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  if (rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const [key, value] of rawHeaders) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value !== undefined) {
      out[key] = String(value);
    }
  }
  return out;
}

/**
 * Performs an HTTPS outbound request pinned directly to pre-validated public IP addresses while
 * preserving strict TLS hostname verification, SNI (`servername`), and manual redirect handling.
 */
export async function pinnedHttpsFetch(
  urlInput: string,
  init: RequestInit,
  pinnedAddresses: PinnedHostAddress[]
): Promise<Response> {
  const parsed = new URL(urlInput);
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS outbound provider requests are permitted.');
  }

  // Unconditionally validate and freeze pinned public IPs before any transport dispatch
  const pinnedLookup = createPinnedLookup(pinnedAddresses);

  // Respect explicit Vitest globalThis.fetch spies in unit tests while always using real
  // DNS-pinned node:https sockets in production, dev, and real-socket integration tests.
  if (
    process.env.VITEST === 'true' &&
    typeof (globalThis.fetch as unknown as { mock?: unknown }).mock === 'object'
  ) {
    return globalThis.fetch(urlInput, {
      ...init,
      redirect: 'manual',
    });
  }

  const method = (init.method || 'GET').toUpperCase();
  const headers = normalizeOutboundHeaders(init.headers);
  const port = parsed.port ? Number(parsed.port) : 443;
  const pathWithSearch = `${parsed.pathname}${parsed.search}`;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port,
        path: pathWithSearch,
        method,
        headers,
        servername: parsed.hostname,
        rejectUnauthorized: true,
        agent: false,
        lookup: pinnedLookup as unknown as https.RequestOptions['lookup'],
        signal: init.signal ?? undefined,
      },
      (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;

        const status = res.statusCode ?? 502;
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) {
              responseHeaders.append(key, item);
            }
          } else {
            responseHeaders.set(key, value);
          }
        }

        if (status === 204 || status === 205 || status === 304) {
          res.resume();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }

        const webStream = Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>;
        resolve(new Response(webStream, { status, headers: responseHeaders }));
      }
    );

    req.on('error', (err) => {
      if (init.signal?.aborted && init.signal.reason) {
        settleReject(init.signal.reason);
      } else {
        settleReject(err);
      }
    });

    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === 'string' || Buffer.isBuffer(init.body)) {
        req.write(init.body);
      } else if (init.body instanceof Uint8Array) {
        req.write(Buffer.from(init.body));
      } else {
        req.destroy();
        settleReject(new Error('Unsupported outbound request body type.'));
        return;
      }
    }

    req.end();
  });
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
    /(?:^|\/)\.(?:\/|$)/.test(withLeading) ||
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
  let rawProviderId: ProviderId;
  if (raw.providerId === undefined || raw.providerId === null || raw.providerId === '') {
    rawProviderId = DEFAULT_PROVIDER_ID;
  } else if (typeof raw.providerId !== 'string') {
    return { ok: false, message: 'Provider ID must be a string.' };
  } else {
    const normalizedRawId = raw.providerId.trim().toLowerCase();
    if (normalizedRawId === 'launchdarkly') {
      rawProviderId = DEFAULT_PROVIDER_ID;
    } else if (ALLOWED_PROVIDER_IDS.has(normalizedRawId as ProviderId)) {
      rawProviderId = normalizedRawId as ProviderId;
    } else {
      return {
        ok: false,
        message: `Unsupported provider ID "${raw.providerId.trim().slice(0, 40)}".`,
      };
    }
  }

  const preset = getServerProviderPreset(rawProviderId);

  let rawRegion = 'us';
  if (raw.region !== undefined && raw.region !== null && raw.region !== '') {
    if (typeof raw.region !== 'string') {
      return { ok: false, message: 'Region must be "us", "eu", or "custom".' };
    }
    rawRegion = raw.region.toLowerCase().trim();
    if (rawRegion !== 'us' && rawRegion !== 'eu' && rawRegion !== 'custom') {
      return { ok: false, message: 'Region must be "us", "eu", or "custom".' };
    }
  }

  const region: ApiRegion = preset.supportsRegions ? (rawRegion as ApiRegion) : 'custom';

  let candidateBaseUrl: string;
  if (raw.apiBaseUrl !== undefined && raw.apiBaseUrl !== null && raw.apiBaseUrl !== '') {
    if (typeof raw.apiBaseUrl !== 'string') {
      return { ok: false, message: 'Provider API Base URL must be a string.' };
    }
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

  let authHeaderName: AuthHeaderName;
  if (
    raw.authHeaderName === undefined ||
    raw.authHeaderName === null ||
    raw.authHeaderName === ''
  ) {
    authHeaderName = preset.defaultAuthHeaderName;
  } else if (
    typeof raw.authHeaderName !== 'string' ||
    !ALLOWED_AUTH_HEADERS.has(raw.authHeaderName as AuthHeaderName)
  ) {
    return {
      ok: false,
      message: 'Authentication header must be Authorization, X-API-Key, Api-Key, or X-Auth-Token.',
    };
  } else {
    authHeaderName = raw.authHeaderName as AuthHeaderName;
  }

  let authScheme: AuthScheme;
  if (raw.authScheme === undefined || raw.authScheme === null || raw.authScheme === '') {
    authScheme = preset.defaultAuthScheme;
  } else if (
    typeof raw.authScheme !== 'string' ||
    !ALLOWED_AUTH_SCHEMES.has(raw.authScheme as AuthScheme)
  ) {
    return {
      ok: false,
      message: 'Authentication scheme must be raw, Bearer, Token, or Api-Key.',
    };
  } else {
    authScheme = raw.authScheme as AuthScheme;
  }

  let apiVersionHeader: string | undefined;
  let apiVersionValue: string | undefined;

  if (
    raw.apiVersionHeader !== undefined &&
    raw.apiVersionHeader !== null &&
    typeof raw.apiVersionHeader !== 'string'
  ) {
    return { ok: false, message: 'API version header name must be a string.' };
  }
  if (
    raw.apiVersionValue !== undefined &&
    raw.apiVersionValue !== null &&
    typeof raw.apiVersionValue !== 'string'
  ) {
    return { ok: false, message: 'API version header value must be a string.' };
  }

  const rawVerHeader =
    raw.apiVersionHeader === undefined
      ? preset.defaultApiVersionHeader
      : (raw.apiVersionHeader || '').trim();
  const rawVerValue =
    raw.apiVersionValue === undefined
      ? preset.defaultApiVersionValue
      : (raw.apiVersionValue || '').trim();

  if (!rawVerHeader && raw.apiVersionValue && rawVerValue) {
    return { ok: false, message: 'API version header value requires a valid header name.' };
  }

  if (rawVerHeader) {
    if (
      !/^[A-Za-z0-9-]{2,40}$/.test(rawVerHeader) ||
      FORBIDDEN_VERSION_HEADERS.has(rawVerHeader.toLowerCase()) ||
      rawVerHeader.toLowerCase() === authHeaderName.toLowerCase()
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

  if (
    raw.providerName !== undefined &&
    raw.providerName !== null &&
    typeof raw.providerName !== 'string'
  ) {
    return { ok: false, message: 'Provider name must be a string.' };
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

export const MAX_PROXY_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB ceiling for proxied API responses
export const MAX_VERIFY_RESPONSE_BYTES = 64 * 1024; // 64 KB ceiling for identity verification probes
export const UPSTREAM_RESPONSE_TOO_LARGE_ERROR = 'UPSTREAM_RESPONSE_TOO_LARGE';

/**
 * Streams an upstream Fetch Response body as UTF-8 text while enforcing a hard byte cap.
 * Prevents OOM/DoS when a custom or misconfigured provider endpoint returns an oversized payload.
 */
export async function readResponseTextWithLimit(
  response: globalThis.Response,
  maxBytes: number = MAX_PROXY_RESPONSE_BYTES
): Promise<string> {
  const declaredLenHeader = response.headers.get('content-length');
  if (declaredLenHeader) {
    const declaredLen = Number(declaredLenHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new Error(UPSTREAM_RESPONSE_TOO_LARGE_ERROR);
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(UPSTREAM_RESPONSE_TOO_LARGE_ERROR);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(UPSTREAM_RESPONSE_TOO_LARGE_ERROR);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks).toString('utf8');
}
