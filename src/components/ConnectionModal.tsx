import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import type { ExtendDurationDays, LDRegion, SessionDurationDays } from '../types/launchdarkly';
import { formatExactTimestamp, maskSecret, normalizeHexColor } from '../utils/formatters';

type SdkLang = 'react' | 'node' | 'js';

const DURATION_OPTIONS: { days: SessionDurationDays; label: string; hint: string }[] = [
  { days: 0, label: 'Session only', hint: '12h server cap' },
  { days: 1, label: '1 day', hint: 'Default · 24h' },
  { days: 7, label: '7 days', hint: '1 week' },
  { days: 30, label: '30 days', hint: 'Max lifetime' },
];

export function ConnectionModal() {
  const {
    mode,
    region,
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
  const [selectedRegion, setSelectedRegion] = useState<LDRegion>(region);
  const [rememberDays, setRememberDays] = useState<SessionDurationDays>(sessionRememberDays);
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [extendingDays, setExtendingDays] = useState<ExtendDurationDays | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // SDK tab states
  const [selectedEnvKey, setSelectedEnvKey] = useState<string>('');
  const [sdkLang, setSdkLang] = useState<SdkLang>('react');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (connectionModalOpen) {
      setActiveTab(connectionModalTab);
      setSelectedRegion(region);
      setRememberDays(sessionRememberDays);
      setSelectedEnvKey(activeEnvironment?.key || activeProject?.environments[0]?.key || '');
      setErrorMsg(null);
    }
  }, [
    connectionModalOpen,
    connectionModalTab,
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

  const selectedEnv =
    activeProject?.environments.find((e) => e.key === selectedEnvKey) ||
    activeEnvironment ||
    activeProject?.environments[0] ||
    null;

  const handleCopy = (id: string, value: string, label: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedId(id);
    pushToast({ type: 'info', title: `${label} copied` });
    window.setTimeout(() => setCopiedId(null), 1500);
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await connectLiveApi(tokenInput, selectedRegion, rememberDays);
      setTokenInput('');
      setConnectionModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to authenticate with LaunchDarkly.');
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
    if (sdkLang === 'react') {
      return `import { withLDProvider, useFlags } from 'launchdarkly-react-client-sdk';

export default withLDProvider({
  clientSideID: '${clientSideId}',
  context: { kind: 'user', key: 'user-123', name: 'Alex' },
})(App);`;
    }
    if (sdkLang === 'node') {
      return `import * as LaunchDarkly from '@launchdarkly/node-server-sdk';

const client = LaunchDarkly.init('${sdkKey}');
await client.waitForInitialization({ timeout: 10 });
const enabled = await client.variation('your-flag-key', { kind: 'user', key: 'user-123' }, false);`;
    }
    return `import * as LDClient from 'launchdarkly-js-client-sdk';

const client = LDClient.initialize('${clientSideId}', { kind: 'user', key: 'user-123' });
client.on('ready', () => {
  const value = client.variation('your-flag-key', false);
});`;
  })();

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
                LaunchDarkly API & SDK Setup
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
              REST API Connection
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
                      mode === 'live' ? 'text-emerald-600 dark:text-emerald-400' : 'text-[#405BFF] dark:text-[#7B91FF]'
                    }`}
                  />
                  <span>
                    {mode === 'live'
                      ? `Connected to LaunchDarkly REST API v2 (${region.toUpperCase()})`
                      : 'Running in Interactive Sandbox Mode'}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {mode === 'live'
                    ? callerIdentity?.email
                      ? `Authenticated as ${callerIdentity.firstName || ''} ${callerIdentity.lastName || ''} (${callerIdentity.email})`
                      : `Authenticated with ${callerIdentity?.tokenName || 'Access Token'}`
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
                    in Vercel Project Settings → Environment Variables, serverless cold starts or
                    parallel instances generate a new temporary key and expire your session within
                    1–2 minutes.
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
              <div>
                <label
                  htmlFor="ld-region-select"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  LaunchDarkly Instance Region
                </label>
                <div className="grid grid-cols-2 gap-2" id="ld-region-select">
                  <button
                    type="button"
                    onClick={() => setSelectedRegion('us')}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                      selectedRegion === 'us'
                        ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>Commercial US</div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      app.launchdarkly.com
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRegion('eu')}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                      selectedRegion === 'eu'
                        ? 'border-[#405BFF] bg-[#405BFF]/8 text-[#405BFF] dark:text-[#8CA0FF]'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div>European Union (EU)</div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      app.eu.launchdarkly.com
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="ld-api-token"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Personal or Service Access Token
                </label>
                <div className="relative">
                  <input
                    id="ld-api-token"
                    type={showToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="api-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full pl-3 pr-10 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    aria-label={showToken ? 'Hide token' : 'Show token'}
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Create an Access Token under Account Settings → Authorization in LaunchDarkly.
                </p>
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

              <div className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Encrypted server-side with AES-256-GCM (HKDF-SHA256) inside a{' '}
                  <code className="font-mono">__Secure-</code>{' '}
                  <code className="font-mono">HttpOnly</code> cookie with a 7-day idle timeout and
                  30-day hard cap — never stored in <code className="font-mono">localStorage</code>{' '}
                  or readable by scripts.
                </span>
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
                  disabled={submitting || !tokenInput.trim()}
                  className="px-4 py-2 rounded-lg bg-[#18181B] hover:bg-[#27272A] dark:bg-white dark:text-slate-900 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  {submitting ? 'Verifying token…' : 'Connect & verify'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="p-5 sm:p-6 pb-safe space-y-5 overflow-y-auto flex-1">
            {mode === 'sandbox' && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Viewing sandbox environment keys. Connect a live LaunchDarkly API token to load your production SDK keys.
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
              <div className="flex items-center justify-between">
                <div className="inline-flex p-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  {(
                    [
                      ['react', 'React'],
                      ['js', 'JavaScript'],
                      ['node', 'Node.js'],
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
