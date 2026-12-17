import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  X,
  Zap,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  AUTH_HEADER_OPTIONS,
  AUTH_SCHEME_OPTIONS,
  DEFAULT_PROVIDER_ID,
  PROVIDER_PRESETS,
  buildDefaultProviderConfig,
  getProviderDisplayHost,
  getProviderPreset,
} from '../config/providers';
import { useWorkspace } from '../context/WorkspaceContext';
import type {
  ApiRegion,
  AuthHeaderName,
  AuthScheme,
  ExtendDurationDays,
  ProviderConnectionConfig,
  ProviderId,
  SessionDurationDays,
} from '../types/featureFlags';
import { copyTextToClipboard } from '../utils/clipboard';
import { formatExactTimestamp, maskSecret, normalizeHexColor } from '../utils/formatters';
import { useSafeTimeout } from '../utils/useSafeTimeout';

type SdkLang = 'react' | 'node' | 'js' | 'rest';

const DURATION_OPTIONS: { days: SessionDurationDays; label: string; hint: string }[] = [
  { days: 0, label: 'Session only', hint: '12h server cap' },
  { days: 1, label: '1 day', hint: 'Default · 24h' },
  { days: 7, label: '7 days', hint: '1 week' },
  { days: 30, label: '30 days', hint: 'Max lifetime' },
];

function formatHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function ConnectionModal() {
  const {
    mode,
    region,
    providerConfig,
    sessionExpiresAt,
    sessionMaxExpiresAt,
    sessionRememberDays,
    persistentSecretConfigured,
    callerIdentity,
    rateLimit,
    activeProject,
    activeEnvironment,
    connectionModalOpen,
    connectionModalTab,
    setConnectionModalOpen,
    connectLiveApi,
    extendLiveSession,
    disconnectToSandbox,
    resetSandbox,
    pushToast,
  } = useWorkspace();

  const [activeTab, setActiveTab] = useState<'api' | 'sdk'>(connectionModalTab);
  const [tokenInput, setTokenInput] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState<ProviderId>(providerConfig.providerId);
  const [providerNameInput, setProviderNameInput] = useState<string>(
    providerConfig.providerName || ''
  );
  const [selectedRegion, setSelectedRegion] = useState<ApiRegion>(providerConfig.region || region);
  const [apiBaseUrlInput, setApiBaseUrlInput] = useState<string>(providerConfig.apiBaseUrl);
  const [apiPathPrefixInput, setApiPathPrefixInput] = useState<string>(
    providerConfig.apiPathPrefix || ''
  );
  const [authHeaderName, setAuthHeaderName] = useState<AuthHeaderName>(providerConfig.authHeaderName);
  const [authScheme, setAuthScheme] = useState<AuthScheme>(providerConfig.authScheme);
  const [apiVersionHeader, setApiVersionHeader] = useState<string>(
    providerConfig.apiVersionHeader || ''
  );
  const [apiVersionValue, setApiVersionValue] = useState<string>(
    providerConfig.apiVersionValue || ''
  );
  const [showAdvanced, setShowAdvanced] = useState<boolean>(providerConfig.providerId === 'custom');
  const [rememberDays, setRememberDays] = useState<SessionDurationDays>(sessionRememberDays);
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [extendingDays, setExtendingDays] = useState<ExtendDurationDays | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quickFillApplied, setQuickFillApplied] = useState<'us' | 'eu' | null>(null);
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);

  // SDK tab states
  const [selectedEnvKey, setSelectedEnvKey] = useState<string>('');
  const [sdkLang, setSdkLang] = useState<SdkLang>('react');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { schedule: scheduleFocus } = useSafeTimeout();
  const { schedule: scheduleCopyReset } = useSafeTimeout();

  useEffect(() => {
    if (connectionModalOpen && !wasOpenRef.current) {
      setActiveTab(connectionModalTab);
      setSelectedProviderId(providerConfig.providerId);
      setProviderNameInput(providerConfig.providerName || '');
      setSelectedRegion(providerConfig.region || region);
      setApiBaseUrlInput(providerConfig.apiBaseUrl);
      setApiPathPrefixInput(providerConfig.apiPathPrefix || '');
      setAuthHeaderName(providerConfig.authHeaderName);
      setAuthScheme(providerConfig.authScheme);
      setApiVersionHeader(providerConfig.apiVersionHeader || '');
      setApiVersionValue(providerConfig.apiVersionValue || '');
      setShowAdvanced(providerConfig.providerId === 'custom');
      setRememberDays(sessionRememberDays);
      setSelectedEnvKey(activeEnvironment?.key || activeProject?.environments[0]?.key || '');
      setErrorMsg(null);
      setQuickFillApplied(null);
    }
    wasOpenRef.current = connectionModalOpen;
  }, [
    connectionModalOpen,
    connectionModalTab,
    providerConfig,
    region,
    sessionRememberDays,
    activeEnvironment,
    activeProject,
  ]);

  useEffect(() => {
    if (!connectionModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !disconnecting) {
        e.preventDefault();
        setConnectionModalOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [connectionModalOpen, submitting, disconnecting, setConnectionModalOpen]);

  if (!connectionModalOpen) return null;

  const activePreset = getProviderPreset(selectedProviderId);

  const applyProviderPreset = (nextProviderId: ProviderId) => {
    const defaults = buildDefaultProviderConfig(nextProviderId, 'us');
    setSelectedProviderId(defaults.providerId);
    setProviderNameInput(defaults.providerName || '');
    setSelectedRegion(defaults.region);
    setApiBaseUrlInput(defaults.apiBaseUrl);
    setApiPathPrefixInput(defaults.apiPathPrefix || '');
    setAuthHeaderName(defaults.authHeaderName);
    setAuthScheme(defaults.authScheme);
    setApiVersionHeader(defaults.apiVersionHeader || '');
    setApiVersionValue(defaults.apiVersionValue || '');
    setShowAdvanced(nextProviderId === 'custom');
    setQuickFillApplied(null);
    setErrorMsg(null);
  };

  const applyRegionSelection = (nextRegion: 'us' | 'eu') => {
    setSelectedRegion(nextRegion);
    if (activePreset.supportsRegions) {
      const nextUrl =
        nextRegion === 'eu' && activePreset.euBaseUrl
          ? activePreset.euBaseUrl
          : activePreset.defaultBaseUrl;
      setApiBaseUrlInput(nextUrl);
    }
  };

  const handleQuickFillLaunchDarkly = (targetRegion: 'us' | 'eu' = 'us') => {
    const defaults = buildDefaultProviderConfig(DEFAULT_PROVIDER_ID, targetRegion);
    setSelectedProviderId(defaults.providerId);
    setProviderNameInput(defaults.providerName || 'LaunchDarkly');
    setSelectedRegion(defaults.region);
    setApiBaseUrlInput(defaults.apiBaseUrl);
    setApiPathPrefixInput(defaults.apiPathPrefix || '/api/v2');
    setAuthHeaderName(defaults.authHeaderName);
    setAuthScheme(defaults.authScheme);
    setApiVersionHeader(defaults.apiVersionHeader || 'LD-API-Version');
    setApiVersionValue(defaults.apiVersionValue || '20240415');
    setShowAdvanced(false);
    setErrorMsg(null);
    setQuickFillApplied(targetRegion);
    scheduleFocus(() => {
      tokenInputRef.current?.focus();
      tokenInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 30);
  };

  const selectedEnv =
    activeProject?.environments.find((e) => e.key === selectedEnvKey) ||
    activeEnvironment ||
    activeProject?.environments[0] ||
    null;

  const handleCopy = (id: string, value: string, label: string) => {
    void copyTextToClipboard(value).then((ok) => {
      if (!ok) {
        pushToast({ type: 'error', title: 'Unable to copy to clipboard' });
        return;
      }
      setCopiedId(id);
      pushToast({ type: 'info', title: `${label} copied` });
      scheduleCopyReset(() => setCopiedId(null), 1500);
    });
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmedUrl = apiBaseUrlInput.trim().replace(/\/+$/, '');
    if (!trimmedUrl) {
      setErrorMsg('Please enter an HTTPS API Base URL for your flag provider.');
      return;
    }

    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'https:') {
        setErrorMsg('API Base URL must use HTTPS (https://).');
        return;
      }
    } catch {
      setErrorMsg('Please enter a valid HTTPS API Base URL (e.g., https://api.example.com).');
      return;
    }

    const normalizedPrefix = apiPathPrefixInput.trim()
      ? apiPathPrefixInput.trim().startsWith('/')
        ? apiPathPrefixInput.trim().replace(/\/+$/, '')
        : `/${apiPathPrefixInput.trim().replace(/\/+$/, '')}`
      : '';

    const nextProvider: ProviderConnectionConfig = {
      providerId: selectedProviderId,
      providerName: providerNameInput.trim() || activePreset.name,
      region: activePreset.supportsRegions ? selectedRegion : 'custom',
      apiBaseUrl: trimmedUrl,
      apiPathPrefix: normalizedPrefix,
      authHeaderName,
      authScheme,
      apiVersionHeader: apiVersionHeader.trim() || undefined,
      apiVersionValue: apiVersionValue.trim() || undefined,
    };

    setSubmitting(true);
    try {
      await connectLiveApi(tokenInput, nextProvider, rememberDays);
      setTokenInput('');
      setConnectionModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to authenticate with the flag provider.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      await disconnectToSandbox();
      setConnectionModalOpen(false);
    } finally {
      setDisconnecting(false);
    }
  };

  const handleQuickExtend = async (days: ExtendDurationDays) => {
    setErrorMsg(null);
    setExtendingDays(days);
    try {
      await extendLiveSession(days);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to extend session.');
    } finally {
      setExtendingDays(null);
    }
  };

  const sdkSnippet = (() => {
    const clientSideId = selectedEnv?._id || 'YOUR_CLIENT_SIDE_ID';
    const sdkKey = selectedEnv?.apiKey || 'YOUR_SDK_KEY';
    const baseUrl = providerConfig.apiBaseUrl || 'https://api.example.com';
    const prefix = providerConfig.apiPathPrefix || '/api/v2';
    const authPreview =
      providerConfig.authScheme === 'raw'
        ? 'YOUR_API_KEY'
        : `${providerConfig.authScheme} YOUR_API_KEY`;

    if (sdkLang === 'react') {
      return `import { OpenFeature, OpenFeatureProvider, useBooleanFlagValue } from '@openfeature/react-sdk';

// Register your provider adapter (e.g., ${providerConfig.providerName})
await OpenFeature.setProviderAndWait(
  createFlagProvider({ clientKey: '${clientSideId}' })
);

export function FeatureBanner() {
  const enabled = useBooleanFlagValue('your-flag-key', false);
  return enabled ? <NewExperience /> : <LegacyExperience />;
}`;
    }
    if (sdkLang === 'node') {
      return `import { OpenFeature } from '@openfeature/server-sdk';

// Initialize server provider (${providerConfig.providerName})
await OpenFeature.setProviderAndWait(
  createServerFlagProvider({ sdkKey: '${sdkKey}' })
);

const client = OpenFeature.getClient();
const enabled = await client.getBooleanValue('your-flag-key', false, {
  targetingKey: 'user-123',
  kind: 'user',
});`;
    }
    if (sdkLang === 'rest') {
      const versionHeaderLine =
        providerConfig.apiVersionHeader && providerConfig.apiVersionValue
          ? `\n  -H '${providerConfig.apiVersionHeader}: ${providerConfig.apiVersionValue}' \\`
          : '';
      return `curl -X GET '${baseUrl}${prefix}/flags/${activeProject?.key || 'default'}' \\
  -H '${providerConfig.authHeaderName}: ${authPreview}' \\${versionHeaderLine}
  -H 'Accept: application/json'`;
    }
    return `import { OpenFeature } from '@openfeature/web-sdk';

await OpenFeature.setContext({ targetingKey: 'user-123', kind: 'user' });
await OpenFeature.setProviderAndWait(
  createWebFlagProvider({ clientKey: '${clientSideId}' })
);

const client = OpenFeature.getClient();
const value = client.getBooleanValue('your-flag-key', false);`;
  })();

  const activeHostLabel = getProviderDisplayHost(providerConfig);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[1px] sm:p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connection-modal-title"
      onClick={() => setConnectionModalOpen(false)}
    >
      <div
        className="w-full sm:max-w-xl bg-white dark:bg-[#111827] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-3xl sm:rounded-xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col animate-sheet-up pb-safe sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-3 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>
        <div className="px-5 sm:px-6 pt-3.5 sm:pt-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="flex items-center justify-between pb-3">
            <div className="flex items-center gap-2.5">
              <KeyRound className="w-4 h-4 text-[#405BFF] dark:text-[#7B91FF]" />
              <h2
                id="connection-modal-title"
                className="font-display font-semibold text-base text-slate-900 dark:text-white"
              >
                Provider API & SDK Setup
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setConnectionModalOpen(false)}
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => setActiveTab('api')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors ${
                activeTab === 'api'
                  ? 'border-[#405BFF] text-[#405BFF] dark:text-[#8CA0FF]'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Provider API Connection
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sdk')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                activeTab === 'sdk'
                  ? 'border-[#405BFF] text-[#405BFF] dark:text-[#8CA0FF]'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Install SDK & Keys
            </button>
          </div>
        </div>

        {activeTab === 'api' ? (
          <div className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
            {/* Active Mode Summary */}
            <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 ${
                      mode === 'live'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[#405BFF] dark:text-[#7B91FF]'
                    }`}
                  />
                  <span className="truncate">
                    {mode === 'live'
                      ? `Connected to ${providerConfig.providerName} (${activeHostLabel})`
                      : 'Running in Interactive Sandbox Mode'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {mode === 'live'
                    ? callerIdentity?.email
                      ? `Authenticated as ${callerIdentity.firstName || ''} ${callerIdentity.lastName || ''} (${callerIdentity.email})`
                      : `Authenticated with ${callerIdentity?.tokenName || 'API Key'}`
                    : 'All flags, targeting rules, segments, contexts, and change history are interactive locally.'}
                </p>
                {mode === 'live' && (
                  <div className="space-y-1.5 pt-0.5">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>
                        {sessionExpiresAt
                          ? sessionRememberDays > 0
                            ? `Encrypted cookie active · Expires ${formatExactTimestamp(sessionExpiresAt)}`
                            : `Browser session cookie · Server cap ${formatExactTimestamp(sessionExpiresAt)}`
                          : 'Encrypted cookie active for this browser session'}
                      </span>
                    </p>
                    {sessionMaxExpiresAt && (
                      <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        7-day idle timeout · Hard re-auth cap {formatExactTimestamp(sessionMaxExpiresAt)}
                      </p>
                    )}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">Extend:</span>
                      {([1, 7, 30] as ExtendDurationDays[]).map((d) => (
                        <button
                          key={d}
                          type="button"
                          disabled={extendingDays !== null || disconnecting}
                          onClick={() => void handleQuickExtend(d)}
                          className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors"
                        >
                          {extendingDays === d ? '…' : `+${d}d`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {mode === 'live' && rateLimit?.routeRemaining !== undefined && (
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    Rate limit remaining: {rateLimit.routeRemaining} route / {rateLimit.globalRemaining ?? '—'} global
                  </p>
                )}
              </div>

              {mode === 'live' ? (
                <button
                  type="button"
                  disabled={disconnecting}
                  onClick={() => void handleDisconnect()}
                  className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-600 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {disconnecting ? 'Clearing…' : 'Disconnect & forget'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void resetSandbox();
                    setConnectionModalOpen(false);
                  }}
                  className="px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-600 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset data
                </button>
              )}
            </div>

            {!persistentSecretConfigured && (
              <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/40 text-[11.5px] text-amber-950 dark:text-amber-200 flex items-start gap-2.5">
                <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1.5 min-w-0">
                  <div className="font-semibold text-amber-950 dark:text-amber-100">
                    SESSION_SECRET is not set on this server
                  </div>
                  <p className="leading-snug">
                    Without a fixed <code className="font-mono font-semibold">SESSION_SECRET</code>{' '}
                    in your deployment environment variables, serverless cold starts or parallel
                    instances generate a new temporary key and expire your session within 1–2
                    minutes.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const bytes = new Uint8Array(32);
                      crypto.getRandomValues(bytes);
                      const secret = btoa(String.fromCharCode(...bytes))
                        .replace(/\+/g, '-')
                        .replace(/\//g, '_')
                        .replace(/=+$/, '');
                      handleCopy('session-secret', secret, 'Generated SESSION_SECRET');
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-amber-400/70 dark:border-amber-700 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 dark:hover:bg-amber-950/60 text-[11px] font-semibold transition-colors"
                  >
                    {copiedId === 'session-secret' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>Copy random 32-byte SESSION_SECRET</span>
                  </button>
                </div>
              </div>
            )}

            {/* Connect Live API Form */}
            <form onSubmit={handleConnect} className="space-y-4">
              {/* One-tap LaunchDarkly Quick Setup */}
              <div className="p-3 rounded-lg border border-[#405BFF]/25 bg-[#405BFF]/[0.04] dark:bg-[#405BFF]/10 flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-[#405BFF] dark:text-[#8CA0FF] shrink-0" />
                    <span>Have a LaunchDarkly token?</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                    {quickFillApplied
                      ? `LaunchDarkly (${quickFillApplied.toUpperCase()}) config filled — just paste your token below and click Connect.`
                      : 'Autofill all LaunchDarkly API settings in one tap, then paste your token.'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleQuickFillLaunchDarkly('us')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#405BFF] hover:bg-[#3249D6] text-white text-xs font-semibold transition-colors"
                  >
                    {quickFillApplied === 'us' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Zap className="w-3.5 h-3.5" />
                    )}
                    <span>Fill LD Config (US)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickFillLaunchDarkly('eu')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#405BFF]/40 bg-white dark:bg-slate-900 hover:bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF] text-xs font-semibold transition-colors"
                  >
                    {quickFillApplied === 'eu' && <Check className="w-3.5 h-3.5" />}
                    <span>EU</span>
                  </button>
                </div>
              </div>

              {/* Provider Preset Selector */}
              <div>
                <label
                  htmlFor="provider-preset-grid"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Flag Management Provider
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" id="provider-preset-grid">
                  {PROVIDER_PRESETS.map((preset) => {
                    const active = selectedProviderId === preset.id;
                    const isDefault = preset.id === DEFAULT_PROVIDER_ID;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyProviderPreset(preset.id)}
                        className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                          active
                            ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-semibold leading-tight truncate">
                            {preset.name}
                          </span>
                          {isDefault ? (
                            <span className="text-[9.5px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400 shrink-0">
                              Default
                            </span>
                          ) : preset.supportLevel === 'experimental' ? (
                            <span className="text-[9.5px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-400 shrink-0">
                              Experimental
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {preset.defaultBaseUrl ? formatHost(preset.defaultBaseUrl) : 'Custom HTTPS URL'}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {activePreset.description}
                </p>
                {activePreset.supportLevel === 'experimental' && activePreset.compatibilityNote && (
                  <div
                    role="note"
                    className="mt-2 p-2.5 rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/40 text-[11px] text-amber-950 dark:text-amber-200 flex items-start gap-2"
                  >
                    <Info className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span className="leading-snug">{activePreset.compatibilityNote}</span>
                  </div>
                )}
              </div>

              {/* Optional Region Selector for multi-region presets */}
              {activePreset.supportsRegions && (
                <div>
                  <label
                    htmlFor="provider-region-select"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Instance Region
                  </label>
                  <div className="grid grid-cols-2 gap-2" id="provider-region-select">
                    <button
                      type="button"
                      onClick={() => applyRegionSelection('us')}
                      className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                        selectedRegion === 'us'
                          ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div>Commercial US</div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {formatHost(activePreset.defaultBaseUrl)}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRegionSelection('eu')}
                      className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                        selectedRegion === 'eu'
                          ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div>European Union (EU)</div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {formatHost(activePreset.euBaseUrl || activePreset.defaultBaseUrl)}
                      </div>
                    </button>
                  </div>
                </div>
              )}

              {/* API Base URL */}
              <div>
                <label
                  htmlFor="provider-base-url"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  API Base URL (HTTPS)
                </label>
                <div className="relative">
                  <Globe className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="provider-base-url"
                    type="url"
                    required
                    value={apiBaseUrlInput}
                    onChange={(e) => setApiBaseUrlInput(e.target.value)}
                    placeholder="https://api.your-flag-provider.com"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                  />
                </div>
              </div>

              {/* API Key / Access Token */}
              <div>
                <label
                  htmlFor="provider-api-token"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  API Key or Access Token
                </label>
                <div className="relative">
                  <input
                    ref={tokenInputRef}
                    id="provider-api-token"
                    type={showToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={activePreset.tokenPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full pl-3 pr-10 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    aria-label={showToken ? 'Hide API key' : 'Show API key'}
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {activePreset.tokenHelpText}
                </p>
              </div>

              {/* Collapsible Advanced Provider Settings */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                    <span>Advanced API settings</span>
                    <span className="text-[10.5px] font-mono text-slate-400 dark:text-slate-500">
                      {apiPathPrefixInput || '/'} · {authHeaderName} ({authScheme})
                    </span>
                  </span>
                  {showAdvanced ? (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  )}
                </button>

                {showAdvanced && (
                  <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-slate-200/80 dark:border-slate-800">
                    {selectedProviderId === 'custom' && (
                      <div>
                        <label
                          htmlFor="provider-display-name"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Provider Display Name
                        </label>
                        <input
                          id="provider-display-name"
                          type="text"
                          value={providerNameInput}
                          onChange={(e) => setProviderNameInput(e.target.value)}
                          placeholder="My Flag Service"
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label
                          htmlFor="provider-path-prefix"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          API Path Prefix
                        </label>
                        <input
                          id="provider-path-prefix"
                          type="text"
                          value={apiPathPrefixInput}
                          onChange={(e) => setApiPathPrefixInput(e.target.value)}
                          placeholder="/api/v2"
                          spellCheck={false}
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="provider-auth-header"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Auth Header
                        </label>
                        <select
                          id="provider-auth-header"
                          value={authHeaderName}
                          onChange={(e) => setAuthHeaderName(e.target.value as AuthHeaderName)}
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                        >
                          {AUTH_HEADER_OPTIONS.map((header) => (
                            <option key={header} value={header}>
                              {header}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="provider-auth-scheme"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Auth Scheme
                        </label>
                        <select
                          id="provider-auth-scheme"
                          value={authScheme}
                          onChange={(e) => setAuthScheme(e.target.value as AuthScheme)}
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                        >
                          {AUTH_SCHEME_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="provider-version-header"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          API Version Header (optional)
                        </label>
                        <input
                          id="provider-version-header"
                          type="text"
                          value={apiVersionHeader}
                          onChange={(e) => setApiVersionHeader(e.target.value)}
                          placeholder="e.g. X-API-Version"
                          spellCheck={false}
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="provider-version-value"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          API Version Value (optional)
                        </label>
                        <input
                          id="provider-version-value"
                          type="text"
                          value={apiVersionValue}
                          onChange={(e) => setApiVersionValue(e.target.value)}
                          placeholder="e.g. 20240415"
                          spellCheck={false}
                          className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Selectable Encrypted Cookie Expiry */}
              <div>
                <div className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Stay connected for
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {DURATION_OPTIONS.map((opt) => {
                    const active = rememberDays === opt.days;
                    return (
                      <button
                        key={opt.days}
                        type="button"
                        onClick={() => setRememberDays(opt.days)}
                        className={`min-h-[44px] px-2.5 py-2 rounded-lg border text-left transition-colors ${
                          active
                            ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <div className="text-xs font-semibold leading-tight">{opt.label}</div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {opt.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {errorMsg && (
                <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <div className="space-y-1.5 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    Encrypted server-side with AES-256-GCM (HKDF-SHA256) inside a{' '}
                    <code className="font-mono">__Secure-</code>{' '}
                    <code className="font-mono">HttpOnly</code> cookie with a 7-day idle timeout and
                    30-day hard cap — never stored in <code className="font-mono">localStorage</code>,
                    databases, or analytics, and relayed only to your chosen HTTPS provider.
                  </span>
                </div>
                <p className="pl-6 leading-snug text-[10.5px] text-slate-500 dark:text-slate-400">
                  Connect only personal or authorized service API keys permitted by your organization
                  and provider Terms of Service (do not share personal named-user keys across users).
                  Independent REST client — not affiliated with or endorsed by LaunchDarkly or listed
                  providers.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setConnectionModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !tokenInput.trim() || !apiBaseUrlInput.trim()}
                  className="px-4 py-2 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:text-slate-900 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  {submitting ? 'Verifying API key…' : 'Connect & verify'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="p-5 sm:p-6 pb-safe space-y-5 overflow-y-auto flex-1">
            {mode === 'sandbox' && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Viewing sandbox environment keys. Connect a live provider API key to load your production SDK keys.
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('api')}
                  className="px-2.5 py-1 rounded-md bg-[#18181B] dark:bg-white text-white dark:text-slate-900 font-semibold whitespace-nowrap shrink-0"
                >
                  Connect API
                </button>
              </div>
            )}

            {/* Environment picker */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Environment in <span className="font-semibold text-slate-900 dark:text-white">{activeProject?.name}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(activeProject?.environments || []).map((env) => {
                  const active = env.key === selectedEnv?.key;
                  return (
                    <button
                      key={env.key}
                      type="button"
                      onClick={() => setSelectedEnvKey(env.key)}
                      className={`px-2.5 py-1 rounded-md border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                        active
                          ? 'border-slate-900 dark:border-white bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: normalizeHexColor(env.color) }}
                      />
                      <span>{env.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Real Keys Table */}
            {selectedEnv && (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
                {[
                  { id: 'client', label: 'Client-side ID', value: selectedEnv._id, secret: false },
                  { id: 'sdk', label: 'Server-side SDK key', value: selectedEnv.apiKey, secret: true },
                  { id: 'mobile', label: 'Mobile key', value: selectedEnv.mobileKey, secret: true },
                ].map((row) => {
                  const visible = !row.secret || revealedKey === row.id;
                  return (
                    <div key={row.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {row.label}
                        </div>
                        <div className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                          {visible ? row.value : maskSecret(row.value)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {row.secret && (
                          <button
                            type="button"
                            onClick={() => setRevealedKey(visible ? null : row.id)}
                            className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            aria-label={visible ? 'Hide key' : 'Reveal key'}
                          >
                            {visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopy(row.id, row.value, row.label)}
                          className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          aria-label={`Copy ${row.label}`}
                        >
                          {copiedId === row.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Quickstart Code Snippet */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  {(
                    [
                      ['react', 'React'],
                      ['js', 'JavaScript'],
                      ['node', 'Node.js'],
                      ['rest', 'REST API'],
                    ] as [SdkLang, string][]
                  ).map(([lang, label]) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setSdkLang(lang)}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                        sdkLang === lang
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => handleCopy('snippet', sdkSnippet, 'SDK snippet')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {copiedId === 'snippet' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy snippet
                </button>
              </div>
              <pre className="p-3.5 rounded-lg bg-[#18181B] text-slate-100 font-mono text-[11.5px] leading-relaxed overflow-x-auto">
                {sdkSnippet}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
