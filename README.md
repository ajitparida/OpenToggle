# LaunchDarkly Feature Management Console

A React + Express feature management console modeled after LaunchDarkly's web experience. Connect directly to your LaunchDarkly account (US or EU) via REST API v2 through a built-in server-side proxy, or explore all workflows immediately in the interactive local Sandbox mode.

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
- **Quick Navigation**
  - Global `Cmd+K` / `Ctrl+K` command palette across flags, views, projects, environments, and actions.

## Security Model

- LaunchDarkly Personal or Service Access Tokens are held **strictly in React memory** for the active session and are never persisted to `localStorage`, `sessionStorage`, or cookies.
- Only non-sensitive project/environment preference keys are stored in `localStorage` and cookies.
- All live LaunchDarkly API requests flow through the Express proxy at `/api/ld/*` in `server.ts`, which enforces:
  - Strict origin allowlisting (`https://app.launchdarkly.com` for US, `https://app.eu.launchdarkly.com` for EU).
  - Path traversal and header injection checks.
  - Method and `Content-Type` allowlisting (preserving `application/json; domain-model=launchdarkly.semanticpatch` and `application/json-patch+json`).
  - 30-second upstream timeout (`AbortSignal.timeout`).

## Scripts

```bash
npm install      # Install dependencies
npm run dev      # Start Express + Vite dev server on port 3000
npm run lint     # Type-check with tsc --noEmit
npm run build    # Build production client bundle into dist/
npm run start    # Start production server on port 3000
```

## Project Structure

- `server.ts` — Express 4 server with `/api/ld/*` LaunchDarkly REST API v2 proxy and Vite middleware (dev) / `dist/` static hosting (prod).
- `src/context/WorkspaceContext.tsx` — Global mode (sandbox/live), project/environment state, per-project pinned environments, command palette, review-and-save modal, and toasts.
- `src/services/ldApiClient.ts` — Typed LaunchDarkly REST API v2 client with pagination, semantic/JSON patch helpers, and sandbox routing.
- `src/services/sandboxEngine.ts` & `src/services/sandboxData.ts` — In-memory interactive sandbox engine and seed data.
- `src/utils/pinnedEnvsStorage.ts` — Per-project ID `localStorage` + compact cookie persistence for pinned environment visibility.
- `src/components/` — Modular UI views (`FlagsListView`, `FlagDetailView`, `FlagTargetingTab`, `AuditLogView`, `SegmentsView`, `ContextsView`, `ProjectsEnvsView`, `Sidebar`, `CommandPaletteModal`, `ConnectionModal`, `ReviewSaveModal`, `CreateFlagDrawer`).
