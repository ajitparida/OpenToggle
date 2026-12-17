# Feature Toggle Console

A React + Express + Vercel Serverless feature toggle management console built for **LaunchDarkly REST API v2** (and LaunchDarkly-compatible custom HTTPS gateways), with experimental connection presets (**Flagsmith**, **Unleash**, **GrowthBook**, **Split / Harness FME**) through a hardened server-side proxy, plus an interactive local Sandbox mode.

## Features

- **Provider API Configuration**
  - **Full Support**: **LaunchDarkly REST API v2** (US & EU regions, semantic patch targeting, segments, contexts, audit logs) and **Custom Provider** endpoints implementing LaunchDarkly REST v2 schemas with custom HTTPS base URL, path prefix, auth header (`Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`), auth scheme (`Raw`, `Bearer`, `Token`, `Api-Key`), and optional API version header.
  - **Experimental Connection Presets**: Built-in URL and authentication header presets for **Flagsmith**, **Unleash**, **GrowthBook**, and **Split / Harness FME** (note: flag CRUD, targeting rules, and semantic patch workflows speak LaunchDarkly REST API v2 paths and schemas, so non-LaunchDarkly backends require an LD-compatible adapter/gateway for full console operations).
  - Backwards-compatible proxy routes (`/api/provider/*` and legacy `/api/ld/*`) and automatic session cookie upgrades (`v2` -> `v3`) ensure existing integrations keep working seamlessly.
- **Flags Matrix, Sparklines & Pin Environment Menu**
  - Starts with your project's first environment pinned for fast initial loading.
  - Use the **Pin Environment** menu in the Flags list header (or the `+` column header button) to search, toggle visibility for individual environments, show all, reset to 1, or create new environments.
  - Pinned environment selections are persisted per project ID in `localStorage` (`ft_pinned_envs:<projectId>`) with a compact `SameSite=Lax` cookie backup (with automatic migration from legacy keys).
  - Queries only pinned environments in lightweight summary mode (`env=...&summary=1`), incrementally fetches newly pinned columns without reloading the whole table, and loads archived flags on demand.
  - Includes 30-day **Activity Sparklines** per flag with hover tooltips, tokenized search (`status:on|off`, `is:temporary|permanent`, `kind:boolean`, `tag:...`), sorting, tag filtering, targeting status filters, lifecycle tabs (`Active`, `Temporary`, `Archived`), and bulk archive actions.
- **Flow-Chart Flag Targeting & Inspector**
  - Visual flow-chart targeting editor with a `Visual | JSON` switcher, live JSON schema validation, prerequisites (resolving variation IDs strictly against the target prerequisite flag), individual targets, targeting rules (saving granular Semantic Patch edits that preserve existing rule IDs), percentage rollouts, default rule, evaluation simulator, and floating `Review and save` workflow.
  - Synchronized pinned environment strip and collapsible right-hand inspector sidebar (plus mobile inspector sheet) with inline Description, Tags, SDK availability, and Permanent flag toggles.
- **Audiences, Change History & Side-by-Side Audit Diff**
  - Reusable **Segments** management and **Contexts** browser with live flag evaluation preview and sandbox context creation.
  - Date-grouped **Change history** (Audit Log) with resource/project/flag/environment/action/member filters, pagination (`Load older`), and a slide-over Change History drawer per flag.
  - **Side-by-side Split JSON Diff & Summary View** (`AuditDiffPanel`) that isolates the target environment and filters out unrelated sibling-environment metadata noise so only actual edits are highlighted in red/green, with one-click `Copy JSON`.
  - **Projects & Environments** management including guardrail configuration (`Critical`, `Require comments`, `Confirm changes`), SDK/Mobile key inspection, key rotation, and environment creation.
- **Live API Health & Session Lifecycle**
  - Real-time provider connectivity and latency indicator (`/api/health`) with browser offline/online detection, tab-visibility re-probing, and manual refresh.
  - Defaults to **1 day** persistence when connecting an API key (with **Session only** capped at 12 hours server-side, **7 days**, and **30 days** max lifetime).
  - Enforces a **7-day sliding idle timeout** and a **30-day hard total lifetime cap** from initial sign-in even across extensions.
  - Displays a calm **24-hour early expiration notice** that escalates to an urgent **5-minute live countdown** with one-click session extension (`+1d`, `+7d`, `+30d`).
  - Uses `BroadcastChannel` (`ft_console_session_sync`) with strict payload validation so disconnecting or expiring in one tab flips all other open tabs to Sandbox Mode immediately.
- **Responsive Shell & Keyboard Navigation**
  - Adaptive desktop `Sidebar` + `TopBar` and mobile `MobileTopHeader` + `MobileBottomTabBar` workspace sheet.
  - Global shortcuts: `Cmd+K` / `Ctrl+K` (Command Palette), `/` or `Cmd+/` (focus primary search, `Esc` to blur), `?` (Keyboard Shortcuts modal), `1`–`5` and `G` chords (`G F`, `G S`, `G C`, `G H`, `G P`).

## Security Model

### Encrypted Session Cookies & Cryptography

- Provider API keys and access tokens are **never** stored in `localStorage`, `sessionStorage`, or readable client cookies.
- Sessions are sealed server-side using **AES-256-GCM** with a fresh random **12-byte IV** per seal and 256-bit keys derived via **HKDF-SHA256** from `SESSION_SECRET` (never a raw hash).
- Each sealed cookie (`v3.<kid>.<exp>.<iv>.<tag>.<ciphertext>`) stores the verified provider configuration alongside the API key, binds version, key ID (`kid`), and effective expiry (`exp`) as **Additional Authenticated Data (AAD)**, and transparently upgrades legacy `v2` cookies on next request.
- Supports **zero-downtime key rotation** via `SESSION_SECRET` (`SESSION_SECRET_KID`) and `SESSION_SECRET_PREVIOUS` (`SESSION_SECRET_PREVIOUS_KID`). Cookies decrypted with the previous key are transparently re-sealed with the current primary key.

### Production vs. Preview Cookie Configuration

| Environment | Cookie Name | Attributes | Rationale |
| --- | --- | --- | --- |
| **Production HTTPS** (top-level, e.g. Vercel) | `__Secure-ft_console_session` | `Path=/; HttpOnly; Secure; SameSite=Lax` | Prevents cross-site cookie attachment by default while preserving top-level navigation. |
| **Embedded Iframe Preview** (cross-site HTTPS) | `__Secure-ft_console_session` | `Path=/; HttpOnly; Secure; SameSite=None; Partitioned` | Uses browser-enforced `Sec-Fetch-Dest: iframe` for partitioned cookies; the in-memory sealed header fallback (`X-FT-Session`) is restricted to AI Studio previews or explicit `ALLOW_EMBEDDED_TOKEN_FALLBACK=true`. |
| **Local HTTP Development** (`localhost`) | `ft_console_session` | `Path=/; HttpOnly; SameSite=Lax` | Browsers reject `Secure` and `__Secure-` cookies over plain HTTP. |

### Proxy, CSRF & Transport Hardening (`/api/provider/*` & `/api/session`)

- **Same-Origin & CSRF Protection**: All cookie-authenticated routes (`/api/session` and `/api/provider/*`, including `GET`) require the custom header `X-Requested-With: ft-console`, verify `Origin` (or `Referer` fallback) against the server host and HTTPS scheme, and reject `Sec-Fetch-Site: cross-site` outside explicitly allowed embedded previews.
- **Session Revocation & Serverless Secret Enforcement**: Every `v3` session carries a unique `jti` identifier. Signing out (`DELETE /api/session`) or receiving an upstream `401` revokes that `jti` in a bounded server-side revocation store so replayed session tokens are rejected on the active server instance (for multi-instance serverless revocation, back this with a shared store such as Redis). On Vercel (`VERCEL=1`) or when `REQUIRE_PERSISTENT_SESSION_SECRET=true`, `POST /api/session` fails closed with `503 session_secret_missing` unless `SESSION_SECRET` (16+ chars) is configured.
- **DNS-Pinned Outbound Connections & URL Validation**: Configurable provider URLs must use `https://`, resolve to public routable IPv4/IPv6 addresses (blocking loopback, RFC1918 private networks, CGNAT, link-local/cloud metadata ranges, 6to4/mapped private ranges, IP literals, and non-standard ports), and pin the validated IP directly onto the `node:https` socket (`pinnedHttpsFetch`) while preserving TLS hostname verification and SNI (`servername`) so DNS rebinding cannot redirect outbound traffic. Automatic redirects are disabled (`redirect: 'manual'`).
- **Strict Provider Validation, Path Allowlist & Header Pinning**: `validateProviderConfigInput` explicitly rejects unknown provider IDs and invalid authentication headers/schemes instead of silently falling back. `/api/provider/*` (and backwards-compatible `/api/ld/*`) only permits allowed feature flag management API routes, rejects path traversal, single-dot segments, and encoded URL tricks, re-validates the post-normalization URL path, clamps query parameters (`segments <= 50`, `auditlog <= 20`), and binds upstream host resolution strictly to the server-sealed session.
- **Zero Token Broadcast**: `BroadcastChannel` (`ft_console_session_sync`) synchronizes session metadata and disconnect events across tabs without ever broadcasting `sealedSession` tokens; sibling tabs authenticate via the shared `HttpOnly` cookie jar.
- **Rate Limiting & Payload Caps**: Sliding-window per-IP rate limits (using `X-Vercel-Forwarded-For` on Vercel or the rightmost `X-Forwarded-For` hop behind trusted proxies, never spoofable `X-Real-IP`) with strict LRU cap eviction protect `POST /api/session`, `PATCH /api/session`, and `/api/provider/*` (returning `429` + `Retry-After`). Request JSON bodies are capped at `2MB` (`413`) and upstream proxy responses are streamed with a strict `10MB` cap (`502`).
- **Security Headers & Credential-Free Logs**: Express (`server.ts`) and Vercel (`vercel.ts`) share `api/_lib/securityHeaders.ts` to enforce `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cache-Control: no-store, private` on `/api/*`, production `Strict-Transport-Security`, and a strict `Content-Security-Policy`. Framing is **denied by default** (`X-Frame-Options: DENY` and `frame-ancestors 'none'`). `Authorization`, `X-API-Key`, `Cookie`, and session headers are never logged; error messages are sanitized against credential patterns and non-JSON HTML upstream errors are safely formatted.
- **Distinct Status Handling**: Only **`401 Unauthorized`** revokes and clears the session cookie and forces disconnect. **`403 Forbidden`** (insufficient permissions) and **`429 Too Many Requests`** (rate limited) preserve the active session and surface clear feedback.

### Deployment-Aware Framing Policy (Vercel & Express)

Both Express (`server.ts`) and Vercel (`vercel.ts`, which replaces a static `vercel.json` so headers are evaluated at deploy/build time) use the same shared policy in `api/_lib/securityHeaders.ts`:

- **Default (Framing Denied)**: When `ALLOW_EMBEDDED_IFRAME` is unset or `false`, all routes emit `X-Frame-Options: DENY` and `Content-Security-Policy: ...; frame-ancestors 'none'`.
- **Trusted Embedded Iframes**: To allow embedding inside specific HTTPS parent applications, set **both** `ALLOW_EMBEDDED_IFRAME=true` **and** `ALLOWED_FRAME_ANCESTORS=https://portal.example.com` (comma- or space-separated explicit `https://` origins; no wildcards, paths, or `http://`). On **Vercel**, configure both variables in **Project Settings → Environment Variables** and **redeploy** so `vercel.ts` generates `Content-Security-Policy: ...; frame-ancestors 'self' https://portal.example.com` (omitting `X-Frame-Options` while keeping every other CSP directive intact).
- **Fail-Closed Safety**: Setting `ALLOW_EMBEDDED_IFRAME=true` without `ALLOWED_FRAME_ANCESTORS`—or supplying any invalid, wildcard, or non-HTTPS entry—keeps framing strictly denied (`X-Frame-Options: DENY` and `frame-ancestors 'none'`). (AI Studio preview runtimes automatically permit HTTPS preview framing without opening production deployments.)

### Environment Variables

See `.env.example` for all supported variables:

| Variable | Required | Description |
| --- | --- | --- |
| `SESSION_SECRET` | Required (Vercel / Prod) | 32+ random bytes (`openssl rand -base64 32`) derived via HKDF-SHA256 to seal session cookies across restarts/cold starts. Enforced (`503`) on `VERCEL=1` or when `REQUIRE_PERSISTENT_SESSION_SECRET=true`. |
| `REQUIRE_PERSISTENT_SESSION_SECRET` | Optional | Set to `true` on non-Vercel production servers to fail closed (`503`) if `SESSION_SECRET` is missing. |
| `SESSION_SECRET_KID` | Optional | Key identifier for `SESSION_SECRET` (defaults to `k1`). Bump on rotation. |
| `SESSION_SECRET_PREVIOUS` | Optional | Previous secret accepted during zero-downtime key rotation (auto re-seals under primary key). |
| `SESSION_SECRET_PREVIOUS_KID` | Optional | Optional key identifier for `SESSION_SECRET_PREVIOUS`. |
| `TRUST_PROXY` | Optional | Set to `true` **only** when self-hosting behind a trusted reverse proxy (nginx, ALB, Caddy) that rewrites `X-Forwarded-Proto` and `X-Forwarded-For`. |
| `ALLOW_EMBEDDED_IFRAME` | Optional | Set to `true` (paired with `ALLOWED_FRAME_ANCESTORS`) only if intentionally embedding production builds in trusted cross-site HTTPS iframes. |
| `ALLOW_EMBEDDED_TOKEN_FALLBACK` | Optional | Set to `true` alongside `ALLOW_EMBEDDED_IFRAME=true` only when embedded browsers block partitioned cookies and require the in-memory `X-FT-Session` fallback. |
| `ALLOWED_FRAME_ANCESTORS` | Optional | Comma- or space-separated list of explicit trusted `https://` parent origins for CSP `frame-ancestors` (required when `ALLOW_EMBEDDED_IFRAME=true` on Express & Vercel; redeploy Vercel after changes). |
| `FLAG_API_US_BASE_URL` / `FLAG_API_EU_BASE_URL` | Optional | Server-side HTTPS default base URL overrides for US/EU REST v2 presets. |
| `VITE_FLAG_API_US_URL` / `VITE_FLAG_API_EU_URL` | Optional | Client-side HTTPS default base URL overrides for US/EU REST v2 presets. |

### `SESSION_SECRET` Zero-Downtime Rotation Procedure

1. Generate a new 32-byte random secret:
   ```bash
   openssl rand -base64 32
   ```
2. In Vercel / server environment settings, copy the current `SESSION_SECRET` value into `SESSION_SECRET_PREVIOUS` (and optionally set `SESSION_SECRET_PREVIOUS_KID` to the old `SESSION_SECRET_KID`, default `k1`).
3. Set `SESSION_SECRET` to the newly generated secret and bump `SESSION_SECRET_KID` (for example, `k2`).
4. Deploy. Active sessions encrypted under the previous key decrypt seamlessly and are automatically re-sealed with the new primary key on their next request.
5. After the 30-day hard session cap elapses (or immediately if rotating due to suspected compromise), delete `SESSION_SECRET_PREVIOUS` and `SESSION_SECRET_PREVIOUS_KID` and redeploy.

## Runtime Requirements & Scripts

Requires **Node.js `>= 22.18.0`** (declared in `package.json` `engines.node`) for native TypeScript execution via `npm run start` (`node server.ts`). Local development (`npm run dev`) uses `tsx`.

```bash
npm install            # Install dependencies
npm run dev            # Start Express + Vite dev server on port 3000
npm run lint           # Type-check with tsc --noEmit
npm run test           # Run full Vitest test suite once
npm run test:watch     # Run Vitest in interactive watch mode
npm run test:coverage  # Run tests with V8 coverage & enforced thresholds
npm run build          # Build production client bundle into dist/
npm run start          # Start production server on port 3000 (Node.js >= 22.18.0)
```

## Automated Testing & Coverage

The repository includes a full-stack automated test suite built with **Vitest**, **@vitest/coverage-v8**, and **React Testing Library** (`jsdom`), configured in `vitest.config.ts`.

- **Test Suite (`tests/`)**: 18 test files covering 141 test cases across:
  - `tests/api/` — DNS-pinned HTTPS transport & DNS-rebinding regression tests, strict IPv6 global-unicast allowlist checks, real Express HTTP proxy integration tests, strict provider/auth validation, AES-256-GCM session crypto, key rotation, server-side revocation & serverless secret enforcement, CSRF/origin checks, LRU-capped rate limiting, deployment-aware security headers, health probes, and Vercel proxy routing.
  - `tests/config/` — Client provider registry, support levels, and defaults.
  - `tests/utils/` — Audit diff isolation, granular targeting rule patch diffing, prerequisite variation resolution, clipboard, flag lifecycle, keyboard shortcuts, lazy chunk retry, pinned env storage, and generation/namespace-isolated query cache.
  - `tests/services/` — Local sandbox engine and typed provider API client (`FlagApiClient`).
  - `tests/context/` — `ToastContext` and `WorkspaceContext` (live/sandbox transitions, session isolation, `BroadcastChannel` sync, shortcuts, environment pinning).
  - `tests/components/` — App shell, navigation, command palette, keyboard shortcuts modal, review-and-save modal, session expiry banner, flags list (including sandbox-to-live isolation) & sparklines, create flag drawer, flag detail tabs (targeting, variations, settings), segments, contexts, projects/environments, audit log/diff panel, and connection modal (including experimental provider badges).
- **Enforced Tiered V8 Coverage Thresholds** (statements, lines, functions):
  - **Core logic >= 90%**: `api/**/*.ts`, `src/utils/**/*.ts`, `src/config/**/*.ts`, `src/services/**/*.ts`, `src/context/**/*.{ts,tsx}`
  - **React UI >= 75%**: `src/components/**/*.{ts,tsx}`, `src/App.tsx`

## Project Structure

- `api/_lib/providers.ts` — Server-side provider presets, HTTPS/DNS SSRF validator, upstream response size limiter, HTML error sanitizer, and auth header builder.
- `api/_lib/sessionCrypto.ts` — Shared HKDF-SHA256 / AES-256-GCM session engine, key rotation, CSRF/same-origin checker, rate limiter, path allowlist, query clamping, and `/api/session` handler.
- `api/_lib/healthCheck.ts` — Provider-aware connectivity and latency health probe handler.
- `api/_lib/securityHeaders.ts` — Shared production security header builder and strict `ALLOWED_FRAME_ANCESTORS` parser used by both Express (`server.ts`) and Vercel (`vercel.ts`).
- `api/_lib/proxyHandler.ts` — Shared hardened provider REST API proxy logic used identically by Express and Vercel Serverless.
- `api/proxy.ts` — Unified Vercel Serverless entrypoint routing `/api/session`, `/api/health`, `/api/provider/*`, and legacy `/api/ld/*`.
- `vercel.ts` — Programmatic Vercel configuration generating deployment-aware CDN security headers, `/api/*` `no-store` headers, and API/SPA rewrites.
- `server.ts` — Express 4 server with shared security headers, `/api/session`, `/api/health`, `/api/provider/*`, legacy `/api/ld/*`, JSON error handling, and Vite middleware (dev) / `dist/` static hosting (prod).
- `src/config/providers.ts` — Client-side provider preset registry and auth configuration options.
- `src/context/ToastContext.tsx` — Dedicated toast notification provider and action hooks.
- `src/context/WorkspaceContext.tsx` — Global mode (sandbox/live), active provider configuration, session lifecycle, `BroadcastChannel` tab sync, API health monitoring, project/environment state, per-project pinned environments, keyboard shortcuts, command palette, and review-and-save modal state.
- `src/services/` — Typed provider REST client (`flagApiClient.ts`), local sandbox engine (`sandboxEngine.ts`), and seed data (`sandboxData.ts`).
- `src/utils/` — Audit diff engine (`auditDiff.ts`), pinned environment persistence (`pinnedEnvsStorage.ts`), query cache (`queryCache.ts`), lazy chunk retry (`lazyWithRetry.ts`), flag lifecycle helpers (`flagLifecycle.ts`), formatters (`formatters.ts`), keyboard helpers (`keyboard.ts`), clipboard utilities (`clipboard.ts`), and unmount-safe timer hook (`useSafeTimeout.ts`).
- `src/components/` — Modular UI views and modals (`FlagsListView`, `FlagListItem`, `FlagActivitySparkline`, `FlagDetailView`, `FlagTargetingTab`, `FlagVariationsTab`, `FlagSettingsTab`, `CreateFlagDrawer`, `AuditLogView`, `AuditDiffPanel`, `SegmentsView`, `ContextsView`, `ProjectsEnvsView`, `Sidebar`, `TopBar`, `MobileNavShell`, `ApiStatusIndicator`, `CommandPaletteModal`, `KeyboardShortcutsModal`, `ConnectionModal`, `SessionExpiryBanner`, `ReviewSaveModal`, `ToastContainer`).
- `tests/` & `vitest.config.ts` — Full-stack unit, API, context, and React UI test suite and tiered V8 coverage configuration.
- `TODO.md` — Tracked backlog of deferred optimizations and future enhancements.

## Roadmap / Deferred Optimizations

See [`TODO.md`](./TODO.md) for planned follow-up work, including server-managed shared read-only sessions with personal write-key elevation, public-deployment access gating, shared-read response caching, and distributed revocation/rate-limit storage for multi-instance serverless deployments.

## Legal, Compliance & Trademark Notice

- **Lawful BYO API Key Use**: Users authenticate with their own authorized personal or service API keys over HTTPS. Credentials are sealed solely inside an `HttpOnly` AES-256-GCM session cookie for proxying requests to the user's selected flag provider and are never stored in a database, shared across users, logged, or sent to third-party analytics or AI services.
- **Provider Terms of Service**: Only connect API tokens permitted by your organization and provider agreement. Do not share individual named-user API keys across multiple team members; if deploying a shared read-only mode in the future (`TODO.md`), use an authorized Service Token behind company authentication.
- **Privacy & Cookies**: Sets only strictly necessary authentication cookies (`__Secure-ft_console_session`) and minimal UI preference keys (`ft_pinned_envs`). Provider context/audit data remains ephemeral in memory and is never persisted server-side.
- **Trademark & Non-Affiliation**: Feature Toggle Console (OpenToggle) is an independent third-party REST API client and is not affiliated with, endorsed by, or sponsored by LaunchDarkly, Flagsmith, Unleash, GrowthBook, or Harness / Split. Product names are trademarks of their respective owners and are used solely to identify compatible API presets.
