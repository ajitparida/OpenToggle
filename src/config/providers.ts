import type {
  ApiRegion,
  AuthHeaderName,
  AuthScheme,
  ProviderConnectionConfig,
  ProviderId,
  ProviderPreset,
} from '../types/featureFlags';

export const DEFAULT_PROVIDER_ID: ProviderId = 'rest-v2';

function resolveHttpsUrl(candidate: string | undefined, fallback: string): string {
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

const REST_V2_US_URL = resolveHttpsUrl(
  import.meta.env.VITE_FLAG_API_US_URL,
  'https://app.launchdarkly.com'
);
const REST_V2_EU_URL = resolveHttpsUrl(
  import.meta.env.VITE_FLAG_API_EU_URL,
  'https://app.eu.launchdarkly.com'
);

export const AUTH_HEADER_OPTIONS: AuthHeaderName[] = [
  'Authorization',
  'X-API-Key',
  'Api-Key',
  'X-Auth-Token',
];

export const AUTH_SCHEME_OPTIONS: { value: AuthScheme; label: string; hint: string }[] = [
  { value: 'raw', label: 'Raw Token', hint: 'Header: <token>' },
  { value: 'Bearer', label: 'Bearer', hint: 'Header: Bearer <token>' },
  { value: 'Token', label: 'Token', hint: 'Header: Token <token>' },
  { value: 'Api-Key', label: 'Api-Key', hint: 'Header: Api-Key <token>' },
];

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'rest-v2',
    name: 'LaunchDarkly',
    shortName: 'LaunchDarkly',
    description:
      'Default provider — Full LaunchDarkly REST API v2 support with semantic patch targeting, segments, contexts, audit logs & US/EU regions.',
    supportLevel: 'full',
    supportsRegions: true,
    defaultBaseUrl: REST_V2_US_URL,
    euBaseUrl: REST_V2_EU_URL,
    defaultPathPrefix: '/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'raw',
    defaultApiVersionHeader: 'LD-API-Version',
    defaultApiVersionValue: '20240415',
    tokenPlaceholder: 'api-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    tokenHelpText:
      'Generate a Personal or Service Access Token under Account Settings → Authorization in LaunchDarkly.',
    docsHint: 'LaunchDarkly REST API v2 (full support)',
  },
  {
    id: 'flagsmith',
    name: 'Flagsmith',
    shortName: 'Flagsmith',
    description: 'Experimental connection preset for Flagsmith Cloud or self-hosted instances.',
    supportLevel: 'experimental',
    compatibilityNote:
      'Experimental preset: OpenToggle flag CRUD, targeting rules, and semantic patches use LaunchDarkly REST API v2 paths and schemas. Flagsmith requires a LaunchDarkly REST v2-compatible adapter/gateway for full console operations.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.flagsmith.com',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Token',
    tokenPlaceholder: 'ser.xxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Use an Organisation API Key from Flagsmith Account Settings → API Keys.',
    docsHint: 'Flagsmith REST API v1 (experimental preset)',
  },
  {
    id: 'unleash',
    name: 'Unleash',
    shortName: 'Unleash',
    description: 'Experimental connection preset for Unleash Enterprise, Cloud, or self-hosted Admin API.',
    supportLevel: 'experimental',
    compatibilityNote:
      'Experimental preset: OpenToggle flag CRUD, targeting rules, and semantic patches use LaunchDarkly REST API v2 paths and schemas. Unleash requires a LaunchDarkly REST v2-compatible adapter/gateway for full console operations.',
    supportsRegions: false,
    defaultBaseUrl: 'https://app.unleash-hosted.com',
    defaultPathPrefix: '/api/admin',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'raw',
    tokenPlaceholder: '*:*.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Create an Admin API Token under Admin Settings → API Access in your Unleash instance.',
    docsHint: 'Unleash Admin API (experimental preset)',
  },
  {
    id: 'growthbook',
    name: 'GrowthBook',
    shortName: 'GrowthBook',
    description: 'Experimental connection preset for GrowthBook Cloud or self-hosted REST API.',
    supportLevel: 'experimental',
    compatibilityNote:
      'Experimental preset: OpenToggle flag CRUD, targeting rules, and semantic patches use LaunchDarkly REST API v2 paths and schemas. GrowthBook requires a LaunchDarkly REST v2-compatible adapter/gateway for full console operations.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.growthbook.io',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'secret_admin_xxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Generate a Secret API Key with Admin or Read/Write role in GrowthBook Settings → API Keys.',
    docsHint: 'GrowthBook REST API v1 (experimental preset)',
  },
  {
    id: 'split',
    name: 'Split / Harness FME',
    shortName: 'Split',
    description: 'Experimental connection preset for Split / Harness FME Admin API.',
    supportLevel: 'experimental',
    compatibilityNote:
      'Experimental preset: OpenToggle flag CRUD, targeting rules, and semantic patches use LaunchDarkly REST API v2 paths and schemas. Split / Harness FME requires a LaunchDarkly REST v2-compatible adapter/gateway for full console operations.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.split.io',
    defaultPathPrefix: '/internal/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Create an Admin API Key under Admin Settings → API Keys in Split / Harness FME.',
    docsHint: 'Split Admin REST API v2 (experimental preset)',
  },
  {
    id: 'custom',
    name: 'Custom Provider',
    shortName: 'Custom',
    description:
      'Connect to any LaunchDarkly REST API v2-compatible HTTPS endpoint or gateway with custom auth headers.',
    supportLevel: 'full',
    supportsRegions: false,
    defaultBaseUrl: '',
    defaultPathPrefix: '/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'Enter your provider API key or bearer token',
    tokenHelpText: 'Provide your HTTPS API base URL, path prefix, authentication header/scheme, and API key.',
    docsHint: 'LaunchDarkly REST API v2-compatible HTTPS gateway',
  },
];

export function getProviderPreset(providerId: ProviderId): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === providerId) || PROVIDER_PRESETS[0];
}

export function buildDefaultProviderConfig(
  providerId: ProviderId = 'rest-v2',
  region: ApiRegion = 'us'
): ProviderConnectionConfig {
  const preset = getProviderPreset(providerId);
  const resolvedRegion: ApiRegion = preset.supportsRegions
    ? region === 'eu'
      ? 'eu'
      : 'us'
    : 'custom';
  const apiBaseUrl =
    preset.supportsRegions && resolvedRegion === 'eu' && preset.euBaseUrl
      ? preset.euBaseUrl
      : preset.defaultBaseUrl;

  return {
    providerId: preset.id,
    providerName: preset.name,
    region: resolvedRegion,
    apiBaseUrl,
    apiPathPrefix: preset.defaultPathPrefix,
    authHeaderName: preset.defaultAuthHeaderName,
    authScheme: preset.defaultAuthScheme,
    apiVersionHeader: preset.defaultApiVersionHeader,
    apiVersionValue: preset.defaultApiVersionValue,
  };
}

export function getProviderDisplayHost(config?: Partial<ProviderConnectionConfig> | null): string {
  if (config?.apiBaseUrl) {
    try {
      return new URL(config.apiBaseUrl).host;
    } catch {
      return config.apiBaseUrl;
    }
  }
  const fallback = buildDefaultProviderConfig(config?.providerId || 'rest-v2', config?.region || 'us');
  try {
    return new URL(fallback.apiBaseUrl).host;
  } catch {
    return 'api.provider.local';
  }
}
