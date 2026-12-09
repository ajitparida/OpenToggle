import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_GUARD_KEY = 'ft_console_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15_000;

export function isDynamicImportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message || '';
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('Loading chunk') ||
    error.name === 'ChunkLoadError'
  );
}

/**
 * Detects duplicate-React hook crashes caused when an open browser tab loads a
 * freshly pre-bundled lazy chunk after a Vite dev server restart (mismatched ?v= hash).
 */
export function isStaleReactBundleError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message || '';
  return (
    /Cannot read properties of null \(reading 'use(?:State|Effect|Ref|Context|Memo|Callback|Id|Reducer|LayoutEffect)'\)/.test(
      msg
    ) || msg.includes('Invalid hook call')
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function tryGuardedReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const lastReloadRaw = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
    const now = Date.now();
    if (!Number.isFinite(lastReloadAt) || now - lastReloadAt > RELOAD_COOLDOWN_MS) {
      window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // sessionStorage unavailable; skip automatic reload to avoid loops
  }
  return false;
}

/**
 * Wraps React.lazy with automatic transient retries and a single guarded reload
 * if a stale module/chunk hash fails to load after a server restart or deployment.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  retries = 2
): LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await factory();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err)) {
          throw err;
        }
        if (attempt < retries) {
          await wait(250 * (attempt + 1));
        }
      }
    }

    if (isDynamicImportError(lastError) && tryGuardedReload()) {
      // Keep Suspense fallback visible while the browser navigates to the fresh page
      return new Promise<{ default: T }>(() => {});
    }

    throw lastError;
  });
}
