import { describe, expect, it } from 'vitest';
import {
  AUTH_HEADER_OPTIONS,
  AUTH_SCHEME_OPTIONS,
  DEFAULT_PROVIDER_ID,
  PROVIDER_PRESETS,
  buildDefaultProviderConfig,
  getProviderDisplayHost,
  getProviderPreset,
} from '../../src/config/providers';

describe('src/config/providers', () => {
  it('exposes LaunchDarkly rest-v2 as default provider preset', () => {
    expect(DEFAULT_PROVIDER_ID).toBe('rest-v2');
    expect(PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(6);
    expect(AUTH_HEADER_OPTIONS).toContain('Authorization');
    expect(AUTH_SCHEME_OPTIONS.map((o) => o.value)).toEqual(['raw', 'Bearer', 'Token', 'Api-Key']);
  });

  it('retrieves known presets and falls back to rest-v2 for unknown ids', () => {
    expect(getProviderPreset('flagsmith').name).toBe('Flagsmith');
    expect(getProviderPreset('unleash').defaultPathPrefix).toBe('/api/admin');
    expect(getProviderPreset('growthbook').defaultAuthScheme).toBe('Bearer');
    expect(getProviderPreset('split').defaultBaseUrl).toBe('https://api.split.io');
    expect(getProviderPreset('custom').defaultBaseUrl).toBe('');
    expect(getProviderPreset('unknown-id' as never).id).toBe('rest-v2');
  });

  it('builds default provider configs for US, EU, and non-regional providers', () => {
    const usCfg = buildDefaultProviderConfig('rest-v2', 'us');
    expect(usCfg.region).toBe('us');
    expect(usCfg.apiBaseUrl).toBe('https://app.launchdarkly.com');
    expect(usCfg.apiVersionHeader).toBe('LD-API-Version');

    const euCfg = buildDefaultProviderConfig('rest-v2', 'eu');
    expect(euCfg.region).toBe('eu');
    expect(euCfg.apiBaseUrl).toBe('https://app.eu.launchdarkly.com');

    const fsCfg = buildDefaultProviderConfig('flagsmith', 'eu');
    expect(fsCfg.region).toBe('custom');
    expect(fsCfg.apiBaseUrl).toBe('https://api.flagsmith.com');
    expect(fsCfg.authScheme).toBe('Token');

    const defaultCfg = buildDefaultProviderConfig();
    expect(defaultCfg.providerId).toBe('rest-v2');
    expect(defaultCfg.region).toBe('us');
  });

  it('formats display host from valid URL, invalid URL, and fallback preset', () => {
    expect(getProviderDisplayHost({ apiBaseUrl: 'https://flags.internal.acme.com/v2' })).toBe(
      'flags.internal.acme.com'
    );
    expect(getProviderDisplayHost({ apiBaseUrl: 'not-a-valid-url' })).toBe('not-a-valid-url');
    expect(getProviderDisplayHost({ providerId: 'rest-v2', region: 'eu' })).toBe(
      'app.eu.launchdarkly.com'
    );
    expect(getProviderDisplayHost({ providerId: 'custom' })).toBe('api.provider.local');
    expect(getProviderDisplayHost(null)).toBe('app.launchdarkly.com');
  });

  it('resolves valid HTTPS env overrides and ignores invalid/non-HTTPS env values', async () => {
    const { vi } = await import('vitest');
    vi.stubEnv('VITE_FLAG_API_US_URL', 'https://custom-us.flags.example.com/extra');
    vi.stubEnv('VITE_FLAG_API_EU_URL', 'http://insecure.example.com');
    vi.resetModules();

    const mod1 = await import('../../src/config/providers');
    expect(mod1.buildDefaultProviderConfig('rest-v2', 'us').apiBaseUrl).toBe(
      'https://custom-us.flags.example.com'
    );
    expect(mod1.buildDefaultProviderConfig('rest-v2', 'eu').apiBaseUrl).toBe(
      'https://app.eu.launchdarkly.com'
    );

    vi.stubEnv('VITE_FLAG_API_US_URL', 'not a url');
    vi.resetModules();
    const mod2 = await import('../../src/config/providers');
    expect(mod2.buildDefaultProviderConfig('rest-v2', 'us').apiBaseUrl).toBe(
      'https://app.launchdarkly.com'
    );

    vi.unstubAllEnvs();
    vi.resetModules();
  });
});
