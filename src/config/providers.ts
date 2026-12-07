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
      'Default provider — LaunchDarkly REST API v2 with semantic patch targeting & US/EU region support.',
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
    docsHint: 'LaunchDarkly REST API v2 (default)',
  },
  {
    id: 'flagsmith',
    name: 'Flagsmith',
    shortName: 'Flagsmith',
    description: 'Connect to Flagsmith Cloud or a self-hosted Flagsmith API instance.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.flagsmith.com',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Token',
    tokenPlaceholder: 'ser.xxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Use an Organisation API Key from Flagsmith Account Settings → API Keys.',
    docsHint: 'Flagsmith REST API v1',
  },
  {
    id: 'unleash',
    name: 'Unleash',
    shortName: 'Unleash',
    description: 'Connect to Unleash Enterprise, Unleash Cloud, or self-hosted Unleash Admin API.',
    supportsRegions: false,
    defaultBaseUrl: 'https://app.unleash-hosted.com',
    defaultPathPrefix: '/api/admin',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'raw',
    tokenPlaceholder: '*:*.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Create an Admin API Token under Admin Settings → API Access in your Unleash instance.',
    docsHint: 'Unleash Admin API',
  },
  {
    id: 'growthbook',
    name: 'GrowthBook',
    shortName: 'GrowthBook',
    description: 'Connect to GrowthBook Cloud or self-hosted GrowthBook REST API.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.growthbook.io',
    defaultPathPrefix: '/api/v1',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'secret_admin_xxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Generate a Secret API Key with Admin or Read/Write role in GrowthBook Settings → API Keys.',
    docsHint: 'GrowthBook REST API v1',
  },
  {
    id: 'split',
    name: 'Split / Harness FME',
    shortName: 'Split',
    description: 'Connect to Split / Harness Feature Management & Experimentation Admin API.',
    supportsRegions: false,
    defaultBaseUrl: 'https://api.split.io',
    defaultPathPrefix: '/internal/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpText: 'Create an Admin API Key under Admin Settings → API Keys in Split / Harness FME.',
    docsHint: 'Split Admin REST API v2',
  },
  {
    id: 'custom',
    name: 'Custom Provider',
    shortName: 'Custom',
    description: 'Point to any HTTPS feature flag REST API with custom headers and authentication scheme.',
    supportsRegions: false,
    defaultBaseUrl: '',
    defaultPathPrefix: '/api/v2',
    defaultAuthHeaderName: 'Authorization',
    defaultAuthScheme: 'Bearer',
    tokenPlaceholder: 'Enter your provider API key or bearer token',
    tokenHelpText: 'Provide your HTTPS API base URL, path prefix, authentication header/scheme, and API key.',
    docsHint: 'Any HTTPS REST API implementing feature flag endpoints',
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
