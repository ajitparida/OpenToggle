import type {
  ApiHealthResult,
  ApiLatencySample,
  AuditLogEntry,
  ContextInstance,
  CreateEnvironmentInput,
  CreateFlagInput,
  CreateProjectInput,
  CreateSegmentInput,
  Environment,
  FeatureFlag,
  JsonPatchOp,
  LDRegion,
  Project,
  RateLimitInfo,
  Segment,
  SemanticPatchInstruction,
  ExtendDurationDays,
  SessionDurationDays,
  SessionInfo,
  WorkspaceMode,
} from '../types/launchdarkly';
import { sandboxEngine } from './sandboxEngine';

const CLIENT_CSRF_HEADER = 'X-Requested-With';
const CLIENT_CSRF_VALUE = 'ld-console';
const CLIENT_CONTEXT_HEADER = 'X-LD-Context';
const SEALED_SESSION_HEADER = 'X-LD-Session';

function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function buildBaseClientHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
  };
  if (isRunningInIframe()) {
    headers[CLIENT_CONTEXT_HEADER] = 'embedded';
  }
  return headers;
}

export interface LDClientConfig {
  mode: WorkspaceMode;
  region: LDRegion;
  sealedSession?: string;
  onRateLimit?: (info: RateLimitInfo) => void;
  onSessionExpired?: (details?: { code?: string; message?: string }) => void;
  onSessionRefreshed?: (update: { expiresAt?: number; sealedSession?: string }) => void;
  onApiLatency?: (sample: ApiLatencySample) => void;
}

export class LaunchDarklyApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'LaunchDarklyApiError';
    this.status = status;
    this.code = code;
  }
}

export class LaunchDarklyClient {
  private config: LDClientConfig;

  constructor(config: LDClientConfig) {
    this.config = config;
  }

  updateConfig(config: LDClientConfig) {
    this.config = config;
  }

  private getNowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private emitApiLatency(
    method: string,
    endpoint: string,
    durationMs: number,
    status: number | null,
    ok: boolean
  ) {
    if (!this.config.onApiLatency) return;
    const now = Date.now();
    this.config.onApiLatency({
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      method: method.toUpperCase(),
      endpoint,
      durationMs: Math.max(1, Math.round(durationMs)),
      status,
      ok,
      timestamp: now,
    });
  }

  private async liveFetch<T>(
    path: string,
    options?: {
      method?: string;
      body?: unknown;
      contentType?: string;
      beta?: boolean;
    }
  ): Promise<T> {
    const methodLabel = (options?.method || 'GET').toUpperCase();
    const cleanResource = path.split('?')[0];
    const headers: Record<string, string> = {
      ...buildBaseClientHeaders(),
      'X-LD-Region': this.config.region,
    };

    if (this.config.sealedSession) {
      headers[SEALED_SESSION_HEADER] = this.config.sealedSession;
    }

    if (options?.contentType) {
      headers['Content-Type'] = options.contentType;
    } else if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (options?.beta) {
      headers['X-LD-Beta'] = 'true';
    }

    const startedAt = this.getNowMs();
    let res: Response;
    try {
      res = await fetch(`/api/ld${path}`, {
        method: methodLabel,
        credentials: 'include',
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.emitApiLatency(methodLabel, cleanResource, this.getNowMs() - startedAt, null, false);
      }
      throw err;
    }

    this.emitApiLatency(methodLabel, cleanResource, this.getNowMs() - startedAt, res.status, res.ok);

    const refreshedSealed = res.headers.get('x-ld-session-refresh') || undefined;
    const refreshedExpiresAtRaw = res.headers.get('x-ld-session-expires-at');
    const refreshedExpiresAt = refreshedExpiresAtRaw ? Number(refreshedExpiresAtRaw) : undefined;
    if (
      this.config.onSessionRefreshed &&
      (refreshedSealed || (refreshedExpiresAt !== undefined && Number.isFinite(refreshedExpiresAt)))
    ) {
      this.config.onSessionRefreshed({
        expiresAt: refreshedExpiresAt && Number.isFinite(refreshedExpiresAt) ? refreshedExpiresAt : undefined,
        sealedSession: refreshedSealed,
      });
    }

    const routeRem = res.headers.get('x-ratelimit-route-remaining');
    const globalRem = res.headers.get('x-ratelimit-global-remaining');
    const resetAt = res.headers.get('x-ratelimit-reset');
    if (this.config.onRateLimit && (routeRem || globalRem)) {
      this.config.onRateLimit({
        routeRemaining: routeRem ? Number(routeRem) : undefined,
        globalRemaining: globalRem ? Number(globalRem) : undefined,
        resetAt: resetAt ? Number(resetAt) : undefined,
      });
    }

    if (res.status === 204) {
      return undefined as T;
    }

    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = { message: text };
    }

    if (!res.ok) {
      const errObj = (data && typeof data === 'object' ? data : {}) as {
        message?: string;
        code?: string;
      };
      // ONLY 401 indicates an invalid/expired token; 403 (insufficient permissions) and 429 (rate limit) keep the session active
      if (res.status === 401 && this.config.onSessionExpired) {
        this.config.onSessionExpired({ code: errObj.code, message: errObj.message });
      }
      const cleanResource = path.split('?')[0];
      const methodLabel = (options?.method || 'GET').toUpperCase();
      const defaultMsg =
        res.status === 401
          ? 'Your LaunchDarkly session expired or the Access Token is no longer valid. Please reconnect.'
          : res.status === 403
            ? `Access denied by LaunchDarkly (403) for ${methodLabel} ${cleanResource}. Your API token does not have permission for this resource.`
            : res.status === 429
              ? 'LaunchDarkly API rate limit exceeded. Please wait a moment and retry.'
              : `LaunchDarkly API error (${res.status})`;
      const resolvedMsg =
        res.status === 403 && errObj.code === 'forbidden'
          ? `Access denied by LaunchDarkly for ${methodLabel} ${cleanResource}: ${errObj.message || 'insufficient token permissions'}. Check your token role/policy in LaunchDarkly Account Settings → Authorization.`
          : errObj.message || defaultMsg;
      throw new LaunchDarklyApiError(resolvedMsg, res.status, errObj.code);
    }

    return data as T;
  }

  // ---- Server-Encrypted HttpOnly Session Management ----
  async getSession(): Promise<SessionInfo> {
    const res = await fetch('/api/session', {
      method: 'GET',
      credentials: 'include',
      headers: buildBaseClientHeaders(),
    });
    if (!res.ok) {
      return { connected: false, persistentSecretConfigured: false };
    }
    return (await res.json()) as SessionInfo;
  }

  async createSession(
    apiKey: string,
    region: LDRegion,
    rememberDays: SessionDurationDays
  ): Promise<SessionInfo> {
    const res = await fetch('/api/session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...buildBaseClientHeaders(),
      },
      body: JSON.stringify({ apiKey, region, rememberDays }),
    });

    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = { message: text };
    }

    if (!res.ok) {
      const errObj = (data && typeof data === 'object' ? data : {}) as {
        message?: string;
        code?: string;
      };
      throw new LaunchDarklyApiError(
        errObj.message || `Unable to connect to LaunchDarkly (${res.status}).`,
        res.status,
        errObj.code
      );
    }

    return data as SessionInfo;
  }

  async extendSession(rememberDays: ExtendDurationDays): Promise<SessionInfo> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...buildBaseClientHeaders(),
    };
    if (this.config.sealedSession) {
      headers[SEALED_SESSION_HEADER] = this.config.sealedSession;
    }

    const res = await fetch('/api/session', {
      method: 'PATCH',
      credentials: 'include',
      headers,
      body: JSON.stringify({ rememberDays }),
    });

    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = { message: text };
    }

    if (!res.ok) {
      const errObj = (data && typeof data === 'object' ? data : {}) as {
        message?: string;
        code?: string;
      };
      if (res.status === 401 && this.config.onSessionExpired) {
        this.config.onSessionExpired({ code: errObj.code, message: errObj.message });
      }
      throw new LaunchDarklyApiError(
        errObj.message || `Unable to extend session (${res.status}).`,
        res.status,
        errObj.code
      );
    }

    return data as SessionInfo;
  }

  async clearSession(): Promise<void> {
    await fetch('/api/session', {
      method: 'DELETE',
      credentials: 'include',
      headers: buildBaseClientHeaders(),
    });
  }

  async checkApiHealth(signal?: AbortSignal): Promise<ApiHealthResult> {
    const region = this.config.region;
    const fallbackHost = region === 'eu' ? 'app.eu.launchdarkly.com' : 'app.launchdarkly.com';
    const headers: Record<string, string> = {
      ...buildBaseClientHeaders(),
    };
    if (this.config.mode === 'live' && this.config.sealedSession) {
      headers[SEALED_SESSION_HEADER] = this.config.sealedSession;
    }

    const startedAt = this.getNowMs();
    try {
      const res = await fetch(`/api/health?region=${encodeURIComponent(region)}`, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal,
      });

      const latencyMs = Math.max(1, Math.round(this.getNowMs() - startedAt));
      const checkedAt = Date.now();

      if (!res.ok) {
        let message = `Health check endpoint returned HTTP ${res.status}.`;
        try {
          const errJson = (await res.json()) as { message?: string };
          if (errJson?.message) message = errJson.message;
        } catch {
          // Ignore non-JSON error bodies
        }
        const endpoint =
          this.config.mode === 'live' ? '/api/v2/caller-identity' : '/api/v2/public-ip-list';
        this.emitApiLatency('GET', endpoint, latencyMs, res.status, false);
        return {
          ok: false,
          status: res.status === 429 ? 'degraded' : 'unreachable',
          region,
          host: fallbackHost,
          endpoint,
          authenticated: this.config.mode === 'live',
          httpStatus: res.status,
          latencyMs,
          checkedAt,
          message,
        };
      }

      const raw = (await res.json()) as Partial<ApiHealthResult> | null;
      const validStatuses = new Set(['operational', 'degraded', 'unauthorized', 'unreachable']);
      const normalizedStatus: ApiHealthResult['status'] =
        raw?.status && validStatuses.has(raw.status)
          ? raw.status
          : raw?.ok
            ? 'operational'
            : 'unreachable';
      const normalizedEndpoint =
        typeof raw?.endpoint === 'string' && raw.endpoint
          ? raw.endpoint
          : this.config.mode === 'live'
            ? '/api/v2/caller-identity'
            : '/api/v2/public-ip-list';
      const normalizedLatency =
        typeof raw?.latencyMs === 'number' && Number.isFinite(raw.latencyMs) && raw.latencyMs > 0
          ? Math.round(raw.latencyMs)
          : latencyMs;
      const payload: ApiHealthResult = {
        ok: Boolean(raw?.ok ?? normalizedStatus === 'operational'),
        status: normalizedStatus,
        region: raw?.region === 'eu' ? 'eu' : region,
        host: typeof raw?.host === 'string' && raw.host ? raw.host : fallbackHost,
        endpoint: normalizedEndpoint,
        authenticated: Boolean(raw?.authenticated ?? this.config.mode === 'live'),
        httpStatus: typeof raw?.httpStatus === 'number' ? raw.httpStatus : res.status,
        latencyMs: normalizedLatency,
        checkedAt: typeof raw?.checkedAt === 'number' ? raw.checkedAt : checkedAt,
        message:
          typeof raw?.message === 'string' && raw.message
            ? raw.message
            : normalizedStatus === 'operational'
              ? 'LaunchDarkly REST API is reachable and responding normally.'
              : 'Unable to verify LaunchDarkly REST API status.',
      };
      this.emitApiLatency('GET', payload.endpoint, payload.latencyMs, payload.httpStatus, payload.ok);
      return payload;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      const latencyMs = Math.max(1, Math.round(this.getNowMs() - startedAt));
      const endpoint =
        this.config.mode === 'live' ? '/api/v2/caller-identity' : '/api/v2/public-ip-list';
      this.emitApiLatency('GET', endpoint, latencyMs, null, false);
      return {
        ok: false,
        status: 'unreachable',
        region,
        host: fallbackHost,
        endpoint,
        authenticated: this.config.mode === 'live',
        httpStatus: null,
        latencyMs,
        checkedAt: Date.now(),
        message:
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'Browser is offline. Connectivity will resume automatically when your network returns.'
            : 'Unable to reach the LaunchDarkly health check service.',
      };
    }
  }

  private stripApiV2Prefix(href: string): string | null {
    const trimmed = href.trim();
    if (!trimmed) return null;
    try {
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        const u = new URL(trimmed);
        if (
          u.protocol !== 'https:' ||
          (u.hostname !== 'app.launchdarkly.com' && u.hostname !== 'app.eu.launchdarkly.com')
        ) {
          return null;
        }
        if (!u.pathname.startsWith('/api/v2/')) return null;
        const stripped = `${u.pathname.replace(/^\/api\/v2/, '')}${u.search}`;
        return stripped.startsWith('/') ? stripped : null;
      }
    } catch {
      return null;
    }
    if (!trimmed.startsWith('/api/v2/') && !trimmed.startsWith('/')) return null;
    const stripped = trimmed.replace(/^\/api\/v2/, '');
    return stripped.startsWith('/') && !stripped.startsWith('//') ? stripped : null;
  }

  // ---- Projects & Environments ----
  async listProjects(): Promise<Project[]> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.getProjects();
    }
    type RawProject = Omit<Project, 'environments'> & {
      environments?: Environment[] | { items: Environment[]; _links?: { next?: { href: string } } };
    };
    type PaginatedProjects = {
      items?: RawProject[];
      _links?: { next?: { href: string } };
    };

    const rawProjects: RawProject[] = [];
    let nextPath: string | null = '/projects?expand=environments&limit=50';
    let pages = 0;

    while (nextPath && pages < 10) {
      pages += 1;
      const res: PaginatedProjects = await this.liveFetch<PaginatedProjects>(nextPath);
      rawProjects.push(...(res.items || []));
      nextPath = res._links?.next?.href ? this.stripApiV2Prefix(res._links.next.href) : null;
    }

    const normalized: Project[] = [];
    const seenKeys = new Set<string>();
    for (const raw of rawProjects) {
      if (seenKeys.has(raw.key)) continue;
      seenKeys.add(raw.key);

      let envs: Environment[] = [];
      let envNextPath: string | null = null;
      if (Array.isArray(raw.environments)) {
        envs = raw.environments;
      } else if (raw.environments && Array.isArray(raw.environments.items)) {
        envs = [...raw.environments.items];
        if (raw.environments._links?.next?.href) {
          envNextPath = this.stripApiV2Prefix(raw.environments._links.next.href);
        }
      } else {
        envNextPath = `/projects/${encodeURIComponent(raw.key)}/environments?limit=50`;
      }

      let envPages = 0;
      while (envNextPath && envPages < 10) {
        envPages += 1;
        try {
          const envRes: { items?: Environment[]; _links?: { next?: { href: string } } } =
            await this.liveFetch(envNextPath);
          envs.push(...(envRes.items || []));
          envNextPath = envRes._links?.next?.href
            ? this.stripApiV2Prefix(envRes._links.next.href)
            : null;
        } catch {
          break;
        }
      }

      normalized.push({ ...raw, tags: raw.tags || [], environments: envs });
    }
    return normalized;
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.createProject(input);
    }
    type RawProject = Omit<Project, 'environments'> & {
      environments?: Environment[] | { items: Environment[] };
    };
    const created = await this.liveFetch<RawProject>('/projects', { method: 'POST', body: input });
    const envs = Array.isArray(created.environments)
      ? created.environments
      : created.environments && 'items' in created.environments
        ? created.environments.items
        : [];
    return { ...created, tags: created.tags || [], environments: envs };
  }

  async patchProject(projectKey: string, patch: JsonPatchOp[], comment?: string): Promise<Project> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.patchProject(projectKey, patch, comment);
    }
    type RawProject = Omit<Project, 'environments'> & {
      environments?: Environment[] | { items: Environment[] };
    };
    const updated = await this.liveFetch<RawProject>(
      `/projects/${encodeURIComponent(projectKey)}`,
      { method: 'PATCH', body: patch }
    );
    const envs = Array.isArray(updated.environments)
      ? updated.environments
      : updated.environments && 'items' in updated.environments
        ? updated.environments.items
        : [];
    return { ...updated, tags: updated.tags || [], environments: envs };
  }

  async deleteProject(projectKey: string): Promise<void> {
    if (this.config.mode === 'sandbox') {
      sandboxEngine.deleteProject(projectKey);
      return;
    }
    await this.liveFetch(`/projects/${encodeURIComponent(projectKey)}`, { method: 'DELETE' });
  }

  async createEnvironment(projectKey: string, input: CreateEnvironmentInput): Promise<Environment> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.createEnvironment(projectKey, input);
    }
    return this.liveFetch<Environment>(
      `/projects/${encodeURIComponent(projectKey)}/environments`,
      { method: 'POST', body: input }
    );
  }

  async patchEnvironment(
    projectKey: string,
    envKey: string,
    patch: JsonPatchOp[],
    comment?: string
  ): Promise<Environment> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.patchEnvironment(projectKey, envKey, patch, comment);
    }
    return this.liveFetch<Environment>(
      `/projects/${encodeURIComponent(projectKey)}/environments/${encodeURIComponent(envKey)}`,
      { method: 'PATCH', body: patch }
    );
  }

  async rotateEnvironmentKey(
    projectKey: string,
    envKey: string,
    keyType: 'apiKey' | 'mobileKey'
  ): Promise<Environment> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.rotateEnvironmentKey(projectKey, envKey, keyType);
    }
    const endpoint = keyType === 'apiKey' ? 'apiKey' : 'mobileKey';
    return this.liveFetch<Environment>(
      `/projects/${encodeURIComponent(projectKey)}/environments/${encodeURIComponent(envKey)}/${endpoint}`,
      { method: 'POST' }
    );
  }

  async deleteEnvironment(projectKey: string, envKey: string): Promise<void> {
    if (this.config.mode === 'sandbox') {
      sandboxEngine.deleteEnvironment(projectKey, envKey);
      return;
    }
    await this.liveFetch(
      `/projects/${encodeURIComponent(projectKey)}/environments/${encodeURIComponent(envKey)}`,
      { method: 'DELETE' }
    );
  }

  // ---- Feature Flags ----
  async listFlags(
    projectKey: string,
    envKeys?: string | string[],
    options?: { archived?: boolean; summary?: boolean }
  ): Promise<FeatureFlag[]> {
    if (this.config.mode === 'sandbox') {
      const all = sandboxEngine.getFlags(projectKey);
      if (options?.archived === true) return all.filter((f) => f.archived);
      if (options?.archived === false) return all.filter((f) => !f.archived);
      return all;
    }

    type PaginatedFlags = {
      items?: FeatureFlag[];
      totalCount?: number;
      _links?: { next?: { href: string } };
    };

    const pageSize = 100;
    const query = new URLSearchParams({
      summary: options?.summary ? '1' : '0',
      limit: String(pageSize),
    });

    const normalizedEnvs = Array.isArray(envKeys)
      ? envKeys.map((k) => k.trim()).filter(Boolean)
      : envKeys && envKeys.trim()
        ? [envKeys.trim()]
        : [];
    for (const env of normalizedEnvs) {
      query.append('env', env);
    }

    if (options?.archived === true) {
      query.set('filter', 'state:archived');
    }

    const collected: FeatureFlag[] = [];
    const seen = new Set<string>();
    let nextPath: string | null = `/flags/${encodeURIComponent(projectKey)}?${query.toString()}`;
    let pageCount = 0;

    while (nextPath && pageCount < 25) {
      pageCount += 1;
      const res: PaginatedFlags = await this.liveFetch<PaginatedFlags>(nextPath);
      const batch = res.items || [];
      for (const f of batch) {
        if (seen.has(f.key)) continue;
        seen.add(f.key);
        collected.push({
          ...f,
          archived: Boolean(f.archived || options?.archived === true),
          tags: f.tags || [],
          variations: f.variations || [],
          maintainer: f._maintainer || f.maintainer,
          environments: f.environments || {},
        });
      }

      if (res._links?.next?.href) {
        const candidate = this.stripApiV2Prefix(res._links.next.href);
        nextPath = candidate !== nextPath ? candidate : null;
      } else if (
        typeof res.totalCount === 'number' &&
        collected.length < res.totalCount &&
        batch.length > 0
      ) {
        const offsetQuery = new URLSearchParams(query);
        offsetQuery.set('offset', String(collected.length));
        nextPath = `/flags/${encodeURIComponent(projectKey)}?${offsetQuery.toString()}`;
      } else {
        nextPath = null;
      }
    }

    return collected;
  }

  private normalizeFlag(flag: FeatureFlag): FeatureFlag {
    return {
      ...flag,
      tags: Array.isArray(flag.tags) ? flag.tags : [],
      variations: Array.isArray(flag.variations) ? flag.variations : [],
      maintainer: flag._maintainer || flag.maintainer,
      environments: flag.environments || {},
    };
  }

  async getFlag(projectKey: string, flagKey: string): Promise<FeatureFlag> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.getFlag(projectKey, flagKey);
    }
    const flag = await this.liveFetch<FeatureFlag>(
      `/flags/${encodeURIComponent(projectKey)}/${encodeURIComponent(flagKey)}`
    );
    return this.normalizeFlag(flag);
  }

  async createFlag(projectKey: string, input: CreateFlagInput): Promise<FeatureFlag> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.createFlag(projectKey, input);
    }
    const created = await this.liveFetch<FeatureFlag>(`/flags/${encodeURIComponent(projectKey)}`, {
      method: 'POST',
      body: input,
    });
    return this.normalizeFlag(created);
  }

  async semanticPatchFlag(
    projectKey: string,
    flagKey: string,
    environmentKey: string | undefined,
    instructions: SemanticPatchInstruction[],
    comment?: string
  ): Promise<FeatureFlag> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.semanticPatchFlag(projectKey, flagKey, environmentKey, instructions, comment);
    }

    // Translate sandbox-friendly compound instructions to standard LD API v2 semantic patch or JSON patch when live
    const payload: Record<string, unknown> = {
      instructions,
    };
    if (environmentKey) payload.environmentKey = environmentKey;
    if (comment && comment.trim()) payload.comment = comment.trim();

    const updated = await this.liveFetch<FeatureFlag>(
      `/flags/${encodeURIComponent(projectKey)}/${encodeURIComponent(flagKey)}`,
      {
        method: 'PATCH',
        contentType: 'application/json; domain-model=launchdarkly.semanticpatch',
        body: payload,
      }
    );
    return this.normalizeFlag(updated);
  }

  async jsonPatchFlag(
    projectKey: string,
    flagKey: string,
    patch: JsonPatchOp[],
    comment?: string
  ): Promise<FeatureFlag> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.jsonPatchFlag(projectKey, flagKey, patch, comment);
    }
    const updated = await this.liveFetch<FeatureFlag>(
      `/flags/${encodeURIComponent(projectKey)}/${encodeURIComponent(flagKey)}`,
      {
        method: 'PATCH',
        contentType: 'application/json',
        body: { comment: comment || '', patch },
      }
    );
    return this.normalizeFlag(updated);
  }

  async deleteFlag(projectKey: string, flagKey: string): Promise<void> {
    if (this.config.mode === 'sandbox') {
      sandboxEngine.deleteFlag(projectKey, flagKey);
      return;
    }
    await this.liveFetch(
      `/flags/${encodeURIComponent(projectKey)}/${encodeURIComponent(flagKey)}`,
      { method: 'DELETE' }
    );
  }

  private clampPathLimit(path: string, maxLimit: number): string {
    try {
      const url = new URL(path, 'https://placeholder.local');
      const raw = url.searchParams.get('limit');
      if (raw !== null) {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < 1) {
          url.searchParams.set('limit', String(maxLimit));
        } else if (parsed > maxLimit) {
          url.searchParams.set('limit', String(maxLimit));
        } else {
          url.searchParams.set('limit', String(Math.trunc(parsed)));
        }
      }
      return `${url.pathname}${url.search}`;
    } catch {
      return path;
    }
  }

  // ---- Segments ----
  async listSegments(
    projectKey: string,
    environmentKey: string,
    options?: { limit?: number }
  ): Promise<Segment[]> {
    const SEGMENTS_MAX_LIMIT = 50;
    const rawLimit = options?.limit ?? SEGMENTS_MAX_LIMIT;
    const safeLimit = Number.isFinite(rawLimit)
      ? Math.min(SEGMENTS_MAX_LIMIT, Math.max(1, Math.trunc(rawLimit)))
      : SEGMENTS_MAX_LIMIT;

    if (this.config.mode === 'sandbox') {
      return sandboxEngine.getSegments(projectKey, environmentKey);
    }
    type PaginatedSegments = {
      items?: Segment[];
      _links?: { next?: { href: string } };
    };
    const collected: Segment[] = [];
    const seen = new Set<string>();
    // LaunchDarkly REST API v2 enforces limit <= 50 on GET /segments/{projectKey}/{environmentKey}
    let nextPath: string | null = `/segments/${encodeURIComponent(projectKey)}/${encodeURIComponent(environmentKey)}?limit=${safeLimit}`;
    let pages = 0;

    while (nextPath && pages < 20) {
      pages += 1;
      const res: PaginatedSegments = await this.liveFetch<PaginatedSegments>(nextPath);
      for (const s of res.items || []) {
        if (seen.has(s.key)) continue;
        seen.add(s.key);
        collected.push({
          ...s,
          tags: s.tags || [],
          included: s.included || [],
          excluded: s.excluded || [],
          rules: s.rules || [],
        });
      }
      const nextRaw = res._links?.next?.href ? this.stripApiV2Prefix(res._links.next.href) : null;
      nextPath = nextRaw ? this.clampPathLimit(nextRaw, SEGMENTS_MAX_LIMIT) : null;
    }

    return collected;
  }

  async createSegment(
    projectKey: string,
    environmentKey: string,
    input: CreateSegmentInput
  ): Promise<Segment> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.createSegment(projectKey, environmentKey, input);
    }
    const created = await this.liveFetch<Segment>(
      `/segments/${encodeURIComponent(projectKey)}/${encodeURIComponent(environmentKey)}`,
      { method: 'POST', body: input }
    );
    return {
      ...created,
      tags: created.tags || [],
      included: created.included || [],
      excluded: created.excluded || [],
      rules: created.rules || [],
    };
  }

  async updateSegment(
    projectKey: string,
    environmentKey: string,
    segmentKey: string,
    updated: Partial<Pick<Segment, 'name' | 'description' | 'tags' | 'included' | 'excluded' | 'rules'>>,
    comment?: string
  ): Promise<Segment> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.updateSegment(projectKey, environmentKey, segmentKey, updated, comment);
    }
    const ops: JsonPatchOp[] = [];
    if (updated.name !== undefined) ops.push({ op: 'replace', path: '/name', value: updated.name });
    if (updated.description !== undefined)
      ops.push({ op: 'replace', path: '/description', value: updated.description });
    if (updated.tags !== undefined) ops.push({ op: 'replace', path: '/tags', value: updated.tags });
    if (updated.included !== undefined)
      ops.push({ op: 'replace', path: '/included', value: updated.included });
    if (updated.excluded !== undefined)
      ops.push({ op: 'replace', path: '/excluded', value: updated.excluded });
    if (updated.rules !== undefined) ops.push({ op: 'replace', path: '/rules', value: updated.rules });

    const saved = await this.liveFetch<Segment>(
      `/segments/${encodeURIComponent(projectKey)}/${encodeURIComponent(environmentKey)}/${encodeURIComponent(segmentKey)}`,
      {
        method: 'PATCH',
        contentType: 'application/json',
        body: { comment: comment || '', patch: ops },
      }
    );
    return {
      ...saved,
      tags: saved.tags || [],
      included: saved.included || [],
      excluded: saved.excluded || [],
      rules: saved.rules || [],
    };
  }

  async deleteSegment(projectKey: string, environmentKey: string, segmentKey: string): Promise<void> {
    if (this.config.mode === 'sandbox') {
      sandboxEngine.deleteSegment(projectKey, environmentKey, segmentKey);
      return;
    }
    await this.liveFetch(
      `/segments/${encodeURIComponent(projectKey)}/${encodeURIComponent(environmentKey)}/${encodeURIComponent(segmentKey)}`,
      { method: 'DELETE' }
    );
  }

  // ---- Contexts ----
  async listContexts(
    projectKey: string,
    environmentKey: string,
    query?: string
  ): Promise<ContextInstance[]> {
    if (this.config.mode === 'sandbox') {
      const all = sandboxEngine.getContexts(projectKey, environmentKey);
      if (!query?.trim()) return all;
      const q = query.toLowerCase();
      return all.filter(
        (c) =>
          c.key.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q) ||
          c.kind.toLowerCase().includes(q) ||
          JSON.stringify(c.attributes).toLowerCase().includes(q)
      );
    }

    const body: Record<string, unknown> = { limit: 50 };
    if (query?.trim()) body.filter = query.trim();
    const res = await this.liveFetch<{
      items?: Array<{
        id?: string;
        applicationId?: string;
        lastSeen?: number;
        context?: Record<string, unknown>;
      }>;
    }>(
      `/projects/${encodeURIComponent(projectKey)}/environments/${encodeURIComponent(environmentKey)}/contexts/search`,
      { method: 'POST', body }
    );

    return (res.items || []).map((item, idx) => {
      const ctx = item.context || {};
      const { key, kind, name, anonymous, ...rest } = ctx;
      return {
        id: item.id || `${String(kind || 'user')}:${String(key || idx)}`,
        key: String(key || 'unknown'),
        kind: String(kind || 'user'),
        name: String(name || key || 'Unnamed Context'),
        anonymous: Boolean(anonymous),
        lastSeen: item.lastSeen || Date.now(),
        attributes: rest,
      };
    });
  }

  async createSandboxContext(
    projectKey: string,
    environmentKey: string,
    ctx: Omit<ContextInstance, 'id' | 'lastSeen'>
  ): Promise<ContextInstance> {
    return sandboxEngine.addContext(projectKey, environmentKey, ctx);
  }

  // ---- Audit Log ----
  async listAuditLogs(params?: {
    q?: string;
    kind?: string;
    spec?: string;
    projectKey?: string;
    environmentKey?: string;
    flagKey?: string;
    scope?: 'environment' | 'project' | 'all';
    limit?: number;
    before?: number;
    after?: number;
  }): Promise<AuditLogEntry[]> {
    const rawLimit = params?.limit ?? 20;
    const safeLimit = Number.isFinite(rawLimit)
      ? Math.min(20, Math.max(0, Math.trunc(rawLimit)))
      : 20;
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.getAuditLogs({ ...params, limit: safeLimit });
    }

    const qs = new URLSearchParams();
    qs.set('limit', String(safeLimit));
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.before !== undefined) qs.set('before', String(params.before));
    if (params?.after !== undefined) qs.set('after', String(params.after));

    const scope = params?.scope ?? (params?.projectKey ? 'environment' : 'all');
    const proj = params?.projectKey?.trim();
    const env = params?.environmentKey?.trim();
    const flag = params?.flagKey && params.flagKey !== 'all' ? params.flagKey.trim() : undefined;
    const kind = params?.kind && params.kind !== 'all' ? params.kind : undefined;

    // Build LaunchDarkly resource specifier statements for POST /auditlog search
    let resources: string[] | null = null;
    let fallbackSpec: string | undefined = params?.spec?.trim() || undefined;

    if (params?.spec?.trim()) {
      resources = [params.spec.trim()];
    } else if (flag && proj) {
      if (scope === 'environment' && env) {
        resources = [`proj/${proj}:env/${env}:flag/${flag}`, `proj/${proj}:flag/${flag}`];
        fallbackSpec = `proj/${proj}:env/${env}:flag/${flag}`;
      } else {
        resources = [`proj/${proj}:env/*:flag/${flag}`, `proj/${proj}:flag/${flag}`];
        fallbackSpec = `proj/${proj}:env/*:flag/${flag}`;
      }
    } else if (scope === 'environment' && proj && env) {
      if (kind === 'flag') {
        resources = [`proj/${proj}:env/${env}:flag/*`];
        fallbackSpec = `proj/${proj}:env/${env}:flag/*`;
      } else if (kind === 'segment') {
        resources = [`proj/${proj}:env/${env}:segment/*`];
        fallbackSpec = `proj/${proj}:env/${env}:segment/*`;
      } else if (kind === 'environment') {
        resources = [`proj/${proj}:env/${env}`];
        fallbackSpec = `proj/${proj}:env/${env}`;
      } else if (kind === 'project') {
        resources = [`proj/${proj}`];
        fallbackSpec = `proj/${proj}`;
      } else {
        resources = [
          `proj/${proj}:env/${env}`,
          `proj/${proj}:env/${env}:flag/*`,
          `proj/${proj}:env/${env}:segment/*`,
        ];
        fallbackSpec = `proj/${proj}:env/${env}:flag/*`;
      }
    } else if (scope === 'project' && proj) {
      if (kind === 'flag') {
        resources = [`proj/${proj}:env/*:flag/*`, `proj/${proj}:flag/*`];
        fallbackSpec = `proj/${proj}:env/*:flag/*`;
      } else if (kind === 'segment') {
        resources = [`proj/${proj}:env/*:segment/*`];
        fallbackSpec = `proj/${proj}:env/*:segment/*`;
      } else if (kind === 'environment') {
        resources = [`proj/${proj}:env/*`];
        fallbackSpec = `proj/${proj}:env/*`;
      } else if (kind === 'project') {
        resources = [`proj/${proj}`];
        fallbackSpec = `proj/${proj}`;
      } else {
        resources = [
          `proj/${proj}`,
          `proj/${proj}:env/*`,
          `proj/${proj}:env/*:flag/*`,
          `proj/${proj}:env/*:segment/*`,
          `proj/${proj}:flag/*`,
        ];
        fallbackSpec = `proj/${proj}:env/*:flag/*`;
      }
    }

    let items: AuditLogEntry[] = [];
    if (resources && resources.length > 0) {
      try {
        const res = await this.liveFetch<{ items: AuditLogEntry[] }>(
          `/auditlog?${qs.toString()}`,
          {
            method: 'POST',
            body: [{ effect: 'allow', resources, actions: ['*'] }],
          }
        );
        items = res.items || [];
      } catch (err) {
        // Fallback to GET /auditlog?spec=... if POST search is restricted by token policy
        if (err instanceof LaunchDarklyApiError && (err.status === 400 || err.status === 403 || err.status === 405)) {
          const getQs = new URLSearchParams(qs);
          if (fallbackSpec) getQs.set('spec', fallbackSpec);
          const res = await this.liveFetch<{ items: AuditLogEntry[] }>(`/auditlog?${getQs.toString()}`);
          items = res.items || [];
        } else {
          throw err;
        }
      }
    } else {
      const res = await this.liveFetch<{ items: AuditLogEntry[] }>(`/auditlog?${qs.toString()}`);
      items = res.items || [];
    }

    if (kind) {
      items = items.filter((i) => i.kind === kind);
    }
    return items;
  }

  /**
   * Aggregates project-scoped flag change frequencies into daily buckets
   * over the last `days` calendar days (index 0 = oldest day, index days-1 = today).
   */
  async getProjectFlagActivity(
    projectKey: string,
    days = 30
  ): Promise<Record<string, number[]>> {
    const safeDays = Math.max(1, Math.min(90, Math.trunc(days)));
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const windowStart = todayMidnight - (safeDays - 1) * DAY_MS;

    let entries: AuditLogEntry[] = [];

    if (this.config.mode === 'sandbox') {
      entries = sandboxEngine.getAuditLogs({
        kind: 'flag',
        scope: 'project',
        projectKey,
        after: windowStart,
        limit: 1000,
      });
    } else {
      const MAX_PAGES = 5;
      const PAGE_SIZE = 20;
      let before: number | undefined;
      try {
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const batch = await this.listAuditLogs({
            kind: 'flag',
            scope: 'project',
            projectKey,
            after: windowStart,
            before,
            limit: PAGE_SIZE,
          });
          if (batch.length === 0) break;
          entries.push(...batch);
          const oldest = batch[batch.length - 1]?.date;
          if (batch.length < PAGE_SIZE || !oldest || oldest <= windowStart) {
            break;
          }
          before = oldest;
        }
      } catch {
        // Gracefully degrade if token lacks auditlog scope or request fails
        return {};
      }
    }

    const byFlag: Record<string, number[]> = {};
    for (const entry of entries) {
      if (typeof entry.date !== 'number' || entry.date < windowStart) continue;
      const d = new Date(entry.date);
      const entryMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const bucketIdx = Math.round((entryMidnight - windowStart) / DAY_MS);
      if (bucketIdx < 0 || bucketIdx >= safeDays) continue;

      const flagKeys = new Set<string>();
      for (const res of entry.target?.resources || []) {
        const match = res.match(/(?:^|:)flag\/([^:;]+)/);
        if (match?.[1]) flagKeys.add(match[1]);
      }
      for (const flagKey of flagKeys) {
        if (!byFlag[flagKey]) {
          byFlag[flagKey] = new Array<number>(safeDays).fill(0);
        }
        byFlag[flagKey][bucketIdx] += 1;
      }
    }

    return byFlag;
  }

  async getAuditLogEntry(id: string): Promise<AuditLogEntry | undefined> {
    if (this.config.mode === 'sandbox') {
      return sandboxEngine.getAuditLogEntry(id);
    }
    return this.liveFetch<AuditLogEntry>(`/auditlog/${encodeURIComponent(id)}`);
  }
}
