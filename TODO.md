# OpenToggle — Pending To-Do List

Planned optimizations and enhancements deferred for a future iteration.

---

## 1. Shared Read-Only Mode & Personal Write-Key Elevation

**Target usage model:** ~100 users sharing one read-only LaunchDarkly API key, plus individual personal read/write API keys for users making changes.

- [ ] **Authorized Service Token (ToS compliance)**: Use an officially supported, org-authorized **Service Token** with a read-only (`reader`) role rather than a named user's personal API key to comply with provider seat-licensing Terms of Service and preserve accountability.
- [ ] **Server-managed shared read-only token**: Configure a server-only environment variable (e.g., `SHARED_READ_API_TOKEN`) so the shared read-only key is never distributed to users or exposed to browser code.
- [ ] **Read-only enforcement in the proxy**: Tag shared-read sessions as `accessMode: 'read-only'` and reject non-`GET`/`HEAD` requests (`POST`, `PATCH`, `PUT`, `DELETE`) with `403` at the proxy layer.
- [ ] **Read-only UI state**: Display a clear **Read-Only** workspace badge and disable/hide mutating controls (flag toggles, rule edits, create/archive/delete, project/environment/segment writes) when connected via the shared read-only session.
- [ ] **Personal Write-Key elevation**: Add a **Connect Write Key** flow so any user can upgrade their session using their personal read/write LaunchDarkly API key (preserving per-user attribution in LaunchDarkly audit logs) and seamlessly drop back to Read-Only mode on disconnect.

---

## 2. Access Gate for Shared Read-Only Mode (Public Deployment)

**Context:** The app is currently hosted without a private network or external SSO in front of it, so anonymous visitors must not automatically receive access to the shared read-only LaunchDarkly key.

- [ ] **Choose & implement authentication gate** (before enabling `SHARED_READ_API_TOKEN` in production):
  - **Option A (Recommended for ~100 users):** User sign-in (e.g., Google/Email via Firebase Auth) restricted to an allowed company email domain or user allowlist, allowing instant per-user offboarding without rotating shared secrets.
  - **Option B (Lightweight fallback):** Server-configured team access passcode (`SHARED_READ_ACCESS_CODE`) required to start a shared read-only session.
  - **Option C (Infrastructure):** Place the deployment behind company SSO, VPN, Vercel Deployment Protection, or Cloudflare Access.
- [ ] **Server-side verification**: Verify the authenticated user/gate before minting a shared read-only session cookie.

---

## 3. Shared-Read Rate-Limit Protection & Caching

**Context:** All ~100 read-only users share a single LaunchDarkly API rate-limit bucket.

- [ ] **Short-TTL server-side `GET` cache**: Cache upstream `GET` responses made with the shared read-only key for 15–30 seconds (keyed by method + normalized upstream path + query) with in-flight request coalescing so concurrent users trigger only one upstream call.
- [ ] **Shared upstream health check**: Deduplicate `/api/health` checks for the shared read-only token on the server instead of 100 browsers polling LaunchDarkly independently every 60 seconds.
- [ ] **Cache invalidation on personal writes**: Optionally bust relevant shared-read cache entries when a user submits a write through the same deployment.

---

## 4. Multi-Instance Serverless Hardening

- [ ] **Distributed session revocation store**: Back `revokedSessions` with a shared external store (e.g., Upstash Redis) so logged-out or `401`-invalidated tokens stay revoked across serverless instances and cold starts.
- [ ] **Distributed rate limiting**: Move the per-IP sliding-window rate limiter from in-memory to a shared store for consistent enforcement across replicas.

---

## 5. Future / Lower-Priority Enhancements

- [ ] **Native multi-provider API adapters**: Build dedicated REST adapters and schema mappers for Flagsmith, Unleash, GrowthBook, or Split (starting with one provider end-to-end) if full native support beyond LaunchDarkly REST v2 is needed.
- [ ] **Large component modularization**: Gradually split larger view components (`FlagsListView`, `FlagTargetingTab`, `AuditLogView`, `ConnectionModal`) into smaller focused sub-components.
