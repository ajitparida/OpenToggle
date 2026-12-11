// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BASE_CONTENT_SECURITY_POLICY,
  buildProductionSecurityHeaders,
  parseAllowedFrameAncestors,
  resolveFramingPolicy,
} from '../../api/_lib/securityHeaders';
import { buildVercelConfig } from '../../vercel';

function toHeaderMap(headers: Array<{ key: string; value: string }>): Record<string, string> {
  return Object.fromEntries(headers.map((h) => [h.key, h.value]));
}

describe('api/_lib/securityHeaders & vercel.ts', () => {
  describe('parseAllowedFrameAncestors', () => {
    it('treats undefined or blank values as unconfigured', () => {
      expect(parseAllowedFrameAncestors(undefined)).toEqual({
        configured: false,
        valid: true,
        origins: [],
        invalidEntries: [],
      });
      expect(parseAllowedFrameAncestors('   ')).toEqual({
        configured: false,
        valid: true,
        origins: [],
        invalidEntries: [],
      });
    });

    it('parses, normalizes, and deduplicates comma- and whitespace-separated HTTPS origins', () => {
      const result = parseAllowedFrameAncestors(
        'https://Portal.Example.com, https://admin.example.com:8443/  https://portal.example.com'
      );
      expect(result).toEqual({
        configured: true,
        valid: true,
        origins: ['https://portal.example.com', 'https://admin.example.com:8443'],
        invalidEntries: [],
      });
    });

    it('rejects wildcards, non-HTTPS schemes, credentials, paths, query strings, CSP injection, and oversized lists', () => {
      const invalidInputs = [
        '*',
        'https://*.example.com',
        'http://portal.example.com',
        'javascript:alert(1)',
        'https://user:pass@portal.example.com',
        'https://portal.example.com/embed',
        'https://portal.example.com?foo=1',
        'https://portal.example.com#hash',
        "https://portal.example.com; script-src 'unsafe-inline'",
        'https://bad..example.com',
        'https://.example.com',
        'not-a-url',
        `https://${'a'.repeat(260)}.example.com`,
        Array.from({ length: 21 }, (_, idx) => `https://app-${idx}.example.com`).join(','),
      ];

      for (const candidate of invalidInputs) {
        const res = parseAllowedFrameAncestors(candidate);
        expect(res.configured, `expected configured for ${candidate}`).toBe(true);
        expect(res.valid, `expected invalid for ${candidate}`).toBe(false);
        expect(res.origins).toEqual([]);
      }
    });
  });

  describe('resolveFramingPolicy & buildProductionSecurityHeaders', () => {
    it('denies framing by default even when ALLOWED_FRAME_ANCESTORS is present without ALLOW_EMBEDDED_IFRAME=true', () => {
      const defaultPolicy = resolveFramingPolicy({ env: {} });
      expect(defaultPolicy).toMatchObject({
        mode: 'deny',
        xFrameOptions: 'DENY',
        frameAncestorsDirective: "frame-ancestors 'none'",
        reason: 'default_deny',
      });

      const optInMissing = resolveFramingPolicy({
        env: { ALLOWED_FRAME_ANCESTORS: 'https://portal.example.com' },
      });
      expect(optInMissing.mode).toBe('deny');
      expect(optInMissing.xFrameOptions).toBe('DENY');
    });

    it('allows only explicitly trusted HTTPS origins when ALLOW_EMBEDDED_IFRAME=true and ALLOWED_FRAME_ANCESTORS is valid', () => {
      const policy = resolveFramingPolicy({
        env: {
          ALLOW_EMBEDDED_IFRAME: 'true',
          ALLOWED_FRAME_ANCESTORS: 'https://portal.example.com,https://console.partner.io:8443',
        },
      });
      expect(policy).toEqual({
        mode: 'allowlist',
        xFrameOptions: null,
        frameAncestorsDirective:
          "frame-ancestors 'self' https://portal.example.com https://console.partner.io:8443",
        allowedOrigins: ['https://portal.example.com', 'https://console.partner.io:8443'],
      });

      const headers = toHeaderMap(
        buildProductionSecurityHeaders({
          isHttps: true,
          env: {
            ALLOW_EMBEDDED_IFRAME: 'true',
            ALLOWED_FRAME_ANCESTORS: 'https://portal.example.com',
          },
        })
      );
      expect(headers['X-Frame-Options']).toBeUndefined();
      expect(headers['Content-Security-Policy']).toBe(
        `${BASE_CONTENT_SECURITY_POLICY}; frame-ancestors 'self' https://portal.example.com`
      );
      expect(headers['Strict-Transport-Security']).toContain('max-age=63072000');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
    });

    it('fails closed to DENY when ALLOW_EMBEDDED_IFRAME=true is missing or has invalid ALLOWED_FRAME_ANCESTORS', () => {
      const missingAncestors = resolveFramingPolicy({
        env: { ALLOW_EMBEDDED_IFRAME: 'true' },
      });
      expect(missingAncestors).toMatchObject({
        mode: 'deny',
        xFrameOptions: 'DENY',
        frameAncestorsDirective: "frame-ancestors 'none'",
        reason: 'missing_allowed_ancestors',
      });

      const invalidAncestors = resolveFramingPolicy({
        env: {
          ALLOW_EMBEDDED_IFRAME: 'true',
          ALLOWED_FRAME_ANCESTORS: 'https://portal.example.com, http://insecure.example.com',
        },
      });
      expect(invalidAncestors).toMatchObject({
        mode: 'deny',
        xFrameOptions: 'DENY',
        frameAncestorsDirective: "frame-ancestors 'none'",
        reason: 'invalid_allowed_ancestors',
      });
    });

    it('permits HTTPS preview framing on AI Studio preview runtimes unless narrowed or invalidated', () => {
      const previewDefault = resolveFramingPolicy({ isAiStudioPreview: true, env: {} });
      expect(previewDefault).toMatchObject({
        mode: 'preview-https',
        xFrameOptions: null,
        frameAncestorsDirective: "frame-ancestors 'self' https:",
      });

      const previewNarrowed = resolveFramingPolicy({
        isAiStudioPreview: true,
        env: { ALLOWED_FRAME_ANCESTORS: 'https://aistudio.google.com' },
      });
      expect(previewNarrowed).toMatchObject({
        mode: 'allowlist',
        xFrameOptions: null,
        frameAncestorsDirective: "frame-ancestors 'self' https://aistudio.google.com",
      });

      const previewInvalid = resolveFramingPolicy({
        isAiStudioPreview: true,
        env: { ALLOWED_FRAME_ANCESTORS: '*' },
      });
      expect(previewInvalid.mode).toBe('deny');
    });

    it('omits HSTS when isHttps is false', () => {
      const headers = toHeaderMap(buildProductionSecurityHeaders({ isHttps: false, env: {} }));
      expect(headers['Strict-Transport-Security']).toBeUndefined();
      expect(headers['X-Frame-Options']).toBe('DENY');
    });
  });

  describe('vercel.ts buildVercelConfig', () => {
    it('denies framing by default and preserves API no-store headers and rewrites', () => {
      const cfg = buildVercelConfig({});
      expect(cfg.framework).toBe('vite');
      expect(cfg.buildCommand).toBe('npm run build');
      expect(cfg.outputDirectory).toBe('dist');

      const rootRule = cfg.headers?.find((rule) => rule.source === '/(.*)');
      const apiRule = cfg.headers?.find((rule) => rule.source === '/api/(.*)');
      expect(rootRule).toBeDefined();
      expect(apiRule).toBeDefined();

      const rootHeaders = toHeaderMap(rootRule!.headers);
      expect(rootHeaders['X-Frame-Options']).toBe('DENY');
      expect(rootHeaders['Content-Security-Policy']).toBe(
        `${BASE_CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`
      );
      expect(rootHeaders['Strict-Transport-Security']).toBe(
        'max-age=63072000; includeSubDomains'
      );

      const apiHeaders = toHeaderMap(apiRule!.headers);
      expect(apiHeaders['Cache-Control']).toBe('no-store, private');
      expect(apiHeaders['Pragma']).toBe('no-cache');

      expect(cfg.rewrites).toEqual([
        { source: '/api/session', destination: '/api/proxy?__route=session' },
        { source: '/api/health', destination: '/api/proxy?__route=health' },
        { source: '/api/provider/(.*)', destination: '/api/proxy?__proxy_path=$1' },
        { source: '/api/ld/(.*)', destination: '/api/proxy?__proxy_path=$1' },
        { source: '/((?!api/).*)', destination: '/index.html' },
      ]);
    });

    it('allows only explicitly trusted framing origins on Vercel when ALLOW_EMBEDDED_IFRAME=true and ALLOWED_FRAME_ANCESTORS is valid', () => {
      const cfg = buildVercelConfig({
        ALLOW_EMBEDDED_IFRAME: 'true',
        ALLOWED_FRAME_ANCESTORS: 'https://embed.acme.io, https://staging.acme.io',
      });
      const rootRule = cfg.headers?.find((rule) => rule.source === '/(.*)');
      const rootHeaders = toHeaderMap(rootRule!.headers);

      expect(rootHeaders['X-Frame-Options']).toBeUndefined();
      expect(rootHeaders['Content-Security-Policy']).toBe(
        `${BASE_CONTENT_SECURITY_POLICY}; frame-ancestors 'self' https://embed.acme.io https://staging.acme.io`
      );
    });

    it('keeps framing denied on Vercel if ALLOW_EMBEDDED_IFRAME=true lacks valid ALLOWED_FRAME_ANCESTORS', () => {
      const missingCfg = buildVercelConfig({ ALLOW_EMBEDDED_IFRAME: 'true' });
      const missingHeaders = toHeaderMap(
        missingCfg.headers!.find((rule) => rule.source === '/(.*)')!.headers
      );
      expect(missingHeaders['X-Frame-Options']).toBe('DENY');
      expect(missingHeaders['Content-Security-Policy']).toContain("frame-ancestors 'none'");

      const invalidCfg = buildVercelConfig({
        ALLOW_EMBEDDED_IFRAME: 'true',
        ALLOWED_FRAME_ANCESTORS: '*',
      });
      const invalidHeaders = toHeaderMap(
        invalidCfg.headers!.find((rule) => rule.source === '/(.*)')!.headers
      );
      expect(invalidHeaders['X-Frame-Options']).toBe('DENY');
      expect(invalidHeaders['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    });
  });
});
