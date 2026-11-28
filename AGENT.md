# AGENT.md

Engineering guidelines and architectural invariants for this repository.

## Runtime & Stack

- **Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`@import "tailwindcss";` in `src/index.css`) + `lucide-react`.
- **Backend**: Express 4 (`server.ts`) running on port `3000` via `tsx server.ts` in dev and serving `dist/` in production.
- **Verification**: Always run `npm run lint` (`tsc --noEmit`) and `npm run build` (`vite build`) after code changes.

## Architectural Invariants

1. **Token Handling (Security-Critical)**
   - Never persist LaunchDarkly API tokens (`apiKey`) to `localStorage`, `sessionStorage`, cookies, or logs. Keep them exclusively in React memory inside `WorkspaceContext.tsx`.
   - Browser requests to LaunchDarkly must always go through `/api/ld/*` in `server.ts` (never call `app.launchdarkly.com` directly from the browser).
   - Maintain strict origin allowlisting (`ALLOWED_LD_ORIGINS`), path validation, method/content-type allowlisting, and `AbortSignal.timeout` in `server.ts`.

2. **Pinned Environment Persistence**
   - Managed centrally via `src/utils/pinnedEnvsStorage.ts` and `WorkspaceContext.tsx`.
   - Stored in `localStorage` under `ld_pinned_envs:<projectId>` (keyed by `project._id || project.key`) with a compact `SameSite=Lax` cookie backup (`ld_pinned_envs`) and legacy map fallback.
   - Always keep at least 1 environment pinned per project; default to `[project.environments[0]]` when no saved selection exists.
   - When pinning a newly created environment immediately after `createEnvironment` + `refreshProjects`, pass `force = true` to `pinEnvironment(key, true)` so stale closure state does not drop the new key.

3. **LaunchDarkly REST API v2 Constraints**
   - **Flags list performance**: Always pass repeated `env` query params and `summary=1` (`client.listFlags(projectKey, envKeys, { archived: false, summary: true })`). Handle both full environment payloads and `_summary.variations` payloads in `FlagsListView.tsx`. Load archived flags (`filter=state:archived`) lazily only when the user switches to the Archived tab.
   - **Flag maintainers**: Read `_maintainer` (falling back to `maintainer`) and `_maintainerTeam`. Never fabricate a creator/maintainer from `callerIdentity`.
   - **Semantic Patch**: Preserve `Content-Type: application/json; domain-model=launchdarkly.semanticpatch` through `server.ts` even if a browser appends `; charset=utf-8`.
   - **Audit Log (`GET` / `POST /api/v2/auditlog`)**:
     - Strictly clamp `limit` to `0..20`.
     - `POST /api/v2/auditlog` policy statements MUST include `"actions": ["*"]`.
     - Resource specifiers must use valid typed wildcards (e.g. `proj/<p>:env/<e>:flag/*` or `proj/<p>:env/<e>:segment/*`); never emit bare trailing `:*`.

4. **Async State Hygiene**
   - Guard async loaders in views (`FlagsListView`, `AuditLogView`, `CommandPaletteModal`) with cancellation flags or monotonic request sequence refs so rapid project/filter switches cannot overwrite newer state with stale responses.

5. **UI & Styling**
   - Use Tailwind CSS utilities (no inline CSS files). Avoid `window.alert` and `window.open`.
   - Keep destructive or production flag mutations routed through `requestReviewAndSave` (`ReviewSaveModal.tsx`).
