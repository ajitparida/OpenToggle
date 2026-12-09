// @vitest-environment node
import dns from 'node:dns/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildDefaultServerProviderConfig,
  buildProviderAuthHeaders,
  formatUpstreamNonJsonError,
  getServerProviderPreset,
  isHtmlResponseBody,
  isPrivateOrReservedIp,
  normalizePathPrefix,
  readResponseTextWithLimit,
  UPSTREAM_RESPONSE_TOO_LARGE_ERROR,
  validateProviderBaseUrlSync,
  validateProviderConfigInput,
  verifyPublicProviderHost,
} from '../../api/_lib/providers';

describe('api/_lib/providers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('presets and default configs', () => {
    it('returns matching presets and falls back to rest-v2 for unknown ids', () => {
      expect(getServerProviderPreset('flagsmith').name).toBe('Flagsmith');
      expect(getServerProviderPreset('unleash').defaultPathPrefix).toBe('/api/admin');
      expect(getServerProviderPreset('unknown' as never).id).toBe('rest-v2');
    });

    it('builds default configs for US, EU, and non-regional providers', () => {
      const us = buildDefaultServerProviderConfig('rest-v2', 'us');
      expect(us.region).toBe('us');
      expect(us.apiBaseUrl).toContain('launchdarkly.com');

      const eu = buildDefaultServerProviderConfig('rest-v2', 'eu');
      expect(eu.region).toBe('eu');
      expect(eu.apiBaseUrl).toContain('eu.launchdarkly.com');

      const gb = buildDefaultServerProviderConfig('growthbook', 'eu');
      expect(gb.region).toBe('custom');
      expect(gb.authScheme).toBe('Bearer');
    });
  });

  describe('isPrivateOrReservedIp', () => {
    it('blocks all private, loopback, metadata, documentation, and invalid IPv4 ranges', () => {
      const blockedV4 = [
        '0.0.0.1',
        '10.0.0.1',
        '100.64.0.1',
        '127.0.0.1',
        '169.254.169.254',
        '172.16.0.1',
        '192.0.0.1',
        '192.0.2.1',
        '192.88.99.1',
        '192.168.1.1',
        '198.18.0.1',
        '198.51.100.1',
        '203.0.113.1',
        '224.0.0.1',
        '255.255.255.255',
        'not-an-ip',
      ];
      for (const ip of blockedV4) {
        expect(isPrivateOrReservedIp(ip), `expected ${ip} blocked`).toBe(true);
      }
      expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    });

    it('blocks canonical IPv6 private, mapped, NAT64, 6to4, Teredo, ULA, link-local, multicast, and zone-scoped addresses', () => {
      const blockedV6 = [
        '::',
        '::1',
        '0:0:0:0:0:0:0:1',
        '::ffff:169.254.169.254',
        '::ffff:a9fe:a9fe',
        '::ffff:127.0.0.1',
        '::127.0.0.1',
        '::ffff:0:1.1.1.1',
        '64:ff9b::169.254.169.254',
        '64:ff9b:1::1',
        '100::1',
        '2001::1',
        '2001:2::1',
        '2001:db8::1',
        '2002:a9fe:a9fe::1',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%eth0',
        'fec0::1',
        'ff02::1',
      ];
      for (const ip of blockedV6) {
        expect(isPrivateOrReservedIp(ip), `expected ${ip} blocked`).toBe(true);
      }
      // Public IPv6 and public IPv4-mapped IPv6
      expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
      expect(isPrivateOrReservedIp('::ffff:1.1.1.1')).toBe(false);
    });
  });

  describe('validateProviderBaseUrlSync', () => {
    it('accepts clean HTTPS public origins on port 443 or 8443', () => {
      expect(validateProviderBaseUrlSync('https://api.example.com')).toEqual({
        ok: true,
        origin: 'https://api.example.com',
        hostname: 'api.example.com',
      });
      expect(validateProviderBaseUrlSync('https://api.example.com:8443')).toEqual({
        ok: true,
        origin: 'https://api.example.com:8443',
        hostname: 'api.example.com',
      });
    });

    it('rejects empty, invalid, HTTP, credentialed, query/hash, non-standard port, local, and raw IP URLs', () => {
      const invalidCases = [
        '',
        null,
        'https://bad host.com',
        'not a url',
        'http://api.example.com',
        'https://user:pass@api.example.com',
        'https://api.example.com?foo=bar',
        'https://api.example.com#frag',
        'https://api.example.com:9000',
        'https://localhost',
        'https://service.internal',
        'https://host.local',
        'https://127.0.0.1',
        'https://[::1]',
        'https://intranet',
        'https://bad_underscore.example.com',
      ];
      for (const candidate of invalidCases) {
        expect(validateProviderBaseUrlSync(candidate).ok, `expected invalid: ${String(candidate)}`).toBe(false);
      }
    });
  });

  describe('verifyPublicProviderHost', () => {
    it('allows hosts resolving strictly to public IPs', async () => {
      vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '1.1.1.1', family: 4 }] as never);
      expect(await verifyPublicProviderHost('api.example.com')).toEqual({ ok: true });
    });

    it('blocks hosts that are blocked hostnames, resolve to private IPs, return empty, or fail DNS', async () => {
      expect((await verifyPublicProviderHost('localhost')).ok).toBe(false);

      vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 }] as never);
      expect((await verifyPublicProviderHost('rebind.example.com')).ok).toBe(false);

      vi.spyOn(dns, 'lookup').mockResolvedValueOnce([] as never);
      expect((await verifyPublicProviderHost('empty.example.com')).ok).toBe(false);

      vi.spyOn(dns, 'lookup').mockRejectedValueOnce(new Error('ENOTFOUND'));
      expect((await verifyPublicProviderHost('missing.example.com')).ok).toBe(false);
    });
  });

  describe('normalizePathPrefix & validateProviderConfigInput', () => {
    it('normalizes valid prefixes and rejects unsafe prefixes', () => {
      expect(normalizePathPrefix(undefined, '/api/v2')).toEqual({ ok: true, prefix: '/api/v2' });
      expect(normalizePathPrefix('/', '/api/v2')).toEqual({ ok: true, prefix: '' });
      expect(normalizePathPrefix('api/v1/', '/api/v2')).toEqual({ ok: true, prefix: '/api/v1' });
      expect(normalizePathPrefix(123, '/api/v2').ok).toBe(false);
      expect(normalizePathPrefix('/api/../secret', '/api/v2').ok).toBe(false);
      expect(normalizePathPrefix('/a/b/c/d/e', '/api/v2').ok).toBe(false);
    });

    it('validates provider config inputs including launchdarkly alias, EU region, and version headers', () => {
      const ldEu = validateProviderConfigInput({
        providerId: 'launchdarkly',
        region: 'eu',
      });
      expect(ldEu.ok).toBe(true);
      if (ldEu.ok) {
        expect(ldEu.config.providerId).toBe('rest-v2');
        expect(ldEu.config.region).toBe('eu');
      }

      const custom = validateProviderConfigInput({
        providerId: 'custom',
        providerName: 'My Custom Flags',
        apiBaseUrl: 'https://flags.acme.io',
        apiPathPrefix: '/v1',
        authHeaderName: 'X-API-Key',
        authScheme: 'Api-Key',
        apiVersionHeader: 'X-Flags-Version',
        apiVersionValue: '2025-01',
      });
      expect(custom.ok).toBe(true);
      if (custom.ok) {
        expect(custom.config.authHeaderName).toBe('X-API-Key');
        expect(custom.config.apiVersionHeader).toBe('X-Flags-Version');
      }

      expect(validateProviderConfigInput({ providerId: 'rest-v2', region: 'mars' }).ok).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'custom',
          apiBaseUrl: 'http://insecure.example.com',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiPathPrefix: '/bad//prefix',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiPathPrefix: '/api/./v2',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiVersionHeader: 'Authorization',
          apiVersionValue: '1',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiVersionHeader: 'X-API-Key',
          apiVersionValue: '1',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiVersionHeader: 'X-Forwarded-Proto',
          apiVersionValue: 'https',
        }).ok
      ).toBe(false);
      expect(
        validateProviderConfigInput({
          providerId: 'rest-v2',
          apiVersionHeader: 'X-Custom-Ver',
          apiVersionValue: 'bad value!!',
        }).ok
      ).toBe(false);
    });
  });

  describe('auth headers, HTML error formatting, and response size limit', () => {
    it('builds auth headers for raw, bearer, and beta version requests', () => {
      const ld = buildDefaultServerProviderConfig('rest-v2', 'us');
      expect(buildProviderAuthHeaders(ld, ' api-secret ', { betaVersion: true })).toMatchObject({
        Authorization: 'api-secret',
        'LD-API-Version': 'beta',
      });

      const gb = buildDefaultServerProviderConfig('growthbook', 'us');
      expect(buildProviderAuthHeaders(gb, 'gb-token')).toMatchObject({
        Authorization: 'Bearer gb-token',
      });
    });

    it('detects HTML bodies and formats non-JSON upstream errors across status codes', () => {
      expect(isHtmlResponseBody('text/html; charset=utf-8', 'hello')).toBe(true);
      expect(isHtmlResponseBody('text/plain', '<!DOCTYPE html><html></html>')).toBe(true);
      expect(isHtmlResponseBody('application/json', '{"ok":true}')).toBe(false);

      expect(formatUpstreamNonJsonError(401, 'LD', 'GET').code).toBe('unauthorized');
      expect(formatUpstreamNonJsonError(403, 'LD', 'PATCH').code).toBe('forbidden');
      expect(formatUpstreamNonJsonError(404, 'LD', 'GET').code).toBe('not_found');
      expect(formatUpstreamNonJsonError(429, 'LD', 'GET').code).toBe('rate_limited');
      expect(formatUpstreamNonJsonError(503, 'LD', 'GET').code).toBe('upstream_unavailable');
      expect(formatUpstreamNonJsonError(418, 'LD', 'GET').code).toBe('upstream_error');
    });

    it('enforces response byte ceiling via Content-Length, streamed chunks, and null body', async () => {
      const headerTooBig = new Response('short', { headers: { 'content-length': '5000' } });
      await expect(readResponseTextWithLimit(headerTooBig, 100)).rejects.toThrow(
        UPSTREAM_RESPONSE_TOO_LARGE_ERROR
      );

      const streamTooBig = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(60).fill(97));
            controller.enqueue(new Uint8Array(60).fill(98));
            controller.close();
          },
        })
      );
      await expect(readResponseTextWithLimit(streamTooBig, 100)).rejects.toThrow(
        UPSTREAM_RESPONSE_TOO_LARGE_ERROR
      );

      const okRes = new Response('{"status":"ok"}');
      expect(await readResponseTextWithLimit(okRes, 100)).toBe('{"status":"ok"}');

      const fakeNullBodyRes = {
        headers: new Headers(),
        body: null,
        text: async () => 'x'.repeat(200),
      } as unknown as Response;
      await expect(readResponseTextWithLimit(fakeNullBodyRes, 50)).rejects.toThrow(
        UPSTREAM_RESPONSE_TOO_LARGE_ERROR
      );
    });
  });
});
