import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureFlagClient, FlagApiError } from '../../src/services/flagApiClient';
import { buildDefaultProviderConfig } from '../../src/config/providers';
import { sandboxEngine } from '../../src/services/sandboxEngine';

function makeResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  const status = init.status ?? 200;
  const isText = typeof body === 'string';
  const payload = body === undefined || status === 204 ? null : isText ? body : JSON.stringify(body);
  const headers = new Headers(init.headers);
  if (!headers.has('content-type') && payload !== null) {
    headers.set('content-type', isText ? 'text/plain' : 'application/json');
  }
  return new Response(payload, { status, headers });
}

describe('FeatureFlagClient', () => {
  beforeEach(() => {
    sandboxEngine.reset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Sandbox mode delegation', () => {
    it('delegates all CRUD, contexts, segments, and audit operations to sandboxEngine', async () => {
      const client = new FeatureFlagClient({ mode: 'sandbox', region: 'us' });

      const projects = await client.listProjects();
      expect(projects.length).toBeGreaterThanOrEqual(2);
      const projKey = projects[0].key;
      const envKey = projects[0].environments[0].key;

      const createdProj = await client.createProject({
        key: 'client-sb-proj',
        name: 'Client Sandbox',
        tags: ['t1'],
      });
      await client.patchProject(createdProj.key, [{ op: 'replace', path: '/name', value: 'Updated SB' }]);

      const createdEnv = await client.createEnvironment(createdProj.key, {
        key: 'qa',
        name: 'QA',
        color: '405BFF',
        defaultTtl: 0,
        requireComments: false,
        confirmChanges: false,
        critical: false,
      });
      await client.patchEnvironment(createdProj.key, createdEnv.key, [{ op: 'replace', path: '/name', value: 'QA 2' }]);
      await client.rotateEnvironmentKey(createdProj.key, createdEnv.key, 'apiKey');
      await client.deleteEnvironment(createdProj.key, createdEnv.key);
      await client.deleteProject(createdProj.key);

      const activeFlags = await client.listFlags(projKey, envKey, { archived: false });
      const archivedFlags = await client.listFlags(projKey, envKey, { archived: true });
      const allFlags = await client.listFlags(projKey);
      expect(allFlags.length).toBe(activeFlags.length + archivedFlags.length);

      const newFlag = await client.createFlag(projKey, {
        key: 'client-flag',
        name: 'Client Flag',
        description: '',
        temporary: false,
        tags: [],
        variations: [{ value: true }, { value: false }],
        defaults: { onVariation: 0, offVariation: 1 },
        clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
      });
      expect((await client.getFlag(projKey, newFlag.key)).key).toBe('client-flag');
      await client.semanticPatchFlag(projKey, newFlag.key, envKey, [{ kind: 'turnFlagOn' }], 'on');
      await client.jsonPatchFlag(projKey, newFlag.key, [{ op: 'replace', path: '/description', value: 'd' }]);
      await client.deleteFlag(projKey, newFlag.key);

      const seg = await client.createSegment(projKey, envKey, {
        key: 'client-seg',
        name: 'Client Seg',
        description: '',
        tags: [],
      });
      expect((await client.listSegments(projKey, envKey)).some((s) => s.key === seg.key)).toBe(true);
      await client.updateSegment(projKey, envKey, seg.key, { name: 'Client Seg 2' });
      await client.deleteSegment(projKey, envKey, seg.key);

      const ctx = await client.createSandboxContext(projKey, envKey, {
        key: 'ctx-sb-1',
        kind: 'user',
        name: 'Sandbox User',
        attributes: { role: 'tester' },
      });
      expect((await client.listContexts(projKey, envKey, 'tester')).some((c) => c.key === ctx.key)).toBe(true);
      expect((await client.listContexts(projKey, envKey)).length).toBeGreaterThan(0);

      const logs = await client.listAuditLogs({ projectKey: projKey, limit: 5 });
      expect(logs.length).toBeGreaterThan(0);
      expect((await client.getAuditLogEntry(logs[0]._id))?._id).toBe(logs[0]._id);

      const activity = await client.getProjectFlagActivity(projKey, 14);
      expect(typeof activity).toBe('object');
    });
  });

  describe('Live mode session, health, headers, errors, and pagination', () => {
    const provider = buildDefaultProviderConfig('rest-v2', 'us');

    it('manages sessions (get, create, extend, clear) and sanitizes HTML error pages', async () => {
      const onSessionExpired = vi.fn();
      const client = new FeatureFlagClient({
        mode: 'live',
        region: 'us',
        provider,
        sealedSession: 'sealed-token-1',
        onSessionExpired,
      });

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(makeResponse({ connected: true, persistentSecretConfigured: true }))
        .mockResolvedValueOnce(makeResponse({}, { status: 500 }))
        .mockResolvedValueOnce(makeResponse({ connected: true, expiresAt: Date.now() + 86400000 }))
        .mockResolvedValueOnce(makeResponse('<html><body><h1>403 Forbidden</h1></body></html>', { status: 403, headers: { 'content-type': 'text/html' } }))
        .mockResolvedValueOnce(makeResponse({ connected: true, expiresAt: Date.now() + 172800000 }))
        .mockResolvedValueOnce(makeResponse({ code: 'session_expired', message: 'Expired' }, { status: 401 }))
        .mockResolvedValueOnce(makeResponse({ connected: false }));

      expect((await client.getSession()).connected).toBe(true);
      expect((await client.getSession()).connected).toBe(false);

      const created = await client.createSession('api-secret', provider, 7);
      expect(created.connected).toBe(true);

      await expect(client.createSession('bad', provider, 1)).rejects.toMatchObject({
        name: 'FlagApiError',
        status: 403,
      });

      const extended = await client.extendSession(30);
      expect(extended.connected).toBe(true);

      await expect(client.extendSession(7)).rejects.toBeInstanceOf(FlagApiError);
      expect(onSessionExpired).toHaveBeenCalledWith({ code: 'session_expired', message: 'Expired' });

      await client.clearSession();
      expect(fetchSpy).toHaveBeenCalledTimes(7);
    });

    it('runs checkApiHealth across operational, HTTP error, offline, and AbortError paths', async () => {
      const onApiLatency = vi.fn();
      const client = new FeatureFlagClient({
        mode: 'live',
        region: 'us',
        provider,
        sealedSession: 'sealed-1',
        onApiLatency,
      });

      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          makeResponse({
            ok: true,
            status: 'operational',
            latencyMs: 42,
            httpStatus: 200,
            endpoint: '/api/v2/caller-identity',
            host: 'app.launchdarkly.com',
          })
        )
        .mockResolvedValueOnce(makeResponse({ message: 'Rate limited' }, { status: 429 }))
        .mockRejectedValueOnce(new TypeError('Network failure'))
        .mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));

      const okHealth = await client.checkApiHealth();
      expect(okHealth.ok).toBe(true);
      expect(okHealth.status).toBe('operational');
      expect(okHealth.latencyMs).toBe(42);

      const errHealth = await client.checkApiHealth();
      expect(errHealth.ok).toBe(false);
      expect(errHealth.status).toBe('degraded');
      expect(errHealth.message).toBe('Rate limited');

      const netHealth = await client.checkApiHealth();
      expect(netHealth.ok).toBe(false);
      expect(netHealth.status).toBe('unreachable');

      await expect(client.checkApiHealth()).rejects.toThrow(/Aborted/);
      expect(onApiLatency).toHaveBeenCalledTimes(3);
    });

    it('handles liveFetch callbacks (session refresh, rate limits, latency, 401/403/404/429/500)', async () => {
      const onRateLimit = vi.fn();
      const onSessionExpired = vi.fn();
      const onSessionRefreshed = vi.fn();
      const onApiLatency = vi.fn();

      const client = new FeatureFlagClient({
        mode: 'live',
        region: 'us',
        provider,
        sealedSession: 'sealed-abc',
        onRateLimit,
        onSessionExpired,
        onSessionRefreshed,
        onApiLatency,
      });

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          makeResponse(
            { key: 'my-flag', name: 'My Flag' },
            {
              status: 200,
              headers: {
                'x-ft-session-refresh': 'sealed-new',
                'x-ft-session-expires-at': '1800000000000',
                'x-ratelimit-route-remaining': '9',
                'x-ratelimit-global-remaining': '99',
                'x-ratelimit-reset': '1800000005000',
              },
            }
          )
        )
        .mockResolvedValueOnce(makeResponse(undefined, { status: 204 }))
        .mockResolvedValueOnce(makeResponse({ code: 'unauthorized', message: 'Invalid token' }, { status: 401 }))
        .mockResolvedValueOnce(makeResponse({ code: 'forbidden', message: 'Missing write scope' }, { status: 403 }))
        .mockResolvedValueOnce(makeResponse('', { status: 404 }))
        .mockResolvedValueOnce(makeResponse('', { status: 429 }))
        .mockResolvedValueOnce(makeResponse('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }));

      const flag = await client.getFlag('proj', 'my-flag');
      expect(flag.key).toBe('my-flag');
      expect(onSessionRefreshed).toHaveBeenCalledWith({
        expiresAt: 1800000000000,
        sealedSession: 'sealed-new',
      });
      expect(onRateLimit).toHaveBeenCalledWith({
        routeRemaining: 9,
        globalRemaining: 99,
        resetAt: 1800000005000,
      });

      // Verify X-Requested-With and X-FT-Session headers sent
      const reqHeaders = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(reqHeaders['X-Requested-With']).toBe('ft-console');
      expect(reqHeaders['X-FT-Session']).toBe('sealed-abc');

      // 204 delete
      await client.deleteFlag('proj', 'my-flag');

      // 401 triggers onSessionExpired
      await expect(client.getFlag('proj', 'x')).rejects.toMatchObject({ status: 401 });
      expect(onSessionExpired).toHaveBeenCalledTimes(1);

      // 403 does NOT trigger onSessionExpired
      await expect(client.getFlag('proj', 'x')).rejects.toThrow(/Access denied by LaunchDarkly/i);
      expect(onSessionExpired).toHaveBeenCalledTimes(1);

      // 404, 429, 502
      await expect(client.getFlag('proj', 'x')).rejects.toThrow(/404/);
      await expect(client.getFlag('proj', 'x')).rejects.toThrow(/rate limit/i);
      await expect(client.getFlag('proj', 'x')).rejects.toThrow(/HTTP 502/);
    });

    it('handles live pagination and CRUD for projects, flags, segments, contexts, and audit logs', async () => {
      const client = new FeatureFlagClient({ mode: 'live', region: 'us', provider });

      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // 1. listProjects with 2 pages + separate env fetch
      fetchSpy
        .mockResolvedValueOnce(
          makeResponse({
            items: [{ key: 'p1', name: 'P1', environments: { items: [{ key: 'prod', name: 'Prod' }] } }],
            _links: { next: { href: '/api/v2/projects?offset=1' } },
          })
        )
        .mockResolvedValueOnce(
          makeResponse({
            items: [{ key: 'p2', name: 'P2' }],
          })
        )
        .mockResolvedValueOnce(makeResponse({ items: [{ key: 'dev', name: 'Dev' }] }));

      const projects = await client.listProjects();
      expect(projects).toHaveLength(2);
      expect(projects[0].environments[0].key).toBe('prod');
      expect(projects[1].environments[0].key).toBe('dev');

      // 2. Project & Environment CRUD
      fetchSpy
        .mockResolvedValueOnce(makeResponse({ key: 'p3', name: 'P3', environments: { items: [] } }))
        .mockResolvedValueOnce(makeResponse({ key: 'p3', name: 'P3b', environments: [] }))
        .mockResolvedValueOnce(makeResponse(undefined, { status: 204 }))
        .mockResolvedValueOnce(makeResponse({ key: 'qa', name: 'QA' }))
        .mockResolvedValueOnce(makeResponse({ key: 'qa', name: 'QA2' }))
        .mockResolvedValueOnce(makeResponse({ key: 'qa', apiKey: 'sdk-new' }))
        .mockResolvedValueOnce(makeResponse(undefined, { status: 204 }));

      await client.createProject({ key: 'p3', name: 'P3', tags: [] });
      await client.patchProject('p3', [{ op: 'replace', path: '/name', value: 'P3b' }]);
      await client.deleteProject('p3');
      await client.createEnvironment('p1', {
        key: 'qa',
        name: 'QA',
        color: '405BFF',
        defaultTtl: 0,
        requireComments: false,
        confirmChanges: false,
        critical: false,
      });
      await client.patchEnvironment('p1', 'qa', [{ op: 'replace', path: '/name', value: 'QA2' }]);
      await client.rotateEnvironmentKey('p1', 'qa', 'apiKey');
      await client.deleteEnvironment('p1', 'qa');

      // 3. listFlags with totalCount offset pagination + create/semanticPatch/jsonPatch
      fetchSpy
        .mockResolvedValueOnce(
          makeResponse({
            items: [{ key: 'f1', name: 'F1' }],
            totalCount: 2,
          })
        )
        .mockResolvedValueOnce(
          makeResponse({
            items: [{ key: 'f2', name: 'F2' }],
            totalCount: 2,
          })
        )
        .mockResolvedValueOnce(makeResponse({ key: 'f3', name: 'F3' }))
        .mockResolvedValueOnce(makeResponse({ key: 'f3', name: 'F3' }))
        .mockResolvedValueOnce(makeResponse({ key: 'f3', name: 'F3' }));

      const flags = await client.listFlags('p1', ['prod'], { archived: true, summary: true });
      expect(flags.map((f) => f.key)).toEqual(['f1', 'f2']);
      expect(flags[0].archived).toBe(true);

      await client.createFlag('p1', {
        key: 'f3',
        name: 'F3',
        description: '',
        temporary: false,
        tags: [],
        variations: [{ value: true }, { value: false }],
        defaults: { onVariation: 0, offVariation: 1 },
        clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
      });
      await client.semanticPatchFlag('p1', 'f3', 'prod', [{ kind: 'turnFlagOn' }], 'go live');
      await client.jsonPatchFlag('p1', 'f3', [{ op: 'replace', path: '/name', value: 'F3+' }], 'rename');

      // 4. Segments pagination + clampPathLimit + CRUD
      fetchSpy
        .mockResolvedValueOnce(
          makeResponse({
            items: [{ key: 's1', name: 'S1' }],
            _links: { next: { href: '/api/v2/segments/p1/prod?limit=999&offset=1' } },
          })
        )
        .mockResolvedValueOnce(makeResponse({ items: [{ key: 's2', name: 'S2' }] }))
        .mockResolvedValueOnce(makeResponse({ key: 's3', name: 'S3' }))
        .mockResolvedValueOnce(makeResponse({ key: 's3', name: 'S3+' }))
        .mockResolvedValueOnce(makeResponse(undefined, { status: 204 }));

      const segs = await client.listSegments('p1', 'prod', { limit: 100 });
      expect(segs.map((s) => s.key)).toEqual(['s1', 's2']);
      await client.createSegment('p1', 'prod', { key: 's3', name: 'S3', description: '', tags: [] });
      await client.updateSegment('p1', 'prod', 's3', {
        name: 'S3+',
        description: 'd',
        tags: ['t'],
        included: ['u1'],
        excluded: [],
        rules: [],
      });
      await client.deleteSegment('p1', 'prod', 's3');

      // 5. Contexts search normalization
      fetchSpy.mockResolvedValueOnce(
        makeResponse({
          items: [
            {
              id: 'c1',
              lastSeen: 1700000000000,
              context: { key: 'u1', kind: 'user', name: 'Alice', plan: 'pro' },
            },
          ],
        })
      );
      const ctxs = await client.listContexts('p1', 'prod', 'Alice');
      expect(ctxs[0]).toMatchObject({ key: 'u1', kind: 'user', name: 'Alice', attributes: { plan: 'pro' } });

      // 6. Audit logs POST -> 403 fallback to GET + getAuditLogEntry + getProjectFlagActivity
      const now = Date.now();
      fetchSpy
        .mockResolvedValueOnce(makeResponse({ message: 'Forbidden' }, { status: 403 }))
        .mockResolvedValueOnce(
          makeResponse({
            items: [
              { _id: 'a1', kind: 'flag', date: now, name: 'F1', shortDescription: 'on', target: { name: 'F1', resources: ['proj/p1:env/prod:flag/f1'] } },
              { _id: 'a2', kind: 'segment', date: now, name: 'S1', shortDescription: 'seg' },
            ],
          })
        )
        .mockResolvedValueOnce(makeResponse({ _id: 'a1', kind: 'flag', date: now, name: 'F1', shortDescription: 'on' }))
        .mockResolvedValueOnce(
          makeResponse({
            items: [
              { _id: 'a1', kind: 'flag', date: now, name: 'F1', shortDescription: 'on', target: { name: 'F1', resources: ['proj/p1:env/prod:flag/f1'] } },
            ],
          })
        );

      const logs = await client.listAuditLogs({
        scope: 'environment',
        projectKey: 'p1',
        environmentKey: 'prod',
        kind: 'flag',
        q: 'F1',
      });
      expect(logs).toHaveLength(1);
      expect((await client.getAuditLogEntry('a1'))?._id).toBe('a1');

      const activity = await client.getProjectFlagActivity('p1', 7);
      expect(activity.f1?.reduce((a, b) => a + b, 0)).toBe(1);
    });
  });
});
