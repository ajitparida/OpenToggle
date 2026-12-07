# Feature Toggle Console

A React + Express + Vercel Serverless feature toggle management console supporting configurable REST API providers (Standard REST v2, Flagsmith, Unleash, GrowthBook, Split / Harness FME, or any custom HTTPS flag provider) through a hardened server-side proxy, plus an interactive local Sandbox mode.

## Features

- **Multi-Provider API Configuration**
  - Connect to built-in provider presets (**Standard REST v2**, **Flagsmith**, **Unleash**, **GrowthBook**, **Split / Harness FME**) or configure a **Custom Provider** with any public HTTPS API Base URL, path prefix, authentication header (`Authorization`, `X-API-Key`, `Api-Key`, `X-Auth-Token`), auth scheme (`Raw`, `Bearer`, `Token`, `Api-Key`), and optional API version header.
  - Backwards-compatible proxy routes (`/api/provider/*` and legacy `/api/ld/*`) and automatic session cookie upgrades ensure existing integrations keep working seamlessly.
- **Flags Matrix & Pin Environment Menu**
  - Starts with your project's first environment pinned for fast initial loading.
  - Use the **Pin Environment** menu in the Flags list view header (or the `+` column header button) to search, toggle visibility for individual environments, show all, reset to 1, or create new environments.
  - Pinned environment selections are persisted per project ID in `localStorage` (`ft_pinned_envs:<projectId>`) with a compact `SameSite=Lax` cookie backup (with automatic migration from legacy keys).
  - Queries only pinned environments in lightweight summary mode (`env=...&summary=1`), incrementally fetches newly pinned columns without reloading the whole table, and loads archived flags on demand.
- **Flow-Chart Flag Targeting & Inspector**
  - Visual flow-chart targeting editor with a `Visual | JSON` switcher, prerequisites, individual targets, targeting rules, percentage rollouts, default rule, and floating `Review and save` workflow.
  - Synchronized pinned environment strip and collapsible right-hand inspector sidebar with inline Description, Tags, SDK availability, and Permanent flag toggles.
- **Audiences & Governance**
  - Reusable **Segments** management and **Contexts** browser with live flag evaluation preview.
  - Date-grouped **Change history** (Audit Log) with resource/project/flag/environment/action filters, member filtering, and expandable JSON details, plus a slide-over Change History drawer per flag.
  - **Projects & Environments** management including SDK/Mobile key inspection, key rotation, and environment creation.
- **Session Lifecycle & Multi-Tab Sync**
  - Defaults to **1 day** persistence when connecting an API key (with **Session only** capped at 12 hours server-side, **7 days**, and **30 days** max lifetime).
  - Enforces a **7-day sliding idle timeout** and a **30-day hard total lifetime cap** from initial sign-in even across extensions.
  - Displays a calm **24-hour early expiration notice** that escalates to an urgent **5-minute live countdown** with one-click session extension.
  - Uses `BroadcastChannel` (`ft_console_session_sync`) so disconnecting or expiring in one tab flips all other open tabs to Sandbox Mode immediately.
- **Quick Navigation**
  - Global `Cmd+K` / `Ctrl+K` command palette across flags, views, projects, environments, and actions.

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
| **Embedded Iframe Preview** (cross-site HTTPS) | `__Secure-ft_console_session` | `Path=/; HttpOnly; Secure; SameSite=None; Partitioned` | Required for third-party iframe previews (CHIPS partitioned cookie); pairs with an in-memory sealed header fallback when iframes block cookies. |
| **Local HTTP Development** (`localhost`) | `ft_console_session` | `Path=/; HttpOnly; SameSite=Lax` | Browsers reject `Secure` and `__Secure-` cookies over plain HTTP. |

### Proxy Hardening (`/api/provider/*` & `/api/session`)

- **SSRF & Upstream URL Validation**: Configurable provider URLs must use `https://`, resolve to public routable IPs (blocking loopback, RFC1918 private networks, link-local/cloud metadata ranges, IP literals, and non-standard ports), and disable automatic redirects (`redirect: 'manual'`).
- **Strict Path Allowlist & Header Pinning**: `/api/provider/*` (and backwards-compatible `/api/ld/*`) only permits allowed feature flag management API routes, rejects path traversal, restricts auth headers/schemes to strict allowlists, and binds upstream host resolution strictly to the server-sealed session.
- **Oracle Rate Limiting**: `POST /api/session` enforces a per-IP sliding-window rate limit (8 attempts per 5 minutes, returning `429` + `Retry-After`) so it cannot be abused to test stolen keys.
- **Credential-Free Logs**: `Authorization`, `X-API-Key`, `Cookie`, and session headers are never logged; error messages are sanitized against credential patterns before returning or logging.
- **Distinct Status Handling**: Only **`401 Unauthorized`** clears the session cookie and forces disconnect. **`403 Forbidden`** (insufficient permissions) and **`429 Too Many Requests`** (rate limited) preserve the active session and surface clear feedback.

### `SESSION_SECRET` Zero-Downtime Rotation Procedure

1. Generate a new 32-byte random secret:
   ```bash
   openssl rand -base64 32
   ```
2. In Vercel / server environment settings, copy the current `SESSION_SECRET` value into `SESSION_SECRET_PREVIOUS` (and optionally set `SESSION_SECRET_PREVIOUS_KID` to the old `SESSION_SECRET_KID`, default `k1`).
3. Set `SESSION_SECRET` to the newly generated secret and bump `SESSION_SECRET_KID` (for example, `k2`).
4. Deploy. Active sessions encrypted under the previous key decrypt seamlessly and are automatically re-sealed with the new primary key on their next request.
5. After the 30-day hard session cap elapses (or immediately if rotating due to suspected compromise), delete `SESSION_SECRET_PREVIOUS` and `SESSION_SECRET_PREVIOUS_KID` and redeploy.

## Scripts

```bash
npm install      # Install dependencies
npm run dev      # Start Express + Vite dev server on port 3000
npm run lint     # Type-check with tsc --noEmit
npm run build    # Build production client bundle into dist/
npm run start    # Start production server on port 3000
```

## Project Structure

- `api/_lib/providers.ts` — Server-side provider presets, HTTPS/DNS SSRF validator, and auth header builder.
- `api/_lib/sessionCrypto.ts` — Shared HKDF-SHA256 / AES-256-GCM session engine, key rotation, rate limiter, path allowlist, and `/api/session` handler.
- `api/_lib/healthCheck.ts` — Provider-aware connectivity and latency health probe handler.
- `api/proxy.ts` — Unified Vercel Serverless entrypoint handling `/api/session`, `/api/health`, `/api/provider/*`, and legacy `/api/ld/*`.
- `server.ts` — Express 4 server with `/api/session`, `/api/health`, `/api/provider/*`, legacy `/api/ld/*`, and Vite middleware (dev) / `dist/` static hosting (prod).
- `src/config/providers.ts` — Client-side provider preset registry and auth configuration options.
- `src/context/WorkspaceContext.tsx` — Global mode (sandbox/live), active provider configuration, session lifecycle, `BroadcastChannel` tab sync, project/environment state, per-project pinned environments, command palette, review-and-save modal, and toasts.
- `src/services/flagApiClient.ts` — Provider-agnostic typed feature toggle REST API client with response normalization, pagination, patch helpers, and sandbox routing.
- `src/components/` — Modular UI views (`FlagsListView`, `FlagDetailView`, `FlagTargetingTab`, `AuditLogView`, `SegmentsView`, `ContextsView`, `ProjectsEnvsView`, `Sidebar`, `CommandPaletteModal`, `ConnectionModal`, `SessionExpiryBanner`, `ReviewSaveModal`, `CreateFlagDrawer`).
