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

export const SESSION_COOKIE_NAME = 'ld_console_session';
export const CLIENT_CSRF_HEADER = 'x-requested-with';
export const CLIENT_CSRF_VALUE = 'ld-console';
export const SEALED_SESSION_HEADER = 'x-ld-session';

const COOKIE_VERSION = 'v1';
const AAD = Buffer.from('ld_console_session_v1', 'utf8');
const ALLOWED_DURATION_DAYS = new Set<number>([0, 1, 7, 30]);
const ALLOWED_EXTEND_DAYS = new Set<number>([1, 7, 30]);
const EPHEMERAL_SESSION_MAX_MS = 12 * 60 * 60 * 1000; // 12 hours for "Session only"
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

export interface SealedSessionPayload {
  v: 1;
  apiKey: string;
  region: LDRegion;
  exp: number;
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

// Ephemeral fallback key for local preview when SESSION_SECRET is unset (in-memory only)
let ephemeralFallbackKey: Buffer | null = null;

export function isPersistentSecretConfigured(): boolean {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return Boolean(envSecret && envSecret.length >= 16);
}

function getEncryptionKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length > 0) {
    return crypto.createHash('sha256').update(`ld-console-session-v1:${envSecret}`).digest();
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return ephemeralFallbackKey;
}

export function normalizeDurationDays(raw: unknown): SessionDurationDays {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (ALLOWED_DURATION_DAYS.has(num)) {
    return num as SessionDurationDays;
  }
  return 0;
}

export function parseExtendDurationDays(raw: unknown): ExtendDurationDays | null {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (ALLOWED_EXTEND_DAYS.has(num)) {
    return num as ExtendDurationDays;
  }
  return null;
}

export function computeExpirationTimestamp(rememberDays: SessionDurationDays): number {
  const ttlMs =
    rememberDays > 0 ? rememberDays * 24 * 60 * 60 * 1000 : EPHEMERAL_SESSION_MAX_MS;
  return Date.now() + ttlMs;
}

export function isValidApiKeyFormat(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) return false;
  return true;
}

export function sealSession(payload: SealedSessionPayload): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    COOKIE_VERSION,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function unsealSession(sealedValue: string): SealedSessionPayload | null {
  if (!sealedValue || sealedValue.length > 4096) return null;
  const parts = sealedValue.split('.');
  if (parts.length !== 4 || parts[0] !== COOKIE_VERSION) return null;

  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');

    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return null;
    }

    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as Partial<SealedSessionPayload>;

    if (
      parsed.v !== 1 ||
      !isValidApiKeyFormat(parsed.apiKey) ||
      (parsed.region !== 'us' && parsed.region !== 'eu') ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }

    if (Date.now() >= parsed.exp) {
      return null;
    }

    return {
      v: 1,
      apiKey: parsed.apiKey.trim(),
      region: parsed.region,
      exp: parsed.exp,
      rememberDays: normalizeDurationDays(parsed.rememberDays),
    };
  } catch {
    return null;
  }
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

export function readSessionFromRequest(req: IncomingMessage): {
  session: SealedSessionPayload | null;
  hadCookie: boolean;
  sealedToken: string | null;
} {
  const cookieRaw = parseCookieValue(getHeader(req, 'cookie'), SESSION_COOKIE_NAME);
  if (cookieRaw) {
    const unsealed = unsealSession(cookieRaw);
    if (unsealed) {
      return { session: unsealed, hadCookie: true, sealedToken: cookieRaw };
    }
  }

  // Fallback for strict cookie-blocking embedded iframes: accept AES-256-GCM sealed header
  const headerRaw = getHeader(req, SEALED_SESSION_HEADER)?.trim();
  if (headerRaw) {
    const unsealed = unsealSession(headerRaw);
    if (unsealed) {
      return { session: unsealed, hadCookie: Boolean(cookieRaw), sealedToken: headerRaw };
    }
  }

  return { session: null, hadCookie: Boolean(cookieRaw || headerRaw), sealedToken: null };
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  const forwardedProto = (getHeader(req, 'x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  if (forwardedProto === 'https') return true;

  // Cloud/preview proxies may terminate TLS before localhost:3000; check browser Origin/Referer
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

  // Any non-localhost hosted origin (e.g. Cloud Run preview / Vercel) runs behind HTTPS
  return Boolean(host) || process.env.NODE_ENV === 'production';
}

export function buildSetSessionCookieHeader(
  sealedToken: string,
  rememberDays: SessionDurationDays,
  isHttps: boolean
): string {
  const attrs = [`${SESSION_COOKIE_NAME}=${sealedToken}`, 'Path=/', 'HttpOnly'];
  if (rememberDays > 0) {
    attrs.push(`Max-Age=${rememberDays * 24 * 60 * 60}`);
  }
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookieHeaders(isHttps: boolean): string[] {
  const suffix = isHttps ? 'Secure; SameSite=None; Partitioned' : 'SameSite=Lax';
  return [
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`,
    `${SESSION_COOKIE_NAME}=; Path=/api; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${suffix}`,
  ];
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

export async function readRawRequestBody(
  req: IncomingMessage & { body?: unknown }
): Promise<string | undefined> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    return JSON.stringify(req.body);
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

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'UpstreamVerifyError';
    this.status = status;
    this.code = code;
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
 * - GET: Restore & verify existing encrypted HttpOnly cookie session
 * - POST: Verify token & create a new encrypted HttpOnly cookie (0, 1, 7, or 30 days)
 * - PATCH: Extend an active encrypted session by 1, 7, or 30 days without re-entering the token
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
  const persistentSecretConfigured = isPersistentSecretConfigured();

  if (method === 'GET') {
    const { session, hadCookie, sealedToken } = readSessionFromRequest(req);
    if (!session) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps));
      }
      sendJson(res, 200, {
        connected: false,
        persistentSecretConfigured,
        reason: hadCookie ? 'expired' : undefined,
      });
      return;
    }

    try {
      const callerIdentity = await verifyLaunchDarklyToken(session.apiKey, session.region);
      sendJson(res, 200, {
        connected: true,
        region: session.region,
        rememberDays: session.rememberDays,
        expiresAt: session.exp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: sealedToken || undefined,
      });
    } catch (err) {
      if (err instanceof UpstreamVerifyError && err.status === 401) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps));
        sendJson(res, 200, {
          connected: false,
          persistentSecretConfigured,
          reason: 'revoked',
        });
        return;
      }

      sendJson(res, 200, {
        connected: true,
        region: session.region,
        rememberDays: session.rememberDays,
        expiresAt: session.exp,
        persistentSecretConfigured,
        callerIdentity: { tokenName: 'Connected Access Token' },
        sealedSession: sealedToken || undefined,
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
      const exp = computeExpirationTimestamp(rememberDays);
      const sealed = sealSession({
        v: 1,
        apiKey: apiKey.trim(),
        region,
        exp,
        rememberDays,
      });

      res.setHeader('Set-Cookie', buildSetSessionCookieHeader(sealed, rememberDays, isHttps));
      sendJson(res, 200, {
        connected: true,
        region,
        rememberDays,
        expiresAt: exp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: sealed,
      });
    } catch (err) {
      if (err instanceof UpstreamVerifyError) {
        sendJson(res, err.status, { code: err.code, message: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { code: 'invalid_json', message: 'Invalid JSON request payload.' });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unable to establish session.';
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

    const { session, hadCookie } = readSessionFromRequest(req);
    if (!session) {
      if (hadCookie) {
        res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps));
      }
      sendJson(res, 401, {
        code: 'session_expired',
        message: 'Your session has already expired. Please reconnect your LaunchDarkly Access Token.',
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

      const callerIdentity = await verifyLaunchDarklyToken(session.apiKey, session.region);
      const exp = computeExpirationTimestamp(extendDays);
      const sealed = sealSession({
        v: 1,
        apiKey: session.apiKey,
        region: session.region,
        exp,
        rememberDays: extendDays,
      });

      res.setHeader('Set-Cookie', buildSetSessionCookieHeader(sealed, extendDays, isHttps));
      sendJson(res, 200, {
        connected: true,
        region: session.region,
        rememberDays: extendDays,
        expiresAt: exp,
        persistentSecretConfigured,
        callerIdentity,
        sealedSession: sealed,
      });
    } catch (err) {
      if (err instanceof UpstreamVerifyError) {
        if (err.status === 401) {
          res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps));
        }
        sendJson(res, err.status, { code: err.code, message: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { code: 'invalid_json', message: 'Invalid JSON request payload.' });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unable to extend session.';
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
    res.setHeader('Set-Cookie', buildClearSessionCookieHeaders(isHttps));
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
