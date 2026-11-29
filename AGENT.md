# AGENT.md

Engineering guidelines and architectural invariants for this repository.

## Runtime & Stack

- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`@import "tailwindcss";` in `src/index.css`) + `lucide-react`.
- **Backend**: Express 4 (`server.ts`) running on port `3000` via `tsx server.ts` in dev and serving `dist/` in production, plus Vercel Serverless Functions under `api/` (`api/ld.ts`, `api/health.ts`, `api/_lib/sessionCrypto.ts`). `/api/session` routes through `api/ld.ts` via `vercel.json` rewrite so both endpoints share one function instance.
- **ESM Compatibility (Vercel-Critical)**: Because `package.json` declares `"type": "module"`, all relative imports inside `api/` and `server.ts` MUST use explicit `.js` extensions (e.g. `from './_lib/sessionCrypto.js'`) so Node.js ESM on Vercel never fails with `ERR_MODULE_NOT_FOUND` (`FUNCTION_INVOCATION_FAILED`).
- **Verification**: Always run `npm run lint` (`tsc --noEmit`) and `npm run build` (`vite build`) after code changes.

## Architectural Invariants

1. **Token Handling & Session Cryptography (Security-Critical)**
   - Never persist raw LaunchDarkly API tokens (`apiKey`) to `localStorage`, `sessionStorage`, readable cookies, or logs.
   - Server-side sessions use **AES-256-GCM** with a fresh random 12-byte IV, **HKDF-SHA256** key derivation over `SESSION_SECRET` (supporting zero-downtime rotation via `SESSION_SECRET_KID` + `SESSION_SECRET_PREVIOUS`), and AAD binding `v2`, `kid`, and effective `exp`.
   - **Production vs. Preview Cookies**:
     - Top-level HTTPS production (e.g. Vercel): `__Secure-ld_console_session` with `Path=/; HttpOnly; Secure; SameSite=Lax`.
     - Embedded cross-site HTTPS iframe preview: `__Secure-ld_console_session` with `Path=/; HttpOnly; Secure; SameSite=None; Partitioned` (plus in-memory sealed header fallback `X-LD-Session` when iframes block cookies).
     - Plain HTTP localhost: `ld_console_session` with `Path=/; HttpOnly; SameSite=Lax`.
   - **Session Lifetimes**: Default duration is **1 day**; "Session only" enforces a **12-hour server cap**; all sessions enforce a **7-day sliding idle timeout** (refreshed at most every 15m) and a **30-day hard lifetime cap** from `iat`.
   - **Multi-Tab Sync**: Use `BroadcastChannel('ld_console_session_sync')` in `WorkspaceContext.tsx` so disconnecting or expiring in one tab immediately flips sibling tabs to Sandbox.

2. **Proxy Hardening (`/api/ld/*` & `/api/session`)**
   - Browser requests to LaunchDarkly must always go through `/api/ld/*` (never call `app.launchdarkly.com` directly from the browser).
   - Enforce `isAllowedLaunchDarklyPath(method, decodedPath)` and `isUnsafeProxyPath` on every `/api/ld/*` request; reject full URLs and pin the upstream host strictly from the sealed session's `region`.
   - Rate-limit `POST /api/session` per client IP (`429` + `Retry-After`) to prevent token-validation oracle abuse.
   - Keep `Authorization`, `Cookie`, and raw tokens strictly out of logs and error messages (`sanitizeErrorMessage`).
   - **401 / 403 / 429 Separation**: ONLY `401` clears the session cookie and forces disconnect. Never clear cookies on `403` (insufficient permissions) or `429` (rate limit).

3. **Pinned Environment Persistence**
   - Managed centrally via `src/utils/pinnedEnvsStorage.ts` and `WorkspaceContext.tsx`.
   - Stored in `localStorage` under `ld_pinned_envs:<projectId>` (keyed by `project._id || project.key`) with a compact `SameSite=Lax` cookie backup (`ld_pinned_envs`) and legacy map fallback.
   - Always keep at least 1 environment pinned per project; default to `[project.environments[0]]` when no saved selection exists.
   - When pinning a newly created environment immediately after `createEnvironment` + `refreshProjects`, pass `force = true` to `pinEnvironment(key, true)` so stale closure state does not drop the new key.

4. **LaunchDarkly REST API v2 Constraints**
   - **Flags list performance**: Always pass repeated `env` query params and `summary=1` (`client.listFlags(projectKey, envKeys, { archived: false, summary: true })`). Handle both full environment payloads and `_summary.variations` payloads in `FlagsListView.tsx`. Load archived flags (`filter=state:archived`) lazily only when the user switches to the Archived tab.
   - **Segments**: Strictly keep `limit=50` on `GET /segments/{projectKey}/{environmentKey}`.
   - **Flag maintainers**: Read `_maintainer` (falling back to `maintainer`) and `_maintainerTeam`. Never fabricate a creator/maintainer from `callerIdentity`.
   - **Semantic Patch**: Preserve `Content-Type: application/json; domain-model=launchdarkly.semanticpatch` through the proxy even if a browser appends `; charset=utf-8`.
   - **Audit Log (`GET` / `POST /api/v2/auditlog`)**:
     - Strictly clamp `limit` to `0..20`.
     - `POST /api/v2/auditlog` policy statements MUST include `"actions": ["*"]`.
     - Resource specifiers must use valid typed wildcards (e.g. `proj/<p>:env/<e>:flag/*` or `proj/<p>:env/<e>:segment/*`); never emit bare trailing `:*`.

5. **Async State Hygiene**
   - Guard async loaders in views (`FlagsListView`, `AuditLogView`, `CommandPaletteModal`) with cancellation flags or monotonic request sequence refs so rapid project/filter switches cannot overwrite newer state with stale responses.

6. **UI & Styling**
   - Use Tailwind CSS utilities (no inline CSS files). Avoid `window.alert` and `window.open`.
   - Keep destructive or production flag mutations routed through `requestReviewAndSave` (`ReviewSaveModal.tsx`).
