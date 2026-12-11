# AGENT.md

Engineering guidelines, security invariants, and testing standards for this repository.

## Runtime & Stack

- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`@import "tailwindcss";` in `src/index.css`) + `lucide-react`.
- **Backend**: Express 4 (`server.ts`) running on port `3000` via `tsx server.ts` in dev and `node server.ts` in production (requires **Node.js `>=22.18.0`** declared in `package.json` `engines.node` for native TypeScript support), plus a unified Vercel Serverless Function entrypoint (`api/proxy.ts`) backed by `api/_lib/{providers,sessionCrypto,healthCheck,proxyHandler,securityHeaders}.ts`. `vercel.ts` (programmatic Vercel config, replacing static `vercel.json`) rewrites `/api/session`, `/api/health`, `/api/provider/*`, and legacy `/api/ld/*` through `api/proxy.ts` and generates deployment-aware CDN security headers from `api/_lib/securityHeaders.ts`.
- **ESM Compatibility (Vercel-Critical)**: Because `package.json` declares `"type": "module"`, all relative imports inside `api/` and `server.ts` MUST keep explicit `.js` extensions (e.g. `from './_lib/sessionCrypto.js'`) so Node.js ESM on Vercel never fails with `ERR_MODULE_NOT_FOUND` (`FUNCTION_INVOCATION_FAILED`).
- **Verification**: Always run `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), and `npm run test:coverage` (Vitest + tiered V8 coverage thresholds) after code changes.

## Architectural Invariants

1. **Multi-Provider Support & DNS-Pinned Outbound Connections (`api/_lib/providers.ts`, `src/config/providers.ts`)**
   - Built-in presets (`rest-v2`, `flagsmith`, `unleash`, `growthbook`, `split`) and custom providers are normalized and strictly validated on both client and server; `validateProviderConfigInput` MUST explicitly reject unknown `providerId`, invalid `region`, invalid `authHeaderName`, and invalid `authScheme` rather than silently defaulting.
   - Server-side `validateProviderBaseUrlSync` and `verifyPublicProviderHost` MUST run before every upstream call (health check, credential verification, and proxy request), and every outbound HTTPS request MUST dispatch through `pinnedHttpsFetch` with the returned `dnsCheck.addresses` so the socket connects strictly to the validated public IP(s) with TLS SNI (`servername`) and strict certificate verification (`rejectUnauthorized: true`, `agent: false`), preventing DNS rebinding.
   - Never auto-follow redirects (`redirect: 'manual'` / `node:https`) and reject `3xx` redirects with `502` (`unexpected_redirect`).
   - Restrict auth header names and schemes strictly to server-side allowlists (`buildProviderAuthHeaders`).

2. **Token Handling & Session Cryptography (Security-Critical)**
   - Never persist raw provider API keys (`apiKey`) to `localStorage`, `sessionStorage`, readable cookies, or logs.
   - Server-side sessions (`api/_lib/sessionCrypto.ts`) use **AES-256-GCM** with a fresh random 12-byte IV, **HKDF-SHA256** key derivation over `SESSION_SECRET` (supporting zero-downtime rotation via `SESSION_SECRET_KID` + `SESSION_SECRET_PREVIOUS` / `SESSION_SECRET_PREVIOUS_KID`), and AAD binding `v3`, `kid`, and effective `exp` (with transparent upgrade of legacy `v2` cookies).
   - **Production vs. Preview Cookies**:
     - Top-level HTTPS production (e.g. Vercel): `__Secure-ft_console_session` with `Path=/; HttpOnly; Secure; SameSite=Lax`.
     - Embedded cross-site HTTPS iframe preview: `__Secure-ft_console_session` with `Path=/; HttpOnly; Secure; SameSite=None; Partitioned` (plus in-memory sealed header fallback `X-FT-Session` when iframes block cookies; legacy `X-LD-Session` and `ld_console_session` cookies remain accepted for smooth migration).
     - Plain HTTP localhost: `ft_console_session` with `Path=/; HttpOnly; SameSite=Lax`.
   - **Session Lifetimes**: Default duration is **1 day**; "Session only" enforces a **12-hour server cap**; all sessions enforce a **7-day sliding idle timeout** (refreshed at most every 15m) and a **30-day hard lifetime cap** from `iat`.
   - **Multi-Tab Sync**: Use `BroadcastChannel('ft_console_session_sync')` in `WorkspaceContext.tsx` so disconnecting or expiring in one tab immediately flips sibling tabs to Sandbox. NEVER broadcast `sealedSession` tokens over `BroadcastChannel`; sibling tabs authenticate via the shared `HttpOnly` cookie jar. Validate `event.origin`, `senderId`, provider config, and bounded timestamps (`<= 31d`) on every incoming message.

3. **Proxy, CSRF, Rate-Limit & Header Hardening (`/api/provider/*`, `/api/ld/*`, `/api/session`)**
   - Browser requests to flag providers must always go through `/api/provider/*` (legacy `/api/ld/*` alias retained) — never call provider APIs directly from the browser.
   - Enforce `verifySameOriginRequest` on every `/api/session` and `/api/provider/*` request (including `GET`): require `X-Requested-With: ft-console` (legacy `ld-console` accepted), enforce exact `Origin`/`Referer` host match, and reject `Sec-Fetch-Site: cross-site` outside embedded preview contexts. Only trust `X-Forwarded-Proto` / `X-Forwarded-For` when running in a known proxy runtime or `TRUST_PROXY=true`.
   - Enforce `isAllowedProviderPath(method, decodedPath)` and `isUnsafeProxyPath` on every proxy request; reject full URLs, encoded traversal, and malformed percent-encoding; clamp query parameters via `clampProviderQueryParams`; pin upstream host resolution strictly from the server-sealed session.
   - Enforce sliding-window per-IP rate limits with bounded IP map pruning (`429` + `Retry-After`) on `POST /api/session`, `PATCH /api/session`, and proxy requests.
   - Enforce payload size limits: `2MB` Express JSON request limit (`413`) and `10MB` streaming upstream response cap (`MAX_PROXY_RESPONSE_BYTES` via `readResponseTextWithLimit` -> `502`).
   - Keep `Authorization`, `X-API-Key`, `Cookie`, and raw tokens strictly out of logs and error messages (`sanitizeErrorMessage`), and convert non-JSON HTML upstream error pages into clean JSON errors (`formatUpstreamNonJsonError`).
   - **401 / 403 / 429 Separation**: ONLY `401` clears the session cookie and forces disconnect. Never clear cookies on `403` (insufficient permissions) or `429` (rate limit).
   - Keep security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, production `HSTS`, and fail-closed `X-Frame-Options` / `CSP frame-ancestors`) synchronized between `server.ts` and `vercel.ts` via `api/_lib/securityHeaders.ts`. Production iframe embedding MUST remain denied by default and only allow explicitly validated `https://` origins from `ALLOWED_FRAME_ANCESTORS` when `ALLOW_EMBEDDED_IFRAME=true`.

4. **Pinned Environment Persistence**
   - Managed centrally via `src/utils/pinnedEnvsStorage.ts` and `WorkspaceContext.tsx`.
   - Stored in `localStorage` under `ft_pinned_envs:<projectId>` (keyed by `project._id || project.key`) with a compact `SameSite=Lax` cookie backup (`ft_pinned_envs`) and automatic migration from legacy `ld_pinned_envs` keys.
   - Always keep at least 1 environment pinned per project; default to `[project.environments[0]]` when no saved selection exists.
   - When pinning a newly created environment immediately after `createEnvironment` + `refreshProjects`, pass `force = true` to `pinEnvironment(key, true)` so stale closure state does not drop the new key.

5. **Provider REST API v2 Constraints**
   - **Flags list performance**: Always pass repeated `env` query params and `summary=1` (`client.listFlags(projectKey, envKeys, { archived: false, summary: true })`). Handle both full environment payloads and `_summary.variations` payloads in `FlagsListView.tsx`. Load archived flags (`filter=state:archived`) lazily only when the user switches to the Archived tab.
   - **Segments**: Strictly keep `limit=50` on `GET /segments/{projectKey}/{environmentKey}`.
   - **Flag maintainers**: Read `_maintainer` (falling back to `maintainer`) and `_maintainerTeam`. Never fabricate a creator/maintainer from `callerIdentity`.
   - **Semantic Patch**: Preserve `Content-Type: application/json; domain-model=launchdarkly.semanticpatch` through the proxy even if a browser appends `; charset=utf-8`.
   - **Audit Log (`GET` / `POST /api/v2/auditlog`)**:
     - Strictly clamp `limit` to `0..20`.
     - `POST /api/v2/auditlog` policy statements MUST include `"actions": ["*"]`.
     - Resource specifiers must use valid typed wildcards (e.g. `proj/<p>:env/<e>:flag/*` or `proj/<p>:env/<e>:segment/*`); never emit bare trailing `:*`.

6. **Audit Diff Isolation (`src/utils/auditDiff.ts`, `src/components/AuditDiffPanel.tsx`)**
   - Side-by-side JSON diffs and structured summaries must isolate the target environment/flag and suppress unrelated sibling-environment or volatile metadata noise (`_version`, sync timestamps, unchanged sibling environments) so only genuine edits highlight in red/green.
   - Resolve the prior snapshot from `previousVersion` (or alternate `previous` field) and fall back to the immediately preceding chronological audit entry for the same resource when full snapshots are missing.

7. **State, Async Hygiene & UI Architecture**
   - Keep `ToastContext.tsx` separate from `WorkspaceContext.tsx` so toast notifications do not trigger full-workspace re-renders.
   - Guard async loaders in views (`FlagsListView`, `AuditLogView`, `CommandPaletteModal`) with cancellation flags or monotonic request sequence refs so rapid project/filter switches cannot overwrite newer state with stale responses.
   - Use `src/utils/lazyWithRetry.ts` for lazy-loaded views/modals and `src/utils/queryCache.ts` for short-lived read caching (invalidate on mutations and sandbox resets).
   - Use Tailwind CSS utilities (no inline CSS files). Avoid `window.alert` and `window.open`.
   - Keep destructive or production flag mutations routed through `requestReviewAndSave` (`ReviewSaveModal.tsx`).
   - Preserve dual desktop/mobile responsiveness (`Sidebar`, `TopBar`, `MobileNavShell`) and fallback keys on user-editable lists (e.g. `rule._id || \`rule-${rIdx}\`` in `FlagTargetingTab.tsx` when editing JSON rules without `_id`).

8. **Automated Testing & Coverage Standards**
   - Test suite lives under `tests/` (`tests/api`, `tests/config`, `tests/utils`, `tests/services`, `tests/context`, `tests/components`) with shared setup in `tests/setup.ts` and `tests/testUtils.tsx` (`renderWithWorkspace` supports an optional `fetchImpl` override for live-session component tests, and resets sandbox + query cache state automatically).
   - Never weaken the enforced tiered V8 coverage thresholds in `vitest.config.ts`:
     - **Tier 1 — Core logic >= 90%** (statements, lines, functions): `api/**/*.ts`, `src/utils/**/*.ts`, `src/config/**/*.ts`, `src/services/**/*.ts`, `src/context/**/*.{ts,tsx}`.
     - **Tier 2 — React UI >= 75%** (statements, lines, functions): `src/components/**/*.{ts,tsx}`, `src/App.tsx`.
   - Keep `tests/` excluded from production Vite bundles (`dist/`) and never import from `tests/` inside `src/`, `api/`, or `server.ts`.
