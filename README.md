# LaunchDarkly Feature Management Console

A React + Express + Vercel Serverless feature management console modeled after LaunchDarkly's web experience. Connect directly to your LaunchDarkly account (US or EU) via REST API v2 through a hardened server-side proxy, or explore all workflows immediately in the interactive local Sandbox mode.

## Features

- **Flags Matrix & Pin Environment Menu**
  - Starts with your project's first environment pinned for fast initial loading.
  - Use the **Pin Environment** menu in the Flags list view header (or the `+` column header button) to search, toggle visibility for individual environments, show all, reset to 1, or create new environments.
  - Pinned environment selections are persisted per project ID in `localStorage` (`ld_pinned_envs:<projectId>`) with a compact `SameSite=Lax` cookie backup.
  - Queries only pinned environments in lightweight summary mode (`env=...&summary=1`), incrementally fetches newly pinned columns without reloading the whole table, and loads archived flags on demand.
- **Flow-Chart Flag Targeting & Inspector**
  - Visual flow-chart targeting editor with a `Visual | JSON` switcher, prerequisites, individual targets, targeting rules, percentage rollouts, default rule, and floating `Review and save` workflow.
  - Synchronized pinned environment strip and collapsible right-hand inspector sidebar with inline Description, Tags, SDK availability, and Permanent flag toggles.
- **Audiences & Governance**
  - Reusable **Segments** management and **Contexts** browser with live flag evaluation preview.
  - Date-grouped **Change history** (Audit Log) with resource/project/flag/environment/action filters, member filtering, and expandable JSON details, plus a slide-over Change History drawer per flag.
  - **Projects & Environments** management including SDK/Mobile key inspection, key rotation, and environment creation.
- **Session Lifecycle & Multi-Tab Sync**
  - Defaults to **1 day** persistence when connecting a token (with **Session only** capped at 12 hours server-side, **7 days**, and **30 days** max lifetime).
  - Enforces a **7-day sliding idle timeout** and a **30-day hard total lifetime cap** from initial sign-in even across extensions.
  - Displays a calm **24-hour early expiration notice** that escalates to an urgent **5-minute live countdown** with one-click session extension.
  - Uses `BroadcastChannel` so disconnecting or expiring in one tab flips all other open tabs to Sandbox Mode immediately.
- **Quick Navigation**
  - Global `Cmd+K` / `Ctrl+K` command palette across flags, views, projects, environments, and actions.

## Security Model

### Encrypted Session Cookies & Cryptography

- LaunchDarkly Personal or Service Access Tokens are **never** stored in `localStorage`, `sessionStorage`, or readable client cookies.
- Sessions are sealed server-side using **AES-256-GCM** with a fresh random **12-byte IV** per seal and 256-bit keys derived via **HKDF-SHA256** from `SESSION_SECRET` (never a raw hash).
- Each sealed cookie (`v2.<kid>.<exp>.<iv>.<tag>.<ciphertext>`) binds the cookie version (`v2`), key ID (`kid`), and effective expiry (`exp`) as **Additional Authenticated Data (AAD)** and verifies that outer AAD metadata matches the decrypted payload.
- Supports **zero-downtime key rotation** via `SESSION_SECRET` (`SESSION_SECRET_KID`) and `SESSION_SECRET_PREVIOUS` (`SESSION_SECRET_PREVIOUS_KID`). Cookies decrypted with the previous key are transparently re-sealed with the current primary key.

### Production vs. Preview Cookie Configuration

| Environment | Cookie Name | Attributes | Rationale |
| --- | --- | --- | --- |
| **Production HTTPS** (top-level, e.g. Vercel) | `__Secure-ld_console_session` | `Path=/; HttpOnly; Secure; SameSite=Lax` | Prevents cross-site cookie attachment by default while preserving top-level navigation. |
| **Embedded Iframe Preview** (cross-site HTTPS) | `__Secure-ld_console_session` | `Path=/; HttpOnly; Secure; SameSite=None; Partitioned` | Required for third-party iframe previews (CHIPS partitioned cookie); pairs with an in-memory sealed header fallback when iframes block cookies. |
| **Local HTTP Development** (`localhost`) | `ld_console_session` | `Path=/; HttpOnly; SameSite=Lax` | Browsers reject `Secure` and `__Secure-` cookies over plain HTTP. |

### Proxy Hardening (`/api/ld/*` & `/api/session`)

- **Strict Path Allowlist & Host Pinning**: `/api/ld/*` only permits the specific LaunchDarkly REST API v2 routes used by this console, rejects full URLs or path traversal, and pins the upstream host (`https://app.launchdarkly.com` or `https://app.eu.launchdarkly.com`) strictly from the sealed session's `region` (ignoring client `X-LD-Region` overrides).
- **Oracle Rate Limiting**: `POST /api/session` enforces a per-IP sliding-window rate limit (8 attempts per 5 minutes, returning `429` + `Retry-After`) so it cannot be abused to test stolen tokens. *(Note: On serverless deployments, in-memory rate limiting is per warm instance; attach an external KV/Redis store if strict global enforcement across cold starts is needed.)*
- **Credential-Free Logs**: `Authorization`, `Cookie`, and session headers are never logged; error messages are sanitized against token and `Bearer` patterns before returning or logging.
- **Distinct Status Handling**: Only **`401 Unauthorized`** clears the session cookie and forces disconnect. **`403 Forbidden`** (insufficient permissions) and **`429 Too Many Requests`** (rate limited) preserve the active session and surface clear feedback.

### Threat Model

- **XSS (Cross-Site Scripting)**: `HttpOnly` prevents `document.cookie` exfiltration of the raw LaunchDarkly token. However, malicious JS running in-origin could still invoke `/api/ld/*` while a session is active (or read the opaque ciphertext in embedded iframe fallback mode, which cannot be decrypted without `SESSION_SECRET`). Mitigated by React's automatic escaping, `X-Content-Type-Options: nosniff`, the strict proxy route allowlist, and the 1-day default session duration.
- **Stolen Cookie**: Captured cookie ciphertext is encrypted with AES-256-GCM + HKDF-SHA256 + AAD, so the raw LaunchDarkly token cannot be recovered offline without `SESSION_SECRET`. Replay is bounded by the 7-day idle timeout, 30-day hard cap, and immediate revocation in LaunchDarkly.
- **CSRF (Cross-Site Request Forgery)**: Mitigated by `SameSite=Lax` in production, a required `X-Requested-With: ld-console` custom header, and exact `Origin` vs. `Host` verification on all state-changing endpoints (`POST`, `PATCH`, `PUT`, `DELETE`).
- **Leaked `SESSION_SECRET`**: Allows offline decryption of captured cookies. Mitigated by storing `SESSION_SECRET` strictly in server environment variables, rotating immediately via the zero-downtime procedure below, and revoking LaunchDarkly tokens if both cookies and the secret may have been exposed.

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

- `api/_lib/sessionCrypto.ts` — Shared HKDF-SHA256 / AES-256-GCM session engine, key rotation, rate limiter, path allowlist, and `/api/session` handler.
- `api/ld.ts` — Unified Vercel Serverless entrypoint handling both `/api/session` (via `vercel.json` rewrite) and `/api/ld/*` (using explicit `.js` ESM relative imports).
- `server.ts` — Express 4 server with `/api/session`, `/api/ld/*`, and Vite middleware (dev) / `dist/` static hosting (prod).
- `src/context/WorkspaceContext.tsx` — Global mode (sandbox/live), session lifecycle, `BroadcastChannel` tab sync, project/environment state, per-project pinned environments, command palette, review-and-save modal, and toasts.
- `src/services/ldApiClient.ts` — Typed LaunchDarkly REST API v2 client with pagination, semantic/JSON patch helpers, and sandbox routing.
- `src/components/` — Modular UI views (`FlagsListView`, `FlagDetailView`, `FlagTargetingTab`, `AuditLogView`, `SegmentsView`, `ContextsView`, `ProjectsEnvsView`, `Sidebar`, `CommandPaletteModal`, `ConnectionModal`, `SessionExpiryBanner`, `ReviewSaveModal`, `CreateFlagDrawer`).
