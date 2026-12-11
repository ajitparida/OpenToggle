import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  buildDefaultServerProviderConfig,
  buildProviderAuthHeaders,
  getServerProviderPreset,
  MAX_VERIFY_RESPONSE_BYTES,
  pinnedHttpsFetch,
  readResponseTextWithLimit,
  validateProviderBaseUrlSync,
  validateProviderConfigInput,
  verifyPublicProviderHost,
  type ApiRegion,
  type ServerProviderConfig,
} from './providers.js';

export type { ApiRegion, ServerProviderConfig };
export type SessionDurationDays = 0 | 1 | 7 | 30;
export type ExtendDurationDays = 1 | 7 | 30;

export const SECURE_SESSION_COOKIE_NAME = '__Secure-ft_console_session';
export const DEV_SESSION_COOKIE_NAME = 'ft_console_session';
const LEGACY_SECURE_COOKIE_NAME = '__Secure-ld_console_session';
const LEGACY_DEV_COOKIE_NAME = 'ld_console_session';

export const CLIENT_CSRF_HEADER = 'x-requested-with';
export const CLIENT_CSRF_VALUE = 'ft-console';
const ALLOWED_CSRF_VALUES = new Set(['ft-console', 'ld-console']);

export const CLIENT_CONTEXT_HEADER = 'x-ft-context';
export const SEALED_SESSION_HEADER = 'x-ft-session';
const LEGACY_SEALED_SESSION_HEADER = 'x-ld-session';
export const SESSION_REFRESH_HEADER = 'x-ft-session-refresh';
export const SESSION_EXPIRES_AT_HEADER = 'x-ft-session-expires-at';

const COOKIE_VERSION = 'v3';
const LEGACY_COOKIE_VERSION = 'v2';
const HKDF_SALT = Buffer.from('opentoggle:ft-console-session:hkdf-salt:v3', 'utf8');
const LEGACY_HKDF_SALT = Buffer.from('opentoggle:ld-console-session:hkdf-salt:v2', 'utf8');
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

// Per-IP sliding-window rate limiters (bounded maps to prevent memory growth)
const SESSION_POST_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_POST_MAX_ATTEMPTS = 8;
const SESSION_PATCH_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_PATCH_MAX_ATTEMPTS = 15;
const PROXY_WINDOW_MS = 60 * 1000; // 1 minute
const PROXY_MAX_ATTEMPTS = 180;
export const MAX_RATE_LIMIT_IPS = 2000;
const sessionPostHits = new Map<string, number[]>();
const sessionPatchHits = new Map<string, number[]>();
const proxyHits = new Map<string, number[]>();

// Bounded in-memory server-side session revocation store (key -> expiry epoch ms)
export const MAX_REVOKED_SESSIONS = 10_000;
const revokedSessions = new Map<string, number>();

let weakSecretWarned = false;

export interface SealedSessionPayload {
  v: 3;
  jti?: string;
  apiKey: string;
  region: ApiRegion;
  provider: ServerProviderConfig;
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
  revoked: boolean;
}

// Ephemeral fallback key for local preview when SESSION_SECRET is unset (in-memory only)
let ephemeralFallbackKey: Buffer | null = null;
const derivedKeyCache = new Map<string, Buffer>();

function sanitizeKid(raw: string | undefined, fallback: string): string {
  const cleaned = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return cleaned || fallback;
}

function deriveHkdfKey(secret: string, kid: string, version: 'v3' | 'v2' = COOKIE_VERSION): Buffer {
  const cacheKey = `${version}:${kid}:${secret.length}:${crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16)}`;
  const cached = derivedKeyCache.get(cacheKey);
  if (cached) return cached;

  const salt = version === LEGACY_COOKIE_VERSION ? LEGACY_HKDF_SALT : HKDF_SALT;
  const info = Buffer.from(
    version === LEGACY_COOKIE_VERSION
      ? `ld-console-session:${LEGACY_COOKIE_VERSION}:aes-256-gcm:${kid}`
      : `ft-console-session:${COOKIE_VERSION}:aes-256-gcm:${kid}`,
    'utf8'
  );
  const derived = Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, info, 32)
  );
  if (derivedKeyCache.size >= 32) {
    derivedKeyCache.clear();
  }
  derivedKeyCache.set(cacheKey, derived);
  return derived;
}

function getPrimaryKeyMaterial(version: 'v3' | 'v2' = COOKIE_VERSION): {
  kid: string;
  key: Buffer;
  persistent: boolean;
} {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    const kid = sanitizeKid(process.env.SESSION_SECRET_KID, 'k1');
    return { kid, key: deriveHkdfKey(envSecret, kid, version), persistent: true };
  }
  if (envSecret && envSecret.length > 0 && !weakSecretWarned) {
    weakSecretWarned = true;
    console.warn(
      'SESSION_SECRET is shorter than 16 characters and was ignored. Falling back to an ephemeral 32-byte key.'
    );
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return { kid: 'ephemeral', key: ephemeralFallbackKey, persistent: false };
}

function getVerificationCandidates(
  cookieKid: string,
  version: 'v3' | 'v2'
): Array<{ key: Buffer; isPrevious: boolean }> {
  const candidates: Array<{ key: Buffer; isPrevious: boolean }> = [];
  const primary = getPrimaryKeyMaterial(version);
  if (cookieKid === primary.kid) {
    candidates.push({ key: primary.key, isPrevious: version === LEGACY_COOKIE_VERSION });
  }

  const prevSecret = process.env.SESSION_SECRET_PREVIOUS?.trim();
  if (prevSecret && prevSecret.length >= 16) {
    const explicitPrevKid = process.env.SESSION_SECRET_PREVIOUS_KID?.trim();
    if (!explicitPrevKid || sanitizeKid(explicitPrevKid, 'k0') === cookieKid) {
      candidates.push({ key: deriveHkdfKey(prevSecret, cookieKid, version), isPrevious: true });
    }
  }

  return candidates;
}

export function isPersistentSecretConfigured(): boolean {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return Boolean(envSecret && envSecret.length >= 16);
}

export function isPersistentSecretRequired(): boolean {
  if (isAiStudioPreviewRuntime()) return false;
  return (
    process.env.VERCEL === '1' ||
    process.env.REQUIRE_PERSISTENT_SESSION_SECRET === 'true'
  );
}

function hashTokenForRevocation(rawToken: string): string {
  return `tok:${crypto.createHash('sha256').update(rawToken).digest('hex').slice(0, 32)}`;
}

function sweepRevokedSessions(now: number): void {
  for (const [key, exp] of revokedSessions) {
    if (exp <= now) {
      revokedSessions.delete(key);
    }
  }
  if (revokedSessions.size > MAX_REVOKED_SESSIONS) {
    const targetSize = Math.floor(MAX_REVOKED_SESSIONS * 0.8);
    for (const key of revokedSessions.keys()) {
      revokedSessions.delete(key);
      if (revokedSessions.size <= targetSize) break;
    }
  }
}

export function revokeSession(
  payload: Pick<SealedSessionPayload, 'jti' | 'exp' | 'idleExp' | 'maxExp'> | null | undefined,
  rawToken?: string | null,
  now = Date.now()
): void {
  const effectiveExp = payload
    ? Math.min(computeEffectiveExpiry(payload), now + HARD_MAX_LIFETIME_MS)
    : now + EPHEMERAL_SESSION_MAX_MS;
  if (effectiveExp <= now) return;

  if (payload?.jti && typeof payload.jti === 'string' && payload.jti.trim()) {
    const jtiKey = `jti:${payload.jti.trim()}`;
    revokedSessions.delete(jtiKey);
    revokedSessions.set(jtiKey, effectiveExp);
  } else if (rawToken && rawToken.trim()) {
    const tokKey = hashTokenForRevocation(rawToken.trim());
    revokedSessions.delete(tokKey);
    revokedSessions.set(tokKey, effectiveExp);
  }

  if (revokedSessions.size > MAX_REVOKED_SESSIONS) {
    sweepRevokedSessions(now);
  }
}

export function isSessionRevoked(
  payload: Pick<SealedSessionPayload, 'jti'> | null | undefined,
  rawToken?: string | null,
  now = Date.now()
): boolean {
  if (payload?.jti && typeof payload.jti === 'string' && payload.jti.trim()) {
    const jtiKey = `jti:${payload.jti.trim()}`;
    const exp = revokedSessions.get(jtiKey);
    if (exp !== undefined) {
      if (exp > now) return true;
      revokedSessions.delete(jtiKey);
    }
  }
  if (rawToken && rawToken.trim()) {
    const tokKey = hashTokenForRevocation(rawToken.trim());
    const exp = revokedSessions.get(tokKey);
    if (exp !== undefined) {
      if (exp > now) return true;
      revokedSessions.delete(tokKey);
    }
  }
  return false;
}

export function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/(?:api|ser|pat|sk|secret|sdk|mob)[_.-][a-zA-Z0-9._-]{6,}/gi, '[REDACTED_TOKEN]')
    .replace(/\*:\*\.[a-zA-Z0-9._-]{6,}/g, '[REDACTED_TOKEN]')
    .replace(/(?:Bearer|Token|Api-Key)\s+[a-zA-Z0-9._~+/=-]+/gi, '[REDACTED_AUTH]')
    .replace(
      /(?:Authorization|X-API-Key|Api-Key|X-Auth-Token)\s*[:=]\s*[^\s,;]+/gi,
      '[REDACTED_HEADER]'
    )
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

export function computeEffectiveExpiry(
  payload: Pick<SealedSessionPayload, 'exp' | 'idleExp' | 'maxExp'>
): number {
  return Math.min(payload.exp, payload.idleExp, payload.maxExp);
}

export function createSessionPayload(
  apiKey: string,
  provider: ServerProviderConfig,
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
    v: 3,
    jti: crypto.randomBytes(16).toString('hex'),
    apiKey: apiKey.trim(),
    region: provider.region,
    provider,
    iat: now,
    exp,
    idleExp,
    maxExp,
    lastRefreshAt: now,
    rememberDays,
  };
}

export function shouldRefreshSessionCookie(
  readResult: ReadSessionResult,
  now = Date.now()
): boolean {
  const session = readResult.session;
  if (!session) return false;
  if (readResult.rotatedKey || readResult.legacyCookieName) return true;
  if (now - session.lastRefreshAt < IDLE_REFRESH_THROTTLE_MS) return false;
  const currentEffective = computeEffectiveExpiry(session);
  const nextIdle = Math.min(now + IDLE_TIMEOUT_MS, session.maxExp);
  const nextEffective = Math.min(session.exp, nextIdle, session.maxExp);
  return nextEffective > currentEffective;
}

export function buildRefreshedPayload(
  session: SealedSessionPayload,
  now = Date.now()
): SealedSessionPayload {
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
  if (/[^\x20-\x7e]/.test(trimmed)) return false;
  return true;
}

function buildAad(kid: string, effectiveExp: number, version: 'v3' | 'v2' = COOKIE_VERSION): Buffer {
  const prefix = version === LEGACY_COOKIE_VERSION ? 'ld_session' : 'ft_session';
  return Buffer.from(`${prefix}:${version}:${kid}:${effectiveExp}`, 'utf8');
}

export function sealSession(payload: SealedSessionPayload): string {
  const { kid, key } = getPrimaryKeyMaterial(COOKIE_VERSION);
  const effectiveExp = computeEffectiveExpiry(payload);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildAad(kid, effectiveExp, COOKIE_VERSION));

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
  if (parts.length !== 6) return null;

  const version = parts[0];
  if (version !== COOKIE_VERSION && version !== LEGACY_COOKIE_VERSION) return null;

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

  const aad = buildAad(kid, outerExp, version);
  const candidates = getVerificationCandidates(kid, version);

  for (const candidate of candidates) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', candidate.key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(decrypted) as Omit<Partial<SealedSessionPayload>, 'v'> & {
        v?: number;
      };

      const expectedNumericVersion = version === LEGACY_COOKIE_VERSION ? 2 : 3;
      if (
        parsed.v !== expectedNumericVersion ||
        !isValidApiKeyFormat(parsed.apiKey) ||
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

      // Hydrate or validate embedded provider config
      let provider: ServerProviderConfig;
      if (parsed.v === 3 && parsed.provider && typeof parsed.provider === 'object') {
        const validated = validateProviderConfigInput(parsed.provider);
        if (!validated.ok) return null;
        provider = validated.config;
      } else {
        const legacyRegion: ApiRegion = parsed.region === 'eu' ? 'eu' : 'us';
        provider = buildDefaultServerProviderConfig('rest-v2', legacyRegion);
      }

      const jti =
        typeof parsed.jti === 'string' && /^[a-fA-F0-9_-]{8,64}$/.test(parsed.jti.trim())
          ? parsed.jti.trim()
          : undefined;

      return {
        payload: {
          v: 3,
          ...(jti ? { jti } : {}),
          apiKey: parsed.apiKey.trim(),
          region: provider.region,
          provider,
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
        rotatedKey: candidate.isPrevious || parsed.v === 2,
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

export function isTrustedProxyRuntime(): boolean {
  return (
    process.env.VERCEL === '1' ||
    Boolean(process.env.K_SERVICE) ||
    process.env.TRUST_PROXY === 'true' ||
    process.env.TRUST_PROXY === '1'
  );
}

export function isAiStudioPreviewRuntime(): boolean {
  const kService = (process.env.K_SERVICE || '').trim();
  if (/^ais-(dev|pre)-/i.test(kService)) {
    return true;
  }
  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl && appUrl.startsWith('https://')) {
    try {
      const host = new URL(appUrl).hostname.toLowerCase();
      if (/^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(host)) {
        return true;
      }
    } catch {
      // Ignore malformed APP_URL placeholder
    }
  }
  return false;
}

export function getRequestExpectedHost(req: IncomingMessage): string {
  const rawHost = isTrustedProxyRuntime()
    ? getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') || ''
    : getHeader(req, 'host') || '';
  return rawHost.split(',')[0].trim().toLowerCase();
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  if (isTrustedProxyRuntime()) {
    const forwardedProto = (getHeader(req, 'x-forwarded-proto') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (forwardedProto === 'https') return true;
  }

  if (process.env.VERCEL === '1' || isAiStudioPreviewRuntime()) return true;

  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  if (socketEncrypted) return true;

  const host = getRequestExpectedHost(req);
  if (
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('0.0.0.0') ||
    host.startsWith('[::1]')
  ) {
    return false;
  }

  return process.env.NODE_ENV === 'production';
}

function isBrowserIframeFetchDest(req: IncomingMessage): boolean {
  const secFetchDest = (getHeader(req, 'sec-fetch-dest') || '').trim().toLowerCase();
  return secFetchDest === 'iframe' || secFetchDest === 'frame';
}

export function isEmbeddedPreviewRequest(req: IncomingMessage): boolean {
  if (isAiStudioPreviewRuntime()) {
    return true;
  }

  // Only honor browser-enforced Fetch Metadata (never client-spoofable custom headers)
  if (process.env.ALLOW_EMBEDDED_IFRAME === 'true') {
    return isBrowserIframeFetchDest(req);
  }

  return false;
}

/**
 * Controls whether sealed session tokens may be returned in JSON/response headers and
 * accepted via X-FT-Session header as a fallback for cookie-blocking embedded previews.
 * Strictly disabled in standard production unless explicitly opted into alongside iframe mode.
 */
export function isSealedTokenFallbackAllowed(req: IncomingMessage): boolean {
  if (isAiStudioPreviewRuntime()) {
    return true;
  }
  return (
    process.env.ALLOW_EMBEDDED_IFRAME === 'true' &&
    process.env.ALLOW_EMBEDDED_TOKEN_FALLBACK === 'true' &&
    isBrowserIframeFetchDest(req)
  );
}

function isEphemeralCookieValue(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return (
    raw.startsWith(`${COOKIE_VERSION}.ephemeral.`) ||
    raw.startsWith(`${LEGACY_COOKIE_VERSION}.ephemeral.`)
  );
}

export function readSessionFromRequest(req: IncomingMessage): ReadSessionResult {
  const cookieHeader = getHeader(req, 'cookie');
  const isHttps = isHttpsRequest(req);
  const allowTokenFallback = isSealedTokenFallbackAllowed(req);
  let revoked = false;

  const candidates: Array<{ raw: string | null; legacy: boolean }> = [
    { raw: parseCookieValue(cookieHeader, SECURE_SESSION_COOKIE_NAME), legacy: false },
    { raw: parseCookieValue(cookieHeader, DEV_SESSION_COOKIE_NAME), legacy: isHttps },
    { raw: parseCookieValue(cookieHeader, LEGACY_SECURE_COOKIE_NAME), legacy: true },
    { raw: parseCookieValue(cookieHeader, LEGACY_DEV_COOKIE_NAME), legacy: true },
  ];

  for (const item of candidates) {
    if (!item.raw) continue;
    const result = unsealSession(item.raw);
    if (result) {
      if (isSessionRevoked(result.payload, item.raw)) {
        revoked = true;
        continue;
      }
      return {
        session: result.payload,
        hadCookie: true,
        fromCookie: true,
        sealedToken: item.raw,
        rotatedKey: result.rotatedKey,
        legacyCookieName: item.legacy,
        ephemeralMismatch: false,
        revoked: false,
      };
    }
  }

  // Fallback for strict cookie-blocking embedded preview iframes ONLY
  const headerRaw = allowTokenFallback
    ? (getHeader(req, SEALED_SESSION_HEADER) || getHeader(req, LEGACY_SEALED_SESSION_HEADER))?.trim()
    : undefined;
  if (headerRaw) {
    const result = unsealSession(headerRaw);
    if (result) {
      if (isSessionRevoked(result.payload, headerRaw)) {
        revoked = true;
      } else {
        return {
          session: result.payload,
          hadCookie: candidates.some((c) => Boolean(c.raw)),
          fromCookie: false,
          sealedToken: headerRaw,
          rotatedKey: result.rotatedKey,
          legacyCookieName: false,
          ephemeralMismatch: false,
          revoked: false,
        };
      }
    }
  }

  const ephemeralMismatch =
    !revoked &&
    !isPersistentSecretConfigured() &&
    (candidates.some((c) => isEphemeralCookieValue(c.raw)) || isEphemeralCookieValue(headerRaw));

  return {
    session: null,
    hadCookie: candidates.some((c) => Boolean(c.raw)) || Boolean(headerRaw),
    fromCookie: false,
    sealedToken: null,
    rotatedKey: false,
    legacyCookieName: false,
    ephemeralMismatch,
    revoked,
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
    const remainingSec = Math.max(
      1,
      Math.floor((computeEffectiveExpiry(payload) - Date.now()) / 1000)
    );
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
  const allSecureNames = [SECURE_SESSION_COOKIE_NAME, LEGACY_SECURE_COOKIE_NAME];
  const allDevNames = [DEV_SESSION_COOKIE_NAME, LEGACY_DEV_COOKIE_NAME];

  if (isHttps) {
    const suffixes = isEmbedded
      ? ['Secure; SameSite=None; Partitioned', 'Secure; SameSite=Lax']
      : ['Secure; SameSite=Lax', 'Secure; SameSite=None; Partitioned'];
    for (const suffix of suffixes) {
      for (const name of allSecureNames) {
        headers.push(
          `${name}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
        );
      }
      for (const name of allDevNames) {
        headers.push(
          `${name}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
        );
        headers.push(
          `${name}=; Path=/api; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`
        );
      }
    }
  } else {
    for (const name of allDevNames) {
      headers.push(
        `${name}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`
      );
      headers.push(
        `${name}=; Path=/api; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax`
      );
    }
  }
  return headers;
}

/**
 * Verifies cross-site request protections for cookie-authenticated endpoints:
 * 1) Requires custom client header `X-Requested-With: ft-console`
 * 2) Rejects `Sec-Fetch-Site: cross-site` outside explicitly enabled embedded preview contexts
 * 3) Enforces exact host match on `Origin` (or `Referer` fallback when `Origin` is omitted)
 */
export function verifySameOriginRequest(
  req: IncomingMessage
): { ok: true } | { ok: false; message: string } {
  const requestedWith = (getHeader(req, CLIENT_CSRF_HEADER) || '').trim().toLowerCase();
  if (!ALLOWED_CSRF_VALUES.has(requestedWith)) {
    return {
      ok: false,
      message: 'Missing required client verification header.',
    };
  }

  const secFetchSite = (getHeader(req, 'sec-fetch-site') || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site' && !isEmbeddedPreviewRequest(req)) {
    return {
      ok: false,
      message: 'Cross-site request rejected.',
    };
  }

  const expectedHost = getRequestExpectedHost(req);
  const isLoopbackHost =
    expectedHost.startsWith('localhost') ||
    expectedHost.startsWith('127.0.0.1') ||
    expectedHost.startsWith('[::1]');
  const requireHttps = isHttpsRequest(req) && !isLoopbackHost;
  const originHeader = getHeader(req, 'origin')?.trim();
  if (originHeader) {
    try {
      const originUrl = new URL(originHeader);
      const originHost = originUrl.host.toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        return {
          ok: false,
          message: 'Cross-origin request rejected.',
        };
      }
      if (requireHttps && originUrl.protocol !== 'https:') {
        return {
          ok: false,
          message: 'Insecure request origin rejected.',
        };
      }
    } catch {
      return {
        ok: false,
        message: 'Invalid request origin.',
      };
    }
  } else {
    const refererHeader = getHeader(req, 'referer')?.trim();
    if (refererHeader) {
      try {
        const refererUrl = new URL(refererHeader);
        const refererHost = refererUrl.host.toLowerCase();
        if (!expectedHost || refererHost !== expectedHost) {
          return {
            ok: false,
            message: 'Cross-origin referer rejected.',
          };
        }
        if (requireHttps && refererUrl.protocol !== 'https:') {
          return {
            ok: false,
            message: 'Insecure request referer rejected.',
          };
        }
      } catch {
        return {
          ok: false,
          message: 'Invalid request referer.',
        };
      }
    }
  }

  return { ok: true };
}

/**
 * Strict provider REST API method + path allowlist to prevent SSRF or open-proxy abuse.
 * Covers standard feature toggle resources (projects, environments, flags/features, segments, contexts, audit logs).
 */
const SEG = '[^/?#\\\\]+';
const ALLOWED_PROVIDER_ROUTES: Array<{ methods: Set<string>; pattern: RegExp }> = [
  { methods: new Set(['GET']), pattern: /^\/caller-identity$/ },
  { methods: new Set(['GET']), pattern: /^\/workspaces$/ },
  { methods: new Set(['GET']), pattern: /^\/organisations$/ },
  { methods: new Set(['GET']), pattern: new RegExp(`^/members/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: /^\/projects$/ },
  { methods: new Set(['GET', 'PATCH', 'DELETE']), pattern: new RegExp(`^/projects/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/projects/${SEG}/environments$`) },
  {
    methods: new Set(['GET', 'PATCH', 'DELETE']),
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
  { methods: new Set(['GET', 'POST']), pattern: /^\/features$/ },
  { methods: new Set(['GET', 'PATCH', 'PUT', 'DELETE']), pattern: new RegExp(`^/features/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/projects/${SEG}/features$`) },
  { methods: new Set(['GET', 'PATCH', 'PUT', 'DELETE']), pattern: new RegExp(`^/projects/${SEG}/features/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/flags/${SEG}$`) },
  { methods: new Set(['GET', 'PATCH', 'PUT', 'DELETE']), pattern: new RegExp(`^/flags/${SEG}/${SEG}$`) },
  { methods: new Set(['GET', 'POST']), pattern: new RegExp(`^/segments/${SEG}/${SEG}$`) },
  {
    methods: new Set(['PATCH', 'PUT', 'DELETE']),
    pattern: new RegExp(`^/segments/${SEG}/${SEG}/${SEG}$`),
  },
  { methods: new Set(['GET', 'POST']), pattern: /^\/auditlog$/ },
  { methods: new Set(['GET']), pattern: new RegExp(`^/auditlog/${SEG}$`) },
];

export function isUnsafeProxyPath(pathValue: string): boolean {
  return (
    /^https?:\/\//i.test(pathValue) ||
    pathValue.includes('..') ||
    /(?:^|\/)\.(?:\/|$)/.test(pathValue) ||
    pathValue.includes('//') ||
    pathValue.includes('@') ||
    pathValue.includes('\\') ||
    /%(?:25)*(?:2e|2f|5c|00)/i.test(pathValue) ||
    /[\x00-\x1f\x7f]/.test(pathValue)
  );
}

export function isAllowedProviderPath(method: string, normalizedPath: string): boolean {
  const upperMethod = method.toUpperCase();
  const cleanPath =
    normalizedPath.length > 1 && normalizedPath.endsWith('/')
      ? normalizedPath.slice(0, -1)
      : normalizedPath;
  return ALLOWED_PROVIDER_ROUTES.some(
    (route) => route.methods.has(upperMethod) && route.pattern.test(cleanPath)
  );
}

const SEGMENTS_LIST_PATTERN = new RegExp(`^/segments/${SEG}/${SEG}$`);
export const SEGMENTS_MAX_LIMIT = 50;
export const AUDIT_LOG_MAX_LIMIT = 20;

export function clampProviderQueryParams(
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
    return;
  }

  if ((upperMethod === 'GET' || upperMethod === 'POST') && cleanPath === '/auditlog') {
    const rawLimit = searchParams.get('limit');
    if (rawLimit !== null) {
      const parsed = Number(rawLimit);
      if (!Number.isFinite(parsed)) {
        searchParams.set('limit', String(AUDIT_LOG_MAX_LIMIT));
      } else if (parsed < 0) {
        searchParams.set('limit', '0');
      } else if (parsed > AUDIT_LOG_MAX_LIMIT) {
        searchParams.set('limit', String(AUDIT_LOG_MAX_LIMIT));
      } else {
        searchParams.set('limit', String(Math.trunc(parsed)));
      }
    }
  }
}

export function getClientIp(req: IncomingMessage): string {
  if (process.env.VERCEL === '1') {
    const vercelXff = getHeader(req, 'x-vercel-forwarded-for');
    if (vercelXff) {
      const first = vercelXff.split(',')[0].trim();
      if (first) return first.slice(0, 64);
    }
  }

  if (isTrustedProxyRuntime()) {
    // Use the rightmost entry appended by the trusted ingress proxy; never trust spoofable X-Real-IP
    const xff = getHeader(req, 'x-forwarded-for');
    if (xff) {
      const entries = xff
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      const rightmost = entries[entries.length - 1];
      if (rightmost) return rightmost.slice(0, 64);
    }
  }

  return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function checkSlidingWindowRateLimit(
  store: Map<string, number[]>,
  req: IncomingMessage,
  windowMs: number,
  maxAttempts: number
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const ip = getClientIp(req);

  const existing = (store.get(ip) || []).filter((ts) => ts > cutoff);
  if (existing.length >= maxAttempts) {
    const oldestInWindow = existing[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - now) / 1000));
    store.delete(ip);
    store.set(ip, existing);
    return { allowed: false, retryAfterSec };
  }

  existing.push(now);
  store.delete(ip);
  store.set(ip, existing);

  if (store.size > MAX_RATE_LIMIT_IPS) {
    const targetSize = Math.floor(MAX_RATE_LIMIT_IPS * 0.8);
    // Pass 1: sweep expired IP buckets first
    for (const [key, timestamps] of store) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        store.delete(key);
      } else {
        store.set(key, fresh);
      }
      if (store.size <= targetSize) break;
    }
    // Pass 2: if still over cap (e.g., distributed flood within window), evict oldest LRU keys
    if (store.size > MAX_RATE_LIMIT_IPS) {
      for (const key of store.keys()) {
        if (key === ip) continue;
        store.delete(key);
        if (store.size <= targetSize) break;
      }
    }
  }

  return { allowed: true };
}

export function checkSessionPostRateLimit(
  req: IncomingMessage
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  return checkSlidingWindowRateLimit(
    sessionPostHits,
    req,
    SESSION_POST_WINDOW_MS,
    SESSION_POST_MAX_ATTEMPTS
  );
}

export function checkSessionPatchRateLimit(
  req: IncomingMessage
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  return checkSlidingWindowRateLimit(
    sessionPatchHits,
    req,
    SESSION_PATCH_WINDOW_MS,
    SESSION_PATCH_MAX_ATTEMPTS
  );
}

export function checkProxyRateLimit(
  req: IncomingMessage
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  return checkSlidingWindowRateLimit(proxyHits, req, PROXY_WINDOW_MS, PROXY_MAX_ATTEMPTS);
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

export async function verifyProviderCredentials(
  apiKey: string,
  provider: ServerProviderConfig
): Promise<VerifiedCallerIdentity> {
  const urlCheck = validateProviderBaseUrlSync(provider.apiBaseUrl);
  if (!urlCheck.ok) {
    throw new UpstreamVerifyError(urlCheck.message, 400, 'invalid_provider_url');
  }

  const dnsCheck = await verifyPublicProviderHost(urlCheck.hostname);
  if (!dnsCheck.ok) {
    throw new UpstreamVerifyError(dnsCheck.message, 400, 'blocked_provider_host');
  }

  const preset = getServerProviderPreset(provider.providerId);
  const headers = buildProviderAuthHeaders(provider, apiKey);
  const basePrefix = `${urlCheck.origin}${provider.apiPathPrefix}`;
  const providerLabel = provider.providerName || preset.name;

  const primaryUrl = `${basePrefix}${preset.healthAuthPath}`;
  const primaryRes = await pinnedHttpsFetch(
    primaryUrl,
    {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    },
    dnsCheck.addresses
  );

  if (primaryRes.ok) {
    if (provider.providerId === 'rest-v2') {
      try {
        const primaryText = await readResponseTextWithLimit(primaryRes, MAX_VERIFY_RESPONSE_BYTES);
        const identity = JSON.parse(primaryText) as VerifiedCallerIdentity;
        if (
          typeof identity.memberId === 'string' &&
          /^[a-zA-Z0-9._-]{1,128}$/.test(identity.memberId) &&
          identity.memberId !== '.' &&
          identity.memberId !== '..'
        ) {
          try {
            const memberRes = await pinnedHttpsFetch(
              `${basePrefix}/members/${encodeURIComponent(identity.memberId)}`,
              {
                method: 'GET',
                headers,
                redirect: 'manual',
                signal: AbortSignal.timeout(10_000),
              },
              dnsCheck.addresses
            );
            if (memberRes.ok) {
              const memberText = await readResponseTextWithLimit(
                memberRes,
                MAX_VERIFY_RESPONSE_BYTES
              );
              const member = JSON.parse(memberText) as Partial<VerifiedCallerIdentity>;
              return {
                ...identity,
                email: member.email ?? identity.email,
                firstName: member.firstName ?? identity.firstName,
                lastName: member.lastName ?? identity.lastName,
                role: member.role ?? identity.role,
              };
            }
            await memberRes.body?.cancel().catch(() => {});
          } catch {
            return identity;
          }
        }
        return identity;
      } catch {
        return { tokenName: `${providerLabel} API Key`, role: 'api' };
      }
    }
    await primaryRes.body?.cancel().catch(() => {});
    return { tokenName: `${providerLabel} API Key`, role: 'api' };
  }

  await primaryRes.body?.cancel().catch(() => {});

  if (primaryRes.status === 429) {
    throw new UpstreamVerifyError(
      `${providerLabel} API rate limit exceeded. Please wait a moment and retry.`,
      429,
      'rate_limited',
      primaryRes.headers.get('retry-after') || undefined
    );
  }

  // Some restricted/scoped tokens cannot read the primary identity endpoint; try fallback path
  if (primaryRes.status === 403 || primaryRes.status === 404) {
    const fallbackUrl = `${basePrefix}${preset.fallbackVerifyPath}`;
    const fallbackRes = await pinnedHttpsFetch(
      fallbackUrl,
      {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      },
      dnsCheck.addresses
    );
    await fallbackRes.body?.cancel().catch(() => {});
    if (fallbackRes.ok) {
      return { tokenName: `Scoped ${providerLabel} API Key`, role: 'custom' };
    }
    if (fallbackRes.status === 401) {
      throw new UpstreamVerifyError(
        `Invalid or expired ${providerLabel} API key. Verify your credentials and authentication scheme.`,
        401,
        'unauthorized'
      );
    }
    if (fallbackRes.status === 429) {
      throw new UpstreamVerifyError(
        `${providerLabel} API rate limit exceeded. Please wait a moment and retry.`,
        429,
        'rate_limited',
        fallbackRes.headers.get('retry-after') || undefined
      );
    }
    if (fallbackRes.status >= 300 && fallbackRes.status < 400) {
      throw new UpstreamVerifyError(
        `Upstream ${providerLabel} API returned an unexpected redirect.`,
        502,
        'unexpected_redirect'
      );
    }
    throw new UpstreamVerifyError(
      `Your API key does not have permission to access projects on ${providerLabel} (${fallbackRes.status}).`,
      fallbackRes.status >= 400 ? fallbackRes.status : 502,
      'forbidden'
    );
  }

  if (primaryRes.status === 401) {
    throw new UpstreamVerifyError(
      `Invalid or expired ${providerLabel} API key. Verify your credentials and authentication scheme.`,
      401,
      'unauthorized'
    );
  }

  throw new UpstreamVerifyError(
    `${providerLabel} verification failed (${primaryRes.status}).`,
    primaryRes.status >= 400 ? primaryRes.status : 502,
    'verification_failed'
  );
}

export function sanitizeRetryAfterHeader(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{1,8}$/.test(trimmed)) return trimmed;
  if (/^[A-Za-z0-9 ,:+-]{1,64}$/.test(trimmed)) return trimmed;
  return null;
}

function parseJsonObjectBody(rawBody: string | undefined): Record<string, unknown> {
  if (!rawBody) return {};
  const parsed: unknown = JSON.parse(rawBody);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SyntaxError('JSON payload must be an object.');
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

/**
 * Shared /api/session HTTP handler used identically by Express and Vercel Serverless:
 * - GET: Restore & verify existing encrypted HttpOnly cookie session (auto-rotates key / refreshes idle window)
 * - POST: Rate-limited credential verification & creation of a new encrypted HttpOnly cookie (0, 1, 7, or 30 days)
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
  const allowTokenFallback = isSealedTokenFallbackAllowed(req);
  const persistentSecretConfigured = isPersistentSecretConfigured();

  if (method === 'GET') {
    const csrfCheck = verifySameOriginRequest(req);
    if (!csrfCheck.ok) {
      sendJson(res, 403, { code: 'csrf_rejected', message: csrfCheck.message });
      return;
    }

    const readResult = readSessionFromRequest(req);
    const { session, hadCookie, ephemeralMismatch, revoked } = readResult;
    if (!session) {
      if (hadCookie || revoked) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 200, {
        connected: false,
        persistentSecretConfigured,
        reason: revoked
          ? 'revoked'
          : ephemeralMismatch
            ? 'secret_missing'
            : hadCookie
              ? 'expired'
              : undefined,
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
      const callerIdentity = await verifyProviderCredentials(
        activePayload.apiKey,
        activePayload.provider
      );
      if (needsReseal) {
        res.setHeader(
          'Set-Cookie',
          buildSetSessionCookieHeader(activeSealed, activePayload, isHttps, isEmbedded)
        );
      }
      sendJson(res, 200, {
        connected: true,
        region: activePayload.region,
        provider: activePayload.provider,
        rememberDays: activePayload.rememberDays,
        expiresAt: computeEffectiveExpiry(activePayload),
        maxExpiresAt: activePayload.maxExp,
        idleExpiresAt: activePayload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: allowTokenFallback ? activeSealed : undefined,
      });
    } catch (err) {
      // ONLY 401 revokes & clears the session cookie; 403 and 429 preserve it
      if (err instanceof UpstreamVerifyError && err.status === 401) {
        revokeSession(activePayload, readResult.sealedToken);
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
        provider: activePayload.provider,
        rememberDays: activePayload.rememberDays,
        expiresAt: computeEffectiveExpiry(activePayload),
        maxExpiresAt: activePayload.maxExp,
        idleExpiresAt: activePayload.idleExp,
        persistentSecretConfigured,
        callerIdentity: { tokenName: 'Connected API Key' },
        sealedSession: allowTokenFallback ? activeSealed : undefined,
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

    if (isPersistentSecretRequired() && !persistentSecretConfigured) {
      sendJson(res, 503, {
        code: 'session_secret_missing',
        message:
          'Server configuration error: SESSION_SECRET (16+ characters) must be configured in serverless production before creating live sessions.',
      });
      return;
    }

    try {
      const rawBody = await readRawRequestBody(req);
      const parsed = parseJsonObjectBody(rawBody);

      const apiKey = parsed.apiKey;
      if (!isValidApiKeyFormat(apiKey)) {
        sendJson(res, 400, {
          code: 'invalid_token',
          message: 'Please enter a valid provider API key or access token.',
        });
        return;
      }

      const rawProviderObj =
        parsed.provider && typeof parsed.provider === 'object'
          ? (parsed.provider as Record<string, unknown>)
          : {};

      const providerValidation = validateProviderConfigInput({
        providerId: rawProviderObj.providerId ?? parsed.providerId,
        providerName: rawProviderObj.providerName ?? parsed.providerName,
        region: rawProviderObj.region ?? parsed.region,
        apiBaseUrl: rawProviderObj.apiBaseUrl ?? parsed.apiBaseUrl,
        apiPathPrefix: rawProviderObj.apiPathPrefix ?? parsed.apiPathPrefix,
        authHeaderName: rawProviderObj.authHeaderName ?? parsed.authHeaderName,
        authScheme: rawProviderObj.authScheme ?? parsed.authScheme,
        apiVersionHeader: rawProviderObj.apiVersionHeader ?? parsed.apiVersionHeader,
        apiVersionValue: rawProviderObj.apiVersionValue ?? parsed.apiVersionValue,
      });

      if (!providerValidation.ok) {
        sendJson(res, 400, {
          code: 'invalid_provider_config',
          message: providerValidation.message,
        });
        return;
      }

      const provider = providerValidation.config;
      const rememberDays = normalizeDurationDays(parsed.rememberDays);

      const callerIdentity = await verifyProviderCredentials(apiKey.trim(), provider);
      const payload = createSessionPayload(apiKey.trim(), provider, rememberDays);
      const sealed = sealSession(payload);

      res.setHeader(
        'Set-Cookie',
        buildSetSessionCookieHeader(sealed, payload, isHttps, isEmbedded)
      );
      sendJson(res, 200, {
        connected: true,
        region: provider.region,
        provider,
        rememberDays,
        expiresAt: computeEffectiveExpiry(payload),
        maxExpiresAt: payload.maxExp,
        idleExpiresAt: payload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: allowTokenFallback ? sealed : undefined,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, {
          code: 'payload_too_large',
          message: 'Request body exceeds 2MB limit.',
        });
        return;
      }
      if (err instanceof UpstreamVerifyError) {
        const safeRetryAfter = sanitizeRetryAfterHeader(err.retryAfter);
        if (safeRetryAfter) {
          res.setHeader('Retry-After', safeRetryAfter);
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

    const patchRateCheck = checkSessionPatchRateLimit(req);
    if (!patchRateCheck.allowed) {
      res.setHeader('Retry-After', String(patchRateCheck.retryAfterSec));
      sendJson(res, 429, {
        code: 'rate_limited',
        message: `Too many session extension requests. Please wait ${patchRateCheck.retryAfterSec}s before trying again.`,
      });
      return;
    }

    const readResult = readSessionFromRequest(req);
    const { session, hadCookie, ephemeralMismatch, revoked } = readResult;
    if (!session) {
      if (hadCookie || revoked) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
      }
      sendJson(res, 401, {
        code: revoked
          ? 'session_revoked'
          : ephemeralMismatch
            ? 'session_secret_missing'
            : 'session_expired',
        message: revoked
          ? 'Your session has been revoked. Please reconnect your provider API key.'
          : ephemeralMismatch
            ? 'Session cookie could not be decrypted because SESSION_SECRET is not set on this server. Add a 32+ character SESSION_SECRET environment variable and redeploy.'
            : 'Your session has already expired. Please reconnect your provider API key.',
      });
      return;
    }

    try {
      const rawBody = await readRawRequestBody(req);
      const parsed = parseJsonObjectBody(rawBody);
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
            'This session has reached its 30-day maximum lifetime. Please reconnect your API key to start a new session.',
        });
        return;
      }

      const callerIdentity = await verifyProviderCredentials(session.apiKey, session.provider);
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
        provider: nextPayload.provider,
        rememberDays: extendDays,
        expiresAt: computeEffectiveExpiry(nextPayload),
        maxExpiresAt: nextPayload.maxExp,
        idleExpiresAt: nextPayload.idleExp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: allowTokenFallback ? sealed : undefined,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, {
          code: 'payload_too_large',
          message: 'Request body exceeds 2MB limit.',
        });
        return;
      }
      if (err instanceof UpstreamVerifyError) {
        if (err.status === 401) {
          revokeSession(session, readResult.sealedToken);
          res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps, isEmbedded));
        }
        const safeRetryAfter = sanitizeRetryAfterHeader(err.retryAfter);
        if (safeRetryAfter) {
          res.setHeader('Retry-After', safeRetryAfter);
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
    const readResult = readSessionFromRequest(req);
    if (readResult.session) {
      revokeSession(readResult.session, readResult.sealedToken);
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
