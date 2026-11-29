import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type LDRegion = 'us' | 'eu';
export type SessionDurationDays = 0 | 1 | 7 | 30;
export type ExtendDurationDays = 1 | 7 | 30;

export const ALLOWED_LD_ORIGINS: Record<LDRegion, string> = {
  us: 'https://app.launchdarkly.com',
  eu: 'https://app.eu.launchdarkly.com',
};

export const SECURE_SESSION_COOKIE_NAME = '__Secure-ld_console_session';
export const DEV_SESSION_COOKIE_NAME = 'ld_console_session';
export const CLIENT_CSRF_HEADER = 'x-requested-with';
export const CLIENT_CSRF_VALUE = 'ld-console';
export const CLIENT_CONTEXT_HEADER = 'x-ld-context';
export const SEALED_SESSION_HEADER = 'x-ld-session';
export const SESSION_REFRESH_HEADER = 'x-ld-session-refresh';
export const SESSION_EXPIRES_AT_HEADER = 'x-ld-session-expires-at';

const COOKIE_VERSION = 'v2';
const HKDF_SALT = Buffer.from('opentoggle:ld-console-session:hkdf-salt:v2', 'utf8');
const KID_REGEX = /^[a-zA-Z0-9_-]{1,24}$/;
const EXP_REGEX = /^\d{10,16}$/;

const ALLOWED_DURATION_DAYS = new Set<number>([0, 1, 7, 30]);
const ALLOWED_EXTEND_DAYS = new Set<number>([1, 7, 30]);

export const DEFAULT_SESSION_DURATION_DAYS: SessionDurationDays = 1;
export const EPHEMERAL_SESSION_MAX_MS = 12 * 60 * 60 * 1000; // 12-hour server cap for "Session only"
export const IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000; // 7-day sliding idle timeout
export const HARD_MAX_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000; // 30-day hard total lifetime cap from iat
export const IDLE_REFRESH_THROTTLE_MS = 15 * 60 * 1000; // Refresh idle deadline at most every 15 minutes
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

// Per-IP sliding-window rate limiter for POST /api/session (prevents token-validation oracle abuse)
const SESSION_POST_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_POST_MAX_ATTEMPTS = 8;
const MAX_RATE_LIMIT_IPS = 2000;
const sessionPostHits = new Map<string, number[]>();

export interface SealedSessionPayload {
  v: 2;
  apiKey: string;
  region: LDRegion;
  iat: number;
  exp: number;
  idleExp: number;
  maxExp: number;
  lastRefreshAt: number;
  rememberDays: SessionDurationDays;
}

export interface VerifiedCallerIdentity {
  accountId?: string;
  memberId?: string;
  tokenId?: string;
  tokenName?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  role?: string;
}

export interface ReadSessionResult {
  session: SealedSessionPayload | null;
  hadCookie: boolean;
  fromCookie: boolean;
  sealedToken: string | null;
  rotatedKey: boolean;
  legacyCookieName: boolean;
  ephemeralMismatch: boolean;
}

// Ephemeral fallback key for local preview when SESSION_SECRET is unset (in-memory only)
let ephemeralFallbackKey: Buffer | null = null;
const derivedKeyCache = new Map<string, Buffer>();

function sanitizeKid(raw: string | undefined, fallback: string): string {
  const cleaned = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return cleaned || fallback;
}

function deriveHkdfKey(secret: string, kid: string): Buffer {
  const cacheKey = `${kid}:${secret.length}:${crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16)}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;

  const info = Buffer.from(`ld-console-session:${COOKIE_VERSION}:aes-256-gcm:${kid}`, 'utf8');
  const derived = Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), HKDF_SALT, info, 32)
  );
  if (derivedKeyCache.size >= 16) {
    derivedKeyCache.clear();
  }
  derivedKeyCache.set(cacheKey, derived);
  return derived;
}

function getPrimaryKeyMaterial(): { kid: string; key: Buffer; persistent: boolean } {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length > 0) {
    const kid = sanitizeKid(process.env.SESSION_SECRET_KID, 'k1');
    return { kid, key: deriveHkdfKey(envSecret, kid), persistent: envSecret.length >= 16 };
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return { kid: 'ephemeral', key: ephemeralFallbackKey, persistent: false };
}

function getVerificationCandidates(cookieKid: string): Array<{ key: Buffer; isPrevious: boolean }> {
  const candidates: Array<{ key: Buffer; isPrevious: boolean }> = [];
  const primary = getPrimaryKeyMaterial();
  if (cookieKid === primary.kid) {
    candidates.push({ key: primary.key, isPrevious: false });
  }

  const prevSecret = process.env.SESSION_SECRET_PREVIOUS?.trim();
  if (prevSecret && prevSecret.length > 0) {
    const explicitPrevKid = process.env.SESSION_SECRET_PREVIOUS_KID?.trim();
    if (!explicitPrevKid || sanitizeKid(explicitPrevKid, 'k0') === cookieKid) {
      candidates.push({ key: deriveHkdfKey(prevSecret, cookieKid), isPrevious: true });
    }
  }

  return candidates;
}

export function isPersistentSecretConfigured(): boolean {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return Boolean(envSecret && envSecret.length >= 16);
}

export function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/api-[a-zA-Z0-9_-]{6,}/gi, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[a-zA-Z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/Authorization\s*[:=]\s*[^\s,;]+/gi, 'Authorization: [REDACTED]')
    .slice(0, 240);
}

export function normalizeDurationDays(raw: unknown): SessionDurationDays {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_SESSION_DURATION_DAYS;
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (ALLOWED_DURATION_DAYS.has(num)) {
    return num as SessionDurationDays;
  }
  return DEFAULT_SESSION_DURATION_DAYS;
}

export function parseExtendDurationDays(raw: unknown): ExtendDurationDays | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (ALLOWED_EXTEND_DAYS.has(num)) {
    return num as ExtendDurationDays;
  }
  return null;
}

export function computeEffectiveExpiry(payload: Pick<SealedSessionPayload, 'exp' | 'idleExp' | 'maxExp'>): number {
  return Math.min(payload.exp, payload.idleExp, payload.maxExp);
}

export function createSessionPayload(
  apiKey: string,
  region: LDRegion,
  rememberDays: SessionDurationDays,
  now = Date.now()
): SealedSessionPayload {
  const maxExp = now + HARD_MAX_LIFETIME_MS;
  const requestedExp =
    rememberDays > 0
      ? now + rememberDays * 24 * 60 * 60 * 1000
      : now + EPHEMERAL_SESSION_MAX_MS;
  const exp = Math.min(requestedExp, maxExp);
  const idleExp = Math.min(now + IDLE_TIMEOUT_MS, maxExp);
  return {
    v: 2,
    apiKey: apiKey.trim(),
    region,
    iat: now,
    exp,
    idleExp,
    maxExp,
    lastRefreshAt: now,
    rememberDays,
  };
}

export function shouldRefreshSessionCookie(readResult: ReadSessionResult, now = Date.now()): boolean {
  const session = readResult.session;
  if (!session) return false;
  if (readResult.rotatedKey || readResult.legacyCookieName) return true;
  if (now - session.lastRefreshAt < IDLE_REFRESH_THROTTLE_MS) return false;
  const currentEffective = computeEffectiveExpiry(session);
  const nextIdle = Math.min(now + IDLE_TIMEOUT_MS, session.maxExp);
  const nextEffective = Math.min(session.exp, nextIdle, session.maxExp);
  return nextEffective > currentEffective;
}

export function buildRefreshedPayload(session: SealedSessionPayload, now = Date.now()): SealedSessionPayload {
  return {
    ...session,
    idleExp: Math.min(now + IDLE_TIMEOUT_MS, session.maxExp),
    lastRefreshAt: now,
  };
}

export function isValidApiKeyFormat(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return false;
  return true;
}

function buildAad(kid: string, effectiveExp: number): Buffer {
  return Buffer.from(`ld_session:${COOKIE_VERSION}:${kid}:${effectiveExp}`, 'utf8');
}

export function sealSession(payload: SealedSessionPayload): string {
  const { kid, key } = getPrimaryKeyMaterial();
  const effectiveExp = computeEffectiveExpiry(payload);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildAad(kid, effectiveExp));

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    COOKIE_VERSION,
    kid,
    String(effectiveExp),
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function unsealSession(
  sealedValue: string
): { payload: SealedSessionPayload; rotatedKey: boolean } | null {
  if (!sealedValue || sealedValue.length > 4096) return null;
  const parts = sealedValue.split('.');
  if (parts.length !== 6 || parts[0] !== COOKIE_VERSION) return null;

  const [, kid, outerExpStr, ivB64, tagB64, cipherB64] = parts;
  if (!KID_REGEX.test(kid) || !EXP_REGEX.test(outerExpStr)) return null;

  const outerExp = Number(outerExpStr);
  if (!Number.isSafeInteger(outerExp) || Date.now() >= outerExp) {
    return null;
  }

  let iv: Buffer;
  let authTag: Buffer;
  let ciphertext: Buffer;
  try {
    iv = Buffer.from(ivB64, 'base64url');
    authTag = Buffer.from(tagB64, 'base64url');
    ciphertext = Buffer.from(cipherB64, 'base64url');
  } catch {
    return null;
  }

  if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
    return null;
  }

  const aad = buildAad(kid, outerExp);
  const candidates = getVerificationCandidates(kid);

  for (const candidate of candidates) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', candidate.key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(decrypted) as Partial<SealedSessionPayload>;

      if (
        parsed.v !== 2 ||
        !isValidApiKeyFormat(parsed.apiKey) ||
        (parsed.region !== 'us' && parsed.region !== 'eu') ||
        typeof parsed.iat !== 'number' ||
        typeof parsed.exp !== 'number' ||
        typeof parsed.idleExp !== 'number' ||
        typeof parsed.maxExp !== 'number' ||
        !Number.isFinite(parsed.iat) ||
        !Number.isFinite(parsed.exp) ||
        !Number.isFinite(parsed.idleExp) ||
        !Number.isFinite(parsed.maxExp)
      ) {
        return null;
      }

      // Enforce hard total lifetime bound and strict outer AAD expiry binding
      if (parsed.maxExp > parsed.iat + HARD_MAX_LIFETIME_MS + 1000) {
        return null;
      }
      const effectiveExp = computeEffectiveExpiry({
        exp: parsed.exp,
        idleExp: parsed.idleExp,
        maxExp: parsed.maxExp,
      });
      if (effectiveExp !== outerExp || Date.now() >= effectiveExp) {
        return null;
      }

      return {
        payload: {
          v: 2,
          apiKey: parsed.apiKey.trim(),
          region: parsed.region,
          iat: parsed.iat,
          exp: parsed.exp,
          idleExp: parsed.idleExp,
          maxExp: parsed.maxExp,
          lastRefreshAt:
            typeof parsed.lastRefreshAt === 'number' && Number.isFinite(parsed.lastRefreshAt)
              ? parsed.lastRefreshAt
              : parsed.iat,
          rememberDays: normalizeDurationDays(parsed.rememberDays),
        },
        rotatedKey: candidate.isPrevious,
      };
    } catch {
      // Try next candidate key if rotation is in progress
    }
  }

  return null;
}

export function getHeader(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const prefix = `${name}=`;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim() || null;
    }
  }
  return null;
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  const forwardedProto = (getHeader(req, 'x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  if (forwardedProto === 'https') return true;

  const origin = (getHeader(req, 'origin') || '').trim().toLowerCase();
  if (origin.startsWith('https://')) return true;

  const referer = (getHeader(req, 'referer') || '').trim().toLowerCase();
  if (referer.startsWith('https://')) return true;

  if (process.env.VERCEL === '1') return true;

  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  if (socketEncrypted) return true;

  const host = (getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || '').toLowerCase();
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('0.0.0.0')) {
    return false;
  }

  return Boolean(host) || process.env.NODE_ENV === 'production';
}

export function isEmbeddedPreviewRequest(req: IncomingMessage): boolean {
  // Never allow client-supplied headers to downgrade production cookies or leak sealed blobs.
  // Embedded iframe mode (SameSite=None; Partitioned + sealed fallback) is permitted ONLY on
  // recognized preview hosts or when explicitly opted in via server env ALLOW_EMBEDDED_IFRAME=true.
  const host = (getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (/^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(host)) {
    return true;
  }

  if (process.env.ALLOW_EMBEDDED_IFRAME === 'true') {
    const secFetchDest = (getHeader(req, 'sec-fetch-dest') || '').trim().toLowerCase();
    const secFetchSite = (getHeader(req, 'sec-fetch-site') || '').trim().toLowerCase();
    const clientContext = (getHeader(req, CLIENT_CONTEXT_HEADER) || '').trim().toLowerCase();
    return (
      secFetchDest === 'iframe' ||
      secFetchDest === 'frame' ||
      secFetchSite === 'cross-site' ||
      clientContext === 'embedded'
    );
  }

  return false;
}

function isEphemeralCookieValue(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return raw.startsWith(`${COOKIE_VERSION}.ephemeral.`);
}

export function readSessionFromRequest(req: IncomingMessage): ReadSessionResult {
  const cookieHeader = getHeader(req, 'cookie');
  const isHttps = isHttpsRequest(req);
  const isEmbedded = isEmbeddedPreviewRequest(req);

  const secureRaw = parseCookieValue(cookieHeader, SECURE_SESSION_COOKIE_NAME);
  if (secureRaw) {
    const result = unsealSession(secureRaw);
    if (result) {
      return {
        session: result.payload,
        hadCookie: true,
        fromCookie: true,
        sealedToken: secureRaw,
        rotatedKey: result.rotatedKey,
        legacyCookieName: false,
        ephemeralMismatch: false,
      };
    }
  }

  const devRaw = parseCookieValue(cookieHeader, DEV_SESSION_COOKIE_NAME);
  if (devRaw) {
    const result = unsealSession(devRaw);
    if (result) {
      return {
        session: result.payload,
        hadCookie: true,
        fromCookie: true,
        sealedToken: devRaw,
        rotatedKey: result.rotatedKey,
        legacyCookieName: isHttps,
        ephemeralMismatch: false,
      };
    }
  }

  // Fallback for strict cookie-blocking embedded preview iframes ONLY (never accepted on production)
  const headerRaw = isEmbedded ? getHeader(req, SEALED_SESSION_HEADER)?.trim() : undefined;
  if (headerRaw) {
    const result = unsealSession(headerRaw);
    if (result) {
      return {
        session: result.payload,
        hadCookie: Boolean(secureRaw || devRaw),
        fromCookie: false,
        sealedToken: headerRaw,
        rotatedKey: result.rotatedKey,
        legacyCookieName: false,
        ephemeralMismatch: false,
      };
    }
  }

  const ephemeralMismatch =
    !isPersistentSecretConfigured() &&
    (isEphemeralCookieValue(secureRaw) ||
      isEphemeralCookieValue(devRaw) ||
      isEphemeralCookieValue(headerRaw));

  return {
    session: null,
    hadCookie: Boolean(secureRaw || devRaw || headerRaw),
    fromCookie: false,
    sealedToken: null,
    rotatedKey: false,
    legacyCookieName: false,
    ephemeralMismatch,
  };
}

export function buildSetSessionCookieHeader(
  sealedToken: string,
  payload: SealedSessionPayload,
  isHttps: boolean,
  isEmbedded: boolean
): string {
  const cookieName = isHttps ? SECURE_SESSION_COOKIE_NAME : DEV_SESSION_COOKIE_NAME;
  const attrs = [`${cookieName}=${sealedToken}`, 'Path=/', 'HttpOnly'];

  if (payload.rememberDays > 0) {
    const remainingSec = Math.max(1, Math.floor((computeEffectiveExpiry(payload) - Date.now()) / 1000));
    attrs.push(`Max-Age=${remainingSec}`);
  }

  if (isHttps) {
    attrs.push('Secure');
    if (isEmbedded) {
      attrs.push('SameSite=None', 'Partitioned');
    } else {
      attrs.push('SameSite=Lax');
    }
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookieHeaders(isHttps: boolean, isEmbedded: boolean): string[] {
  const headers: string[] = [];
  if (isHttps) {
    const suffixes = isEmbedded
      ? ['Secure; SameSite=None; Partitioned', 'Secure; SameSite=Lax']
      : ['Secure; SameSite=Lax', 'Secure; SameSite=None; Partitioned'];
    for (const suffix of suffixes) {
      headers.push(
        `${SECURE_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
      );
      headers.push(
        `${DEV_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
      );
      headers.push(
        `${DEV_SESSION_COOKIE_NAME}=; Path=/api; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
      );
    }
  } else {
    headers.push(
      `${DEV_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`
    );
    headers.push(
      `${DEV_SESSION_COOKIE_NAME}=; Path=/api; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`
    );
  }
  return headers;
}

/**
 * Verifies cross-site request protections for cookie-authenticated state-changing endpoints:
 * 1) Requires custom client header `X-Requested-With: ld-console`
 * 2) When `Origin` is present, enforces exact host match against `X-Forwarded-Host` or `Host`
 */
export function verifySameOriginRequest(req: IncomingMessage): { ok: true } | { ok: false; message: string } {
  const requestedWith = (getHeader(req, CLIENT_CSRF_HEADER) || '').trim().toLowerCase();
  if (requestedWith !== CLIENT_CSRF_VALUE) {
    return {
      ok: false,
      message: 'Missing required client verification header.',
    };
  }

  const originHeader = getHeader(req, 'origin')?.trim();
  if (originHeader) {
    const expectedHost = (getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        return {
          ok: false,
          message: 'Cross-origin request rejected.',
        };
      }
    } catch {
      return {
        ok: false,
        message: 'Invalid request origin.',
      };
    }
  }

  return { ok: true };
}

/**
 * Strict LaunchDarkly REST API v2 method + path allowlist to prevent SSRF or open-proxy abuse.
 * Only routes required by the LaunchDarkly Feature Management Console are permitted.
 */
const SEG = '[^/?#\\\\]+';
const ALLOWED_LD_ROUTES: Array<{ methods: Set<string>; pattern: RegExp }> = [
  { methods: new Set(['GET']), pattern: /^\/caller-identity$/ },
  { methods: new Set(['GET']), pattern: new RegExp(`^/members/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: /^\/projects$/ },
  { methods: new Set(['PATCH', 'DELETE']), pattern: new RegExp(`^/projects/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/projects/${SEG}/environments$`) },
  {
    methods: new Set(['PATCH', 'DELETE']),
    pattern: new RegExp(`^/projects/${SEG}/environments/${SEG}$`),
  },
  {
    methods: new Set(['POST']),
    pattern: new RegExp(`^/projects/${SEG}/environments/${SEG}/(?:apiKey|mobileKey)$`),
  },
  {
    methods: new Set(['POST']),
    pattern: new RegExp(`^/projects/${SEG}/environments/${SEG}/contexts/search$`),
  },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/flags/${SEG}$`) },
  { methods: new Set(['GET', 'PATCH', 'DELETE']), pattern: new RegExp(`^/flags/${SEG}/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/segments/${SEG}/${SEG}$`) },
  {
    methods: new Set(['PATCH', 'DELETE']),
    pattern: new RegExp(`^/segments/${SEG}/${SEG}/${SEG}$`),
  },
  { methods: new Set(['GET', 'POST']), pattern: /^\/auditlog$/ },
  { methods: new Set(['GET']), pattern: new RegExp(`^/auditlog/${SEG}$`) },
];

export function isUnsafeProxyPath(pathValue: string): boolean {
  return (
    /^https?:\/\//i.test(pathValue) ||
    pathValue.includes('..') ||
    pathValue.includes('//') ||
    pathValue.includes('@') ||
    pathValue.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(pathValue)
  );
}

export function isAllowedLaunchDarklyPath(method: string, normalizedPath: string): boolean {
  const upperMethod = method.toUpperCase();
  const cleanPath =
    normalizedPath.length > 1 && normalizedPath.endsWith('/')
      ? normalizedPath.slice(0, -1)
      : normalizedPath;
  return ALLOWED_LD_ROUTES.some(
    (route) => route.methods.has(upperMethod) && route.pattern.test(cleanPath)
  );
}

const SEGMENTS_LIST_PATTERN = new RegExp(`^/segments/${SEG}/${SEG}$`);
export const SEGMENTS_MAX_LIMIT = 50;

export function clampLaunchDarklyQueryParams(
  method: string,
  normalizedPath: string,
  searchParams: URLSearchParams
): void {
  const upperMethod = method.toUpperCase();
  const cleanPath =
    normalizedPath.length > 1 && normalizedPath.endsWith('/')
      ? normalizedPath.slice(0, -1)
      : normalizedPath;

  if (upperMethod === 'GET' && SEGMENTS_LIST_PATTERN.test(cleanPath)) {
    const rawLimit = searchParams.get('limit');
    if (rawLimit !== null) {
      const parsed = Number(rawLimit);
      if (!Number.isFinite(parsed) || parsed < 1) {
        searchParams.set('limit', String(SEGMENTS_MAX_LIMIT));
      } else if (parsed > SEGMENTS_MAX_LIMIT) {
        searchParams.set('limit', String(SEGMENTS_MAX_LIMIT));
      } else {
        searchParams.set('limit', String(Math.trunc(parsed)));
      }
    }
  }
}

export function getClientIp(req: IncomingMessage): string {
  // Prefer authoritative platform edge headers over spoofable leftmost X-Forwarded-For
  const vercelXff = getHeader(req, 'x-vercel-forwarded-for');
  if (vercelXff) {
    const first = vercelXff.split(',')[0].trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = getHeader(req, 'x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);

  const xff = getHeader(req, 'x-forwarded-for');
  if (xff) {
    const entries = xff
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const rightmost = entries[entries.length - 1];
    if (rightmost) return rightmost.slice(0, 64);
  }
  return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

export function checkSessionPostRateLimit(
  req: IncomingMessage
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - SESSION_POST_WINDOW_MS;
  const ip = getClientIp(req);

  const existing = (sessionPostHits.get(ip) || []).filter((ts) => ts > cutoff);
  if (existing.length >= SESSION_POST_MAX_ATTEMPTS) {
    const oldestInWindow = existing[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + SESSION_POST_WINDOW_MS - now) / 1000));
    sessionPostHits.set(ip, existing);
    return { allowed: false, retryAfterSec };
  }

  existing.push(now);
  sessionPostHits.set(ip, existing);

  // Periodically prune expired buckets to bound memory usage
  if (sessionPostHits.size > MAX_RATE_LIMIT_IPS) {
    for (const [key, timestamps] of sessionPostHits) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        sessionPostHits.delete(key);
      } else {
        sessionPostHits.set(key, fresh);
      }
      if (sessionPostHits.size <= MAX_RATE_LIMIT_IPS * 0.8) break;
    }
  }

  return { allowed: true };
}

export async function readRawRequestBody(
  req: IncomingMessage & { body?: unknown }
): Promise<string | undefined> {
  if (req.body !== undefined && req.body !== null) {
    let serialized: string;
    if (typeof req.body === 'string') {
      serialized = req.body;
    } else if (Buffer.isBuffer(req.body)) {
      serialized = req.body.toString('utf8');
    } else {
      serialized = JSON.stringify(req.body);
    }
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    return serialized;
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

export class UpstreamVerifyError extends Error {
  status: number;
  code: string;
  retryAfter?: string;

  constructor(message: string, status: number, code: string, retryAfter?: string) {
    super(message);
    this.name = 'UpstreamVerifyError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export async function verifyLaunchDarklyToken(
  apiKey: string,
  region: LDRegion
): Promise<VerifiedCallerIdentity> {
  const baseOrigin = ALLOWED_LD_ORIGINS[region];
  const headers: Record<string, string> = {
    Authorization: apiKey,
    Accept: 'application/json',
    'LD-API-Version': '20240415',
  };

  const identityRes = await fetch(`${baseOrigin}/api/v2/caller-identity`, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });

  if (identityRes.ok) {
    const identity = (await identityRes.json()) as VerifiedCallerIdentity;
    if (identity.memberId) {
      try {
        const memberRes = await fetch(
          `${baseOrigin}/api/v2/members/${encodeURIComponent(identity.memberId)}`,
          {
            method: 'GET',
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(10_000),
          }
        );
        if (memberRes.ok) {
          const member = (await memberRes.json()) as Partial<VerifiedCallerIdentity>;
          return {
            ...identity,
            email: member.email ?? identity.email,
            firstName: member.firstName ?? identity.firstName,
            lastName: member.lastName ?? identity.lastName,
            role: member.role ?? identity.role,
          };
        }
      } catch {
        return identity;
      }
    }
    return identity;
  }

  if (identityRes.status === 429) {
    throw new UpstreamVerifyError(
      'LaunchDarkly API rate limit exceeded. Please wait a moment and retry.',
      429,
      'rate_limited',
      identityRes.headers.get('retry-after') || undefined
    );
  }

  // Some restricted/scoped tokens cannot read /caller-identity; fallback to /projects?limit=1
  if (identityRes.status === 403 || identityRes.status === 404) {
    const projectsRes = await fetch(`${baseOrigin}/api/v2/projects?limit=1`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (projectsRes.ok) {
      return { tokenName: 'Scoped API Token', role: 'custom' };
    }
    if (projectsRes.status === 401) {
      throw new UpstreamVerifyError(
        'Invalid or expired LaunchDarkly Access Token. Verify your Personal or Service Access Token.',
        401,
        'unauthorized'
      );
    }
    if (projectsRes.status === 429) {
      throw new UpstreamVerifyError(
        'LaunchDarkly API rate limit exceeded. Please wait a moment and retry.',
        429,
        'rate_limited',
        projectsRes.headers.get('retry-after') || undefined
      );
    }
    throw new UpstreamVerifyError(
      `Your API token does not have permission to access projects (${projectsRes.status}).`,
      projectsRes.status,
      'forbidden'
    );
  }

  if (identityRes.status === 401) {
    throw new UpstreamVerifyError(
      'Invalid or expired LaunchDarkly Access Token. Verify your Personal or Service Access Token.',
      401,
      'unauthorized'
    );
  }

  throw new UpstreamVerifyError(
    `LaunchDarkly verification failed (${identityRes.status}).`,
    identityRes.status >= 400 ? identityRes.status : 502,
    'verification_failed'
  );
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

/**
 * Shared /api/session HTTP handler used identically by Express and Vercel Serverless:
 * - GET: Restore & verify existing encrypted HttpOnly cookie session (auto-rotates key / refreshes idle window)
 * - POST: Rate-limited token verification & creation of a new encrypted HttpOnly cookie (0, 1, 7, or 30 days)
 * - PATCH: Extend an active encrypted session by 1, 7, or 30 days (bounded by 30-day hard cap from iat)
 * - DELETE: Clear the session cookie immediately
 */
export async function handleSessionRequest(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const method = (req.method || 'GET').toUpperCase();
  const isHttps = isHttpsRequest(req);
  const isEmbedded = isEmbeddedPreviewRequest(req);
  const persistentSecretConfigured = isPersistentSecretConfigured();

  if (method === 'GET') {
    const readResult = readSessionFromRequest(req);
    const { session, hadCookie, ephemeralMismatch } = readResult;
    if (!session) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 200, {
        connected: false,
        persistentSecretConfigured,
        reason: ephemeralMismatch ? 'secret_missing' : hadCookie ? 'expired' : undefined,
      });
      return;
    }

    let activePayload = session;
    let activeSealed = readResult.sealedToken || '';
    const needsReseal = shouldRefreshSessionCookie(readResult);

    if (needsReseal) {
      activePayload = buildRefreshedPayload(session);
      activeSealed = sealSession(activePayload);
    }

    try {
      const callerIdentity = await verifyLaunchDarklyToken(activePayload.apiKey, activePayload.region);
      if (needsReseal) {
        res.setHeader(
          'Set-Cookie',
          buildSetSessionCookieHeader(activeSealed, activePayload, isHttps, isEmbedded)
        );
      }
      sendJson(res, 200, {
        connected: true,
        region: activePayload.region,
        rememberDays: activePayload.rememberDays,
        expiresAt: computeEffectiveExpiry(activePayload),
        maxExpiresAt: activePayload.maxExp,
        idleExpiresAt: activePayload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: isEmbedded ? activeSealed : undefined,
      });
    } catch (err) {
      // ONLY 401 clears the session cookie; 403 (insufficient permissions) and 429 (rate limit) preserve it
      if (err instanceof UpstreamVerifyError && err.status === 401) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
        sendJson(res, 200, {
          connected: false,
          persistentSecretConfigured,
          reason: 'revoked',
        });
        return;
      }

      if (needsReseal) {
        res.setHeader(
          'Set-Cookie',
          buildSetSessionCookieHeader(activeSealed, activePayload, isHttps, isEmbedded)
        );
      }

      sendJson(res, 200, {
        connected: true,
        region: activePayload.region,
        rememberDays: activePayload.rememberDays,
        expiresAt: computeEffectiveExpiry(activePayload),
        maxExpiresAt: activePayload.maxExp,
        idleExpiresAt: activePayload.idleExp,
        persistentSecretConfigured,
        callerIdentity: { tokenName: 'Connected Access Token' },
        sealedSession: isEmbedded ? activeSealed : undefined,
      });
    }
    return;
  }

  if (method === 'POST') {
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }

    const rateCheck = checkSessionPostRateLimit(req);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      sendJson(res, 429, {
        code: 'rate_limited',
        message: `Too many connection attempts. Please wait ${rateCheck.retryAfterSec}s before trying again.`,
      });
      return;
    }

    try {
      const rawBody = await readRawRequestBody(req);
      const parsed = (rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;

      const apiKey = parsed.apiKey;
      if (!isValidApiKeyFormat(apiKey)) {
        sendJson(res, 400, {
          code: 'invalid_token',
          message: 'Please enter a valid LaunchDarkly Personal or Service Access Token.',
        });
        return;
      }

      const rawRegion = typeof parsed.region === 'string' ? parsed.region.toLowerCase() : 'us';
      if (rawRegion !== 'us' && rawRegion !== 'eu') {
        sendJson(res, 400, {
          code: 'invalid_region',
          message: 'Region must be "us" or "eu".',
        });
        return;
      }
      const region: LDRegion = rawRegion;
      const rememberDays = normalizeDurationDays(parsed.rememberDays);

      const callerIdentity = await verifyLaunchDarklyToken(apiKey.trim(), region);
      const payload = createSessionPayload(apiKey.trim(), region, rememberDays);
      const sealed = sealSession(payload);

      res.setHeader(
        'Set-Cookie',
        buildSetSessionCookieHeader(sealed, payload, isHttps, isEmbedded)
      );
      sendJson(res, 200, {
        connected: true,
        region,
        rememberDays,
        expiresAt: computeEffectiveExpiry(payload),
        maxExpiresAt: payload.maxExp,
        idleExpiresAt: payload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: isEmbedded ? sealed : undefined,
      });
    } catch (err) {
      if (err instanceof UpstreamVerifyError) {
        if (err.retryAfter) {
          res.setHeader('Retry-After', err.retryAfter);
        }
        sendJson(res, err.status, { code: err.code, message: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { code: 'invalid_json', message: 'Invalid JSON request payload.' });
        return;
      }
      const message =
        err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unable to establish session.';
      sendJson(res, 502, { code: 'upstream_error', message });
    }
    return;
  }

  if (method === 'PATCH') {
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }

    const { session, hadCookie, ephemeralMismatch } = readSessionFromRequest(req);
    if (!session) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 401, {
        code: ephemeralMismatch ? 'session_secret_missing' : 'session_expired',
        message: ephemeralMismatch
          ? 'Session cookie could not be decrypted because SESSION_SECRET is not set on this server. Add a 32+ character SESSION_SECRET environment variable in Vercel Settings → Environment Variables and redeploy.'
          : 'Your session has already expired. Please reconnect your LaunchDarkly Access Token.',
      });
      return;
    }

    try {
      const rawBody = await readRawRequestBody(req);
      const parsed = (rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;
      const extendDays = parseExtendDurationDays(parsed.rememberDays);
      if (!extendDays) {
        sendJson(res, 400, {
          code: 'invalid_duration',
          message: 'Extension duration must be 1, 7, or 30 days.',
        });
        return;
      }

      const now = Date.now();
      if (session.maxExp <= now + 60_000) {
        sendJson(res, 400, {
          code: 'max_lifetime_reached',
          message:
            'This session has reached its 30-day maximum lifetime. Please reconnect your Access Token to start a new session.',
        });
        return;
      }

      const callerIdentity = await verifyLaunchDarklyToken(session.apiKey, session.region);
      const nextExp = Math.min(now + extendDays * 24 * 60 * 60 * 1000, session.maxExp);
      const nextIdleExp = Math.min(now + IDLE_TIMEOUT_MS, session.maxExp);
      const nextPayload: SealedSessionPayload = {
        ...session,
        exp: nextExp,
        idleExp: nextIdleExp,
        lastRefreshAt: now,
        rememberDays: extendDays,
      };
      const sealed = sealSession(nextPayload);

      res.setHeader(
        'Set-Cookie',
        buildSetSessionCookieHeader(sealed, nextPayload, isHttps, isEmbedded)
      );
      sendJson(res, 200, {
        connected: true,
        region: nextPayload.region,
        rememberDays: extendDays,
        expiresAt: computeEffectiveExpiry(nextPayload),
        maxExpiresAt: nextPayload.maxExp,
        idleExpiresAt: nextPayload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: isEmbedded ? sealed : undefined,
      });
    } catch (err) {
      if (err instanceof UpstreamVerifyError) {
        // ONLY 401 clears the cookie; 403 and 429 leave the active session intact
        if (err.status === 401) {
          res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
        }
        if (err.retryAfter) {
          res.setHeader('Retry-After', err.retryAfter);
        }
        sendJson(res, err.status, { code: err.code, message: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { code: 'invalid_json', message: 'Invalid JSON request payload.' });
        return;
      }
      const message =
        err instanceof Error ? sanitizeErrorMessage(err.message) : 'Unable to extend session.';
      sendJson(res, 502, { code: 'upstream_error', message });
    }
    return;
  }

  if (method === 'DELETE') {
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }
    res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
    sendJson(res, 200, {
      connected: false,
      persistentSecretConfigured,
    });
    return;
  }

  sendJson(res, 405, {
    code: 'method_not_allowed',
    message: `Method ${method} is not allowed.`,
  });
}
