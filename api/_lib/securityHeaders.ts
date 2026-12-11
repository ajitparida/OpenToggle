export interface SecurityHeaderEntry {
  key: string;
  value: string;
}

export interface ParsedFrameAncestors {
  configured: boolean;
  valid: boolean;
  origins: string[];
  invalidEntries: string[];
}

export type FramingPolicyMode = 'deny' | 'allowlist' | 'preview-https';

export interface FramingPolicy {
  mode: FramingPolicyMode;
  xFrameOptions: 'DENY' | null;
  frameAncestorsDirective: string;
  allowedOrigins: string[];
  reason?: 'default_deny' | 'missing_allowed_ancestors' | 'invalid_allowed_ancestors';
}

export interface SecurityHeaderOptions {
  isHttps?: boolean;
  isAiStudioPreview?: boolean;
  env?: Record<string, string | undefined>;
}

const MAX_ALLOWED_FRAME_ANCESTORS = 20;
const MAX_ORIGIN_LENGTH = 256;
const ASCII_HOSTNAME_RE = /^[a-z0-9.-]+$/i;

export const BASE_SECURITY_HEADERS: readonly SecurityHeaderEntry[] = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

export const HSTS_HEADER: SecurityHeaderEntry = {
  key: 'Strict-Transport-Security',
  value: 'max-age=63072000; includeSubDomains',
};

export const BASE_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

/**
 * Strictly parses a comma- or whitespace-separated list of trusted HTTPS embedding origins
 * for CSP `frame-ancestors`. Rejects wildcards, non-HTTPS schemes, credentials, paths,
 * query strings, fragments, and CSP control characters so malformed config fails closed.
 */
export function parseAllowedFrameAncestors(raw: string | undefined): ParsedFrameAncestors {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { configured: false, valid: true, origins: [], invalidEntries: [] };
  }

  const tokens = raw
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);

  if (tokens.length === 0 || tokens.length > MAX_ALLOWED_FRAME_ANCESTORS) {
    return { configured: true, valid: false, origins: [], invalidEntries: tokens };
  }

  const origins: string[] = [];
  const seen = new Set<string>();
  const invalidEntries: string[] = [];

  for (const token of tokens) {
    if (
      token.length > MAX_ORIGIN_LENGTH ||
      token.includes('*') ||
      /[;'"\r\n\t\0]/.test(token)
    ) {
      invalidEntries.push(token);
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(token);
    } catch {
      invalidEntries.push(token);
      continue;
    }

    const normalizedInput = token.endsWith('/') ? token.slice(0, -1) : token;
    const hostname = parsed.hostname;
    const hasOnlyOrigin =
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      parsed.origin.toLowerCase() === normalizedInput.toLowerCase() &&
      hostname.length > 0 &&
      hostname.length <= 253 &&
      !hostname.startsWith('.') &&
      !hostname.endsWith('.') &&
      !hostname.includes('..') &&
      ASCII_HOSTNAME_RE.test(hostname);

    if (!hasOnlyOrigin) {
      invalidEntries.push(token);
      continue;
    }

    const canonicalOrigin = parsed.origin.toLowerCase();
    if (!seen.has(canonicalOrigin)) {
      seen.add(canonicalOrigin);
      origins.push(canonicalOrigin);
    }
  }

  if (invalidEntries.length > 0 || origins.length === 0) {
    return { configured: true, valid: false, origins: [], invalidEntries };
  }

  return { configured: true, valid: true, origins, invalidEntries: [] };
}

/**
 * Resolves the active framing policy shared across Express (`server.ts`) and Vercel (`vercel.ts`).
 *
 * - Default: denies all framing (`X-Frame-Options: DENY` + `frame-ancestors 'none'`).
 * - Explicit production embedding: requires BOTH `ALLOW_EMBEDDED_IFRAME=true` AND a valid
 *   `ALLOWED_FRAME_ANCESTORS` list of explicit `https://` origins. Fails closed if the
 *   allowlist is missing or contains any invalid entry.
 * - AI Studio preview runtime: permits HTTPS parent framing (`frame-ancestors 'self' https:`)
 *   unless narrowed by a valid `ALLOWED_FRAME_ANCESTORS` list (still fails closed on invalid input).
 */
export function resolveFramingPolicy(options: SecurityHeaderOptions = {}): FramingPolicy {
  const env = options.env ?? process.env;
  const isAiStudioPreview = Boolean(options.isAiStudioPreview);
  const allowEmbeddedIframe = env.ALLOW_EMBEDDED_IFRAME === 'true';
  const parsed = parseAllowedFrameAncestors(env.ALLOWED_FRAME_ANCESTORS);

  if (!allowEmbeddedIframe && !isAiStudioPreview) {
    return {
      mode: 'deny',
      xFrameOptions: 'DENY',
      frameAncestorsDirective: "frame-ancestors 'none'",
      allowedOrigins: [],
      reason: 'default_deny',
    };
  }

  if (parsed.configured) {
    if (!parsed.valid) {
      return {
        mode: 'deny',
        xFrameOptions: 'DENY',
        frameAncestorsDirective: "frame-ancestors 'none'",
        allowedOrigins: [],
        reason: 'invalid_allowed_ancestors',
      };
    }
    return {
      mode: 'allowlist',
      xFrameOptions: null,
      frameAncestorsDirective: `frame-ancestors 'self' ${parsed.origins.join(' ')}`,
      allowedOrigins: parsed.origins,
    };
  }

  if (isAiStudioPreview) {
    return {
      mode: 'preview-https',
      xFrameOptions: null,
      frameAncestorsDirective: "frame-ancestors 'self' https:",
      allowedOrigins: [],
    };
  }

  return {
    mode: 'deny',
    xFrameOptions: 'DENY',
    frameAncestorsDirective: "frame-ancestors 'none'",
    allowedOrigins: [],
    reason: 'missing_allowed_ancestors',
  };
}

/**
 * Builds the complete production response security header list shared by Express and Vercel.
 */
export function buildProductionSecurityHeaders(
  options: SecurityHeaderOptions = {}
): SecurityHeaderEntry[] {
  const isHttps = options.isHttps ?? true;
  const framing = resolveFramingPolicy(options);

  const headers: SecurityHeaderEntry[] = [...BASE_SECURITY_HEADERS];

  if (isHttps) {
    headers.push(HSTS_HEADER);
  }

  if (framing.xFrameOptions) {
    headers.push({ key: 'X-Frame-Options', value: framing.xFrameOptions });
  }

  headers.push({
    key: 'Content-Security-Policy',
    value: `${BASE_CONTENT_SECURITY_POLICY}; ${framing.frameAncestorsDirective}`,
  });

  return headers;
}
