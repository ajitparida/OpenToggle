// @vitest-environment node
import { execFileSync } from 'node:child_process';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleHealthCheckRequest } from '../../api/_lib/healthCheck';
import {
  buildDefaultServerProviderConfig,
  pinnedHttpsFetch,
  type PinnedHostAddress,
} from '../../api/_lib/providers';
import { handleProviderProxyRequest } from '../../api/_lib/proxyHandler';
import {
  CLIENT_CSRF_HEADER,
  CLIENT_CSRF_VALUE,
  createSessionPayload,
  DEV_SESSION_COOKIE_NAME,
  handleSessionRequest,
  sealSession,
} from '../../api/_lib/sessionCrypto';

interface CapturedHttpsCall {
  options: https.RequestOptions;
  body: string;
}

interface MockHttpsReply {
  statusCode: number;
  headers?: Record<string, string | string[] | undefined>;
  body?: string | Buffer;
  error?: Error;
}

function createFakeHttpsRequest(responder: (call: CapturedHttpsCall) => MockHttpsReply) {
  const calls: CapturedHttpsCall[] = [];

  const impl = ((
    options: https.RequestOptions,
    callback?: (res: http.IncomingMessage) => void
  ) => {
    const reqEmitter = new EventEmitter() as http.ClientRequest;
    const chunks: Buffer[] = [];
    reqEmitter.write = ((chunk: string | Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    }) as http.ClientRequest['write'];
    reqEmitter.destroy = ((err?: Error) => {
      if (err) {
        queueMicrotask(() => reqEmitter.emit('error', err));
      }
      return reqEmitter;
    }) as http.ClientRequest['destroy'];
    reqEmitter.end = (() => {
      const call: CapturedHttpsCall = {
        options,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      calls.push(call);

      const signal = options.signal;
      if (signal?.aborted) {
        queueMicrotask(() => reqEmitter.emit('error', new Error('aborted')));
        return reqEmitter;
      }

      const reply = responder(call);
      if (reply.error) {
        queueMicrotask(() => reqEmitter.emit('error', reply.error));
        return reqEmitter;
      }

      const stream = new PassThrough() as unknown as http.IncomingMessage;
      stream.statusCode = reply.statusCode;
      stream.headers = (reply.headers ?? {}) as http.IncomingHttpHeaders;
      queueMicrotask(() => {
        callback?.(stream);
        if (reply.body !== undefined) {
          (stream as unknown as PassThrough).end(reply.body);
        } else {
          (stream as unknown as PassThrough).end();
        }
      });
      return reqEmitter;
    }) as http.ClientRequest['end'];

    return reqEmitter;
  }) as unknown as typeof https.request;

  return { calls, impl };
}

describe('Real provider proxy integration & DNS-rebinding prevention', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.SESSION_SECRET = 'integration-test-primary-secret-at-least-32-chars!!';
    process.env.SESSION_SECRET_KID = 'k1';
    delete process.env.K_SERVICE;
    delete process.env.APP_URL;
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    delete process.env.ALLOW_EMBEDDED_IFRAME;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('prevents DNS rebinding by pinning the validated public IP onto node:https while preserving TLS SNI and hostname verification', async () => {
    // Simulate a DNS-rebinding attacker: first DNS lookup returns a public IP,
    // any subsequent DNS lookup would return the cloud metadata address 169.254.169.254.
    const lookupSpy = vi
      .spyOn(dns, 'lookup')
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValue([{ address: '169.254.169.254', family: 4 }] as never);

    const fakeHttps = createFakeHttpsRequest((call) => {
      // Simulate Node's net.connect invoking the custom lookup callback at socket-connect time
      const customLookup = call.options.lookup as unknown as (
        host: string,
        opts: { all?: boolean; family?: number },
        cb: (err: Error | null, addr: string | PinnedHostAddress[], family?: number) => void
      ) => void;
      expect(typeof customLookup).toBe('function');

      let resolvedSingle = '';
      customLookup('app.launchdarkly.com', {}, (err, addr) => {
        expect(err).toBeNull();
        resolvedSingle = String(addr);
      });
      expect(resolvedSingle).toBe('93.184.216.34');

      let resolvedAll: PinnedHostAddress[] = [];
      customLookup('app.launchdarkly.com', { all: true }, (err, addrs) => {
        expect(err).toBeNull();
        resolvedAll = addrs as PinnedHostAddress[];
      });
      expect(resolvedAll).toEqual([{ address: '93.184.216.34', family: 4 }]);

      return {
        statusCode: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-global-remaining': '100',
          'set-cookie': ['a=1', 'b=2'],
        },
        body: JSON.stringify({ items: [{ key: 'proj-pinned' }] }),
      };
    });
    vi.spyOn(https, 'request').mockImplementation(fakeHttps.impl);

    const payload = createSessionPayload(
      'api-pinned-token-123456',
      buildDefaultServerProviderConfig('rest-v2', 'us'),
      7
    );
    const cookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(payload)}`;

    const headers: Record<string, string | string[]> = {};
    let body = '';
    const res = {
      statusCode: 200,
      setHeader(k: string, v: string | string[]) {
        headers[k.toLowerCase()] = v;
      },
      end(chunk?: string) {
        body = chunk ?? '';
      },
    } as unknown as ServerResponse;

    await handleProviderProxyRequest(
      {
        method: 'GET',
        url: '/api/provider/projects',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
          cookie,
        },
        socket: { remoteAddress: '198.51.100.88' },
      } as unknown as IncomingMessage,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(body)).toEqual({ items: [{ key: 'proj-pinned' }] });

    // DNS was resolved strictly once during validation; outbound connection never re-resolved DNS
    expect(lookupSpy).toHaveBeenCalledTimes(1);
    expect(fakeHttps.calls).toHaveLength(1);
    const reqOpts = fakeHttps.calls[0].options;
    expect(reqOpts.hostname).toBe('app.launchdarkly.com');
    expect(reqOpts.servername).toBe('app.launchdarkly.com');
    expect(reqOpts.rejectUnauthorized).toBe(true);
    expect(reqOpts.agent).toBe(false);
    expect(reqOpts.port).toBe(443);
  });

  it('handles Headers/array headers, Buffer/Uint8Array bodies, 204 responses, and AbortSignal errors in pinnedHttpsFetch', async () => {
    const fakeHttps = createFakeHttpsRequest((call) => {
      if (call.options.path === '/empty') {
        return { statusCode: 204, headers: { 'x-multi': ['one', 'two'] } };
      }
      const reqHeaders = call.options.headers as Record<string, string | undefined> | undefined;
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ echoed: call.body, auth: reqHeaders?.authorization }),
      };
    });
    vi.spyOn(https, 'request').mockImplementation(fakeHttps.impl);

    const pinned: PinnedHostAddress[] = [{ address: '93.184.216.34', family: 4 }];

    const resHeadersObj = await pinnedHttpsFetch(
      'https://api.example.com:8443/echo',
      {
        method: 'POST',
        headers: new Headers({ authorization: 'Bearer tok' }),
        body: new Uint8Array(Buffer.from('{"ok":true}')),
      },
      pinned
    );
    expect(resHeadersObj.status).toBe(200);
    expect(await resHeadersObj.json()).toEqual({ echoed: '{"ok":true}', auth: 'Bearer tok' });
    expect(fakeHttps.calls[0].options.port).toBe(8443);

    const resTupleHeaders = await pinnedHttpsFetch(
      'https://api.example.com/empty',
      {
        method: 'DELETE',
        headers: [['x-test', '1']],
      },
      pinned
    );
    expect(resTupleHeaders.status).toBe(204);
    expect(resTupleHeaders.body).toBeNull();
    expect(resTupleHeaders.headers.get('x-multi')).toContain('one');

    // Aborted signal propagates signal.reason
    const controller = new AbortController();
    const timeoutReason = new DOMException('Request timed out', 'TimeoutError');
    controller.abort(timeoutReason);
    await expect(
      pinnedHttpsFetch(
        'https://api.example.com/slow',
        { method: 'GET', signal: controller.signal },
        pinned
      )
    ).rejects.toBe(timeoutReason);

    // Unsupported body type rejects cleanly
    await expect(
      pinnedHttpsFetch(
        'https://api.example.com/bad-body',
        { method: 'POST', body: new ReadableStream() },
        pinned
      )
    ).rejects.toThrow(/Unsupported outbound request body type/);
  });

  it('runs full Express HTTP integration flow: session creation, strict provider validation, proxied requests, cookie preservation on 403/429, and clearing on 401', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);

    let nextProxyStatus = 200;
    const seenPaths: string[] = [];
    const seenBodies: string[] = [];
    const fakeHttps = createFakeHttpsRequest((call) => {
      const p = String(call.options.path || '');
      seenPaths.push(p);
      seenBodies.push(call.body);

      if (p.includes('/caller-identity')) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'sec@acme.io', firstName: 'Sec', role: 'admin' }),
        };
      }
      if (p.includes('/public-ip-list')) {
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' };
      }
      if (nextProxyStatus === 302) {
        return { statusCode: 302, headers: { location: 'https://evil.example/steal' } };
      }
      if (nextProxyStatus !== 200) {
        return {
          statusCode: nextProxyStatus,
          headers: { 'content-type': 'application/json', 'retry-after': '15' },
          body: JSON.stringify({ code: 'err', message: `Upstream ${nextProxyStatus}` }),
        };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json', 'x-ratelimit-route-remaining': '88' },
        body: JSON.stringify({ ok: true, path: p }),
      };
    });
    vi.spyOn(https, 'request').mockImplementation(fakeHttps.impl);

    const app = express();
    app.use(express.json({ limit: '2mb', type: ['application/json', 'application/*+json'] }));
    app.all('/api/health', (req, res) => void handleHealthCheckRequest(req, res));
    app.all('/api/session', (req, res) => void handleSessionRequest(req, res));
    app.use('/api/provider', (req, res) =>
      void handleProviderProxyRequest(req, res, { expressParsed: true })
    );
    app.all('/api/*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('Pragma', 'no-cache');
      res.status(404).json({ code: 'not_found', message: 'API endpoint not found.' });
    });

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const baseHeaders = {
        origin: base,
        [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
      };

      // 1. Unknown provider ID rejected explicitly with 400 (never silently defaults)
      const badProvRes = await fetch(`${base}/api/session`, {
        method: 'POST',
        headers: { ...baseHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          apiKey: 'api-live-secret-123456',
          provider: { providerId: 'nonexistent-provider' },
        }),
      });
      expect(badProvRes.status).toBe(400);
      expect((await badProvRes.json()).code).toBe('invalid_provider_config');

      // 2. Invalid auth scheme rejected explicitly with 400
      const badAuthRes = await fetch(`${base}/api/session`, {
        method: 'POST',
        headers: { ...baseHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          apiKey: 'api-live-secret-123456',
          provider: { providerId: 'custom', apiBaseUrl: 'https://flags.acme.io', authScheme: 'Basic' },
        }),
      });
      expect(badAuthRes.status).toBe(400);

      // 3. Valid POST /api/session issues HttpOnly cookie
      const loginRes = await fetch(`${base}/api/session`, {
        method: 'POST',
        headers: { ...baseHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          apiKey: 'api-live-secret-123456',
          provider: { providerId: 'rest-v2', region: 'us' },
          rememberDays: 7,
        }),
      });
      expect(loginRes.status).toBe(200);
      const setCookie = loginRes.headers.get('set-cookie') || '';
      expect(setCookie).toContain('HttpOnly');
      const cookiePair = setCookie.split(';')[0];

      // 4. Bodyless POST key rotation does NOT attach fabricated "{}" body
      const rotRes = await fetch(`${base}/api/provider/projects/p1/environments/prod/apiKey`, {
        method: 'POST',
        headers: { ...baseHeaders, cookie: cookiePair },
      });
      expect(rotRes.status).toBe(200);
      expect(seenBodies[seenBodies.length - 1]).toBe('');

      // 5. Audit log POST clamps limit=999 -> limit=20 on Express
      const auditRes = await fetch(`${base}/api/provider/auditlog?limit=999`, {
        method: 'POST',
        headers: { ...baseHeaders, cookie: cookiePair, 'content-type': 'application/json' },
        body: JSON.stringify([{ effect: 'allow', resources: ['proj/p1:env/prod:flag/*'], actions: ['*'] }]),
      });
      expect(auditRes.status).toBe(200);
      expect(seenPaths[seenPaths.length - 1]).toContain('limit=20');

      // 6. Upstream 302 redirect is blocked with 502 unexpected_redirect
      nextProxyStatus = 302;
      const redirRes = await fetch(`${base}/api/provider/projects`, {
        headers: { ...baseHeaders, cookie: cookiePair },
      });
      expect(redirRes.status).toBe(502);
      expect((await redirRes.json()).code).toBe('unexpected_redirect');

      // 7. 403 and 429 preserve session cookie (no Set-Cookie clear header)
      nextProxyStatus = 403;
      const r403 = await fetch(`${base}/api/provider/projects`, {
        headers: { ...baseHeaders, cookie: cookiePair },
      });
      expect(r403.status).toBe(403);
      expect(r403.headers.get('set-cookie')).toBeNull();

      nextProxyStatus = 429;
      const r429 = await fetch(`${base}/api/provider/projects`, {
        headers: { ...baseHeaders, cookie: cookiePair },
      });
      expect(r429.status).toBe(429);
      expect(r429.headers.get('set-cookie')).toBeNull();
      expect(r429.headers.get('retry-after')).toBe('15');

      // 8. 401 clears the session cookie
      nextProxyStatus = 401;
      const r401 = await fetch(`${base}/api/provider/projects`, {
        headers: { ...baseHeaders, cookie: cookiePair },
      });
      expect(r401.status).toBe(401);
      expect(r401.headers.get('set-cookie')).toContain('Max-Age=0');

      // 9. Unknown /api/* route returns 404 JSON with no-store headers
      const r404 = await fetch(`${base}/api/does-not-exist`);
      expect(r404.status).toBe(404);
      expect(r404.headers.get('cache-control')).toContain('no-store');
      expect((await r404.json()).code).toBe('not_found');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('performs a real TLS handshake against a local HTTPS server verifying SNI, certificate hostname enforcement, DNS pinning, and redirect blocking', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-tls-test-'));
    const keyPath = path.join(tmpDir, 'server.key');
    const certPath = path.join(tmpDir, 'server.crt');

    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-nodes',
        '-subj',
        '/CN=api.pinned-test.example',
        '-addext',
        'subjectAltName=DNS:api.pinned-test.example',
      ],
      { stdio: 'pipe' }
    );

    const keyPem = fs.readFileSync(keyPath, 'utf8');
    const certPem = fs.readFileSync(certPath, 'utf8');

    const observedSnis: Array<string | false | null | undefined> = [];
    const observedHosts: Array<string | undefined> = [];
    const tlsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      const tlsSocket = req.socket as TLSSocket;
      observedSnis.push(tlsSocket.servername);
      observedHosts.push(req.headers.host);
      if (req.url === '/api/v2/flags/p1') {
        res.writeHead(302, { Location: 'https://evil.example/redirected' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sni: tlsSocket.servername, path: req.url }));
    });

    await new Promise<void>((resolve) => {
      tlsServer.listen(0, '127.0.0.1', () => resolve());
    });

    try {
      const { port: tlsPort } = tlsServer.address() as AddressInfo;
      const originalHttpsRequest = https.request.bind(https);
      const observedPinnedIps: string[] = [];

      // Intercept node:https solely to verify the pinned lookup output and route the real TLS
      // handshake to our ephemeral local HTTPS server while trusting its self-signed CA.
      // Hostname verification (rejectUnauthorized: true) and SNI run natively via Node TLS.
      vi.spyOn(https, 'request').mockImplementation(((
        options: https.RequestOptions,
        callback?: (res: http.IncomingMessage) => void
      ) => {
        expect(options.rejectUnauthorized).toBe(true);
        expect(options.agent).toBe(false);
        const customLookup = options.lookup as unknown as (
          host: string,
          opts: { all?: boolean },
          cb: (err: Error | null, addrs: PinnedHostAddress[]) => void
        ) => void;
        expect(typeof customLookup).toBe('function');
        customLookup(String(options.hostname), { all: true }, (err, addrs) => {
          expect(err).toBeNull();
          for (const entry of addrs) {
            observedPinnedIps.push(entry.address);
          }
        });

        const localLookup = ((
          _host: string,
          opts: { all?: boolean } | ((err: NodeJS.ErrnoException | null, addr: string, family: number) => void),
          cb?: (err: NodeJS.ErrnoException | null, addr: string | PinnedHostAddress[], family?: number) => void
        ) => {
          if (typeof opts === 'function') {
            opts(null, '127.0.0.1', 4);
            return;
          }
          if (opts?.all) {
            cb?.(null, [{ address: '127.0.0.1', family: 4 }]);
            return;
          }
          cb?.(null, '127.0.0.1', 4);
        }) as unknown as https.RequestOptions['lookup'];

        return originalHttpsRequest(
          {
            ...options,
            port: tlsPort,
            ca: certPem,
            lookup: localLookup,
          },
          callback
        );
      }) as unknown as typeof https.request);

      // 1. Real TLS request through handleProviderProxyRequest with DNS-rebinding simulation
      const lookupSpy = vi
        .spyOn(dns, 'lookup')
        .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
        .mockResolvedValue([{ address: '169.254.169.254', family: 4 }] as never);

      const customProvider = {
        ...buildDefaultServerProviderConfig('custom', 'custom'),
        apiBaseUrl: 'https://api.pinned-test.example',
        apiPathPrefix: '/api/v2',
      };
      const cookie = `${DEV_SESSION_COOKIE_NAME}=${sealSession(
        createSessionPayload('api-tls-secret-123456', customProvider, 7)
      )}`;

      const invokeProxy = async (urlPath: string) => {
        const resHeaders: Record<string, string | string[]> = {};
        let resBody = '';
        const res = {
          statusCode: 200,
          setHeader(k: string, v: string | string[]) {
            resHeaders[k.toLowerCase()] = v;
          },
          end(chunk?: string) {
            resBody = chunk ?? '';
          },
        } as unknown as ServerResponse;

        await handleProviderProxyRequest(
          {
            method: 'GET',
            url: urlPath,
            headers: {
              host: 'localhost:3000',
              origin: 'http://localhost:3000',
              [CLIENT_CSRF_HEADER]: CLIENT_CSRF_VALUE,
              cookie,
            },
            socket: { remoteAddress: '198.51.100.77' },
          } as unknown as IncomingMessage,
          res
        );
        return { statusCode: res.statusCode, headers: resHeaders, body: resBody };
      };

      const okReply = await invokeProxy('/api/provider/projects');
      expect(okReply.statusCode).toBe(200);
      expect(JSON.parse(okReply.body)).toEqual({
        ok: true,
        sni: 'api.pinned-test.example',
        path: '/api/v2/projects',
      });
      expect(lookupSpy).toHaveBeenCalledTimes(1);
      expect(observedPinnedIps).toEqual(['93.184.216.34']);
      expect(observedSnis).toContain('api.pinned-test.example');
      expect(observedHosts[0]).toContain('api.pinned-test.example');

      // 2. Real TLS redirect is never followed and yields 502 unexpected_redirect
      lookupSpy.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never);
      const redirectReply = await invokeProxy('/api/provider/flags/p1');
      expect(redirectReply.statusCode).toBe(502);
      expect(JSON.parse(redirectReply.body).code).toBe('unexpected_redirect');

      // 3. Mismatched hostname fails real Node TLS certificate identity verification
      await expect(
        pinnedHttpsFetch(
          'https://wrong-host.example/api/v2/projects',
          { method: 'GET' },
          [{ address: '93.184.216.34', family: 4 }]
        )
      ).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    } finally {
      await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
