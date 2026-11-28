const STORAGE_KEY_PREFIX = 'ld_pinned_envs:';
const LEGACY_MAP_STORAGE_KEY = 'ld_pinned_envs_v1';
const COOKIE_NAME = 'ld_pinned_envs';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year
const MAX_COOKIE_ENCODED_LENGTH = 3200;

export type PinnedEnvsMap = Record<string, string[]>;

function sanitizeEnvList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((s) => s.trim())
    )
  );
}

function sanitizeMap(raw: unknown): PinnedEnvsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: PinnedEnvsMap = {};
  for (const [projId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof projId !== 'string' || !projId.trim()) continue;
    const cleaned = sanitizeEnvList(val);
    if (cleaned.length > 0) {
      result[projId] = cleaned;
    }
  }
  return result;
}

export function getProjectPinnedStorageKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}`;
}

function readCookieMap(): PinnedEnvsMap {
  if (typeof document === 'undefined') return {};
  try {
    const cookies = document.cookie ? document.cookie.split('; ') : [];
    const prefix = `${COOKIE_NAME}=`;
    const match = cookies.find((c) => c.startsWith(prefix));
    if (!match) return {};
    const encoded = match.slice(prefix.length);
    const parsed = JSON.parse(decodeURIComponent(encoded));
    return sanitizeMap(parsed);
  } catch {
    return {};
  }
}

function writeCookieMap(map: PinnedEnvsMap, priorityProjectId?: string): void {
  if (typeof document === 'undefined') return;
  try {
    // Keep cookie compact under the 4KB browser limit while prioritizing the active project
    const entries = Object.entries(map);
    if (priorityProjectId && map[priorityProjectId]) {
      entries.sort(([a], [b]) => (a === priorityProjectId ? -1 : b === priorityProjectId ? 1 : 0));
    }

    const compact: PinnedEnvsMap = {};
    for (const [projId, envs] of entries) {
      const candidate = { ...compact, [projId]: envs };
      const encoded = encodeURIComponent(JSON.stringify(candidate));
      if (encoded.length <= MAX_COOKIE_ENCODED_LENGTH || Object.keys(compact).length === 0) {
        compact[projId] = envs;
      } else {
        break;
      }
    }

    const serialized = encodeURIComponent(JSON.stringify(compact));
    const secureFlag =
      typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${COOKIE_NAME}=${serialized}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secureFlag}`;
  } catch {
    // Ignore cookie write failures in restricted iframe contexts
  }
}

function readLegacyLocalMap(): PinnedEnvsMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LEGACY_MAP_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * Loads persisted pinned environment keys for a specific project ID.
 * Checks per-project localStorage (`ld_pinned_envs:<projectId>`) first,
 * then falls back to optional fallback key (e.g. project key), legacy map, and cookie.
 */
export function loadProjectPinnedEnvs(
  projectId: string,
  fallbackProjectKey?: string
): string[] | null {
  if (!projectId && !fallbackProjectKey) return null;

  if (typeof window !== 'undefined') {
    const candidateIds = [projectId, fallbackProjectKey].filter(
      (id): id is string => Boolean(id && id.trim())
    );

    // 1. Check dedicated per-project localStorage key first
    for (const id of candidateIds) {
      try {
        const raw = window.localStorage.getItem(getProjectPinnedStorageKey(id));
        if (raw) {
          const parsed = sanitizeEnvList(JSON.parse(raw));
          if (parsed.length > 0) return parsed;
        }
      } catch {
        // Ignore malformed storage entry
      }
    }

    // 2. Fallback to legacy combined localStorage map
    const legacyMap = readLegacyLocalMap();
    for (const id of candidateIds) {
      if (legacyMap[id] && legacyMap[id].length > 0) {
        return legacyMap[id];
      }
    }
  }

  // 3. Fallback to cookie map
  const cookieMap = readCookieMap();
  if (projectId && cookieMap[projectId]?.length) return cookieMap[projectId];
  if (fallbackProjectKey && cookieMap[fallbackProjectKey]?.length) {
    return cookieMap[fallbackProjectKey];
  }

  return null;
}

/**
 * Persists pinned environment keys to localStorage keyed by project ID
 * (`ld_pinned_envs:<projectId>`) and syncs the compact cookie backup.
 */
export function saveProjectPinnedEnvs(
  projectId: string,
  envKeys: string[],
  fallbackProjectKey?: string
): void {
  const id = projectId || fallbackProjectKey;
  if (!id) return;
  const clean = sanitizeEnvList(envKeys);
  if (clean.length === 0) return;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(getProjectPinnedStorageKey(id), JSON.stringify(clean));
    } catch {
      // Ignore storage quota errors
    }
  }

  const cookieMap = readCookieMap();
  const nextCookieMap: PinnedEnvsMap = { ...cookieMap, [id]: clean };
  writeCookieMap(nextCookieMap, id);
}

export function loadPinnedEnvsMap(): PinnedEnvsMap {
  const cookieMap = readCookieMap();
  if (typeof window === 'undefined') return cookieMap;

  const combined: PinnedEnvsMap = { ...cookieMap, ...readLegacyLocalMap() };
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(STORAGE_KEY_PREFIX)) continue;
      const projId = key.slice(STORAGE_KEY_PREFIX.length);
      if (!projId) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = sanitizeEnvList(JSON.parse(raw));
      if (parsed.length > 0) {
        combined[projId] = parsed;
      }
    }
  } catch {
    // Ignore storage enumeration errors
  }

  return combined;
}
