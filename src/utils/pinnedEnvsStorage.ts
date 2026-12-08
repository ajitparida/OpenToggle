const STORAGE_KEY_PREFIX = 'ft_pinned_envs:';
const LEGACY_STORAGE_KEY_PREFIX = 'ld_pinned_envs:';
const LEGACY_MAP_STORAGE_KEY = 'ld_pinned_envs_v1';
const COOKIE_NAME = 'ft_pinned_envs';
const LEGACY_COOKIE_NAME = 'ld_pinned_envs';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year
const MAX_COOKIE_ENCODED_LENGTH = 3200;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type PinnedEnvsMap = Record<string, string[]>;

function isSafeMapKey(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && !FORBIDDEN_KEYS.has(trimmed);
}

function createEmptyMap(): PinnedEnvsMap {
  return Object.create(null) as PinnedEnvsMap;
}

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
  const result = createEmptyMap();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [projId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeMapKey(projId)) continue;
    const cleaned = sanitizeEnvList(val);
    if (cleaned.length > 0) {
      result[projId.trim()] = cleaned;
    }
  }
  return result;
}

export function getProjectPinnedStorageKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}`;
}

function readCookieByName(name: string): PinnedEnvsMap {
  if (typeof document === 'undefined') return createEmptyMap();
  try {
    const cookies = document.cookie ? document.cookie.split('; ') : [];
    const prefix = `${name}=`;
    const match = cookies.find((c) => c.startsWith(prefix));
    if (!match) return createEmptyMap();
    const encoded = match.slice(prefix.length);
    const parsed = JSON.parse(decodeURIComponent(encoded));
    return sanitizeMap(parsed);
  } catch {
    return createEmptyMap();
  }
}

function readCookieMap(): PinnedEnvsMap {
  const combined = createEmptyMap();
  Object.assign(combined, readCookieByName(LEGACY_COOKIE_NAME), readCookieByName(COOKIE_NAME));
  return combined;
}

function writeCookieMap(map: PinnedEnvsMap, priorityProjectId?: string): void {
  if (typeof document === 'undefined') return;
  try {
    const entries = Object.entries(map).filter(([projId]) => isSafeMapKey(projId));
    if (priorityProjectId && isSafeMapKey(priorityProjectId) && map[priorityProjectId]) {
      entries.sort(([a], [b]) => (a === priorityProjectId ? -1 : b === priorityProjectId ? 1 : 0));
    }

    const compact = createEmptyMap();
    for (const [projId, envs] of entries) {
      const candidate = Object.assign(createEmptyMap(), compact, { [projId]: envs });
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
  if (typeof window === 'undefined') return createEmptyMap();
  try {
    const raw = window.localStorage.getItem(LEGACY_MAP_STORAGE_KEY);
    if (!raw) return createEmptyMap();
    return sanitizeMap(JSON.parse(raw));
  } catch {
    return createEmptyMap();
  }
}

export function loadProjectPinnedEnvs(
  projectId: string,
  fallbackProjectKey?: string
): string[] | null {
  const candidateIds = [projectId, fallbackProjectKey]
    .filter((id): id is string => isSafeMapKey(id))
    .map((id) => id.trim());
  if (candidateIds.length === 0) return null;

  if (typeof window !== 'undefined') {
    // 1. Check dedicated per-project localStorage key first (generic then legacy prefix)
    for (const prefix of [STORAGE_KEY_PREFIX, LEGACY_STORAGE_KEY_PREFIX]) {
      for (const id of candidateIds) {
        try {
          const raw = window.localStorage.getItem(`${prefix}${id}`);
          if (raw) {
            const parsed = sanitizeEnvList(JSON.parse(raw));
            if (parsed.length > 0) return parsed;
          }
        } catch {
          // Ignore malformed storage entry
        }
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
  for (const id of candidateIds) {
    if (cookieMap[id]?.length) return cookieMap[id];
  }

  return null;
}

export function saveProjectPinnedEnvs(
  projectId: string,
  envKeys: string[],
  fallbackProjectKey?: string
): void {
  const rawId = isSafeMapKey(projectId)
    ? projectId.trim()
    : isSafeMapKey(fallbackProjectKey)
      ? fallbackProjectKey.trim()
      : '';
  if (!rawId) return;
  const clean = sanitizeEnvList(envKeys);
  if (clean.length === 0) return;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(getProjectPinnedStorageKey(rawId), JSON.stringify(clean));
    } catch {
      // Ignore storage quota errors
    }
  }

  const cookieMap = readCookieMap();
  const nextCookieMap = Object.assign(createEmptyMap(), cookieMap, { [rawId]: clean });
  writeCookieMap(nextCookieMap, rawId);
}

export function loadPinnedEnvsMap(): PinnedEnvsMap {
  const cookieMap = readCookieMap();
  if (typeof window === 'undefined') return cookieMap;

  const combined = createEmptyMap();
  Object.assign(combined, cookieMap, readLegacyLocalMap());
  try {
    for (const prefix of [LEGACY_STORAGE_KEY_PREFIX, STORAGE_KEY_PREFIX]) {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key || !key.startsWith(prefix)) continue;
        const projId = key.slice(prefix.length);
        if (!isSafeMapKey(projId)) continue;
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = sanitizeEnvList(JSON.parse(raw));
        if (parsed.length > 0) {
          combined[projId.trim()] = parsed;
        }
      }
    }
  } catch {
    // Ignore storage enumeration errors
  }

  return combined;
}
