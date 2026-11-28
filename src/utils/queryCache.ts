interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const MAX_CACHE_ENTRIES = 120;

class InMemoryQueryCache {
  private entries = new Map<string, CacheEntry<unknown>>();
  private inFlight = new Map<string, Promise<unknown>>();

  get<T>(key: string, ttlMs = 30_000): { data: T; isFresh: boolean; fetchedAt: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    // Touch for LRU ordering
    this.entries.delete(key);
    this.entries.set(key, entry);
    return {
      data: entry.data as T,
      isFresh: Date.now() - entry.fetchedAt < ttlMs,
      fetchedAt: entry.fetchedAt,
    };
  }

  set<T>(key: string, data: T): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, { data, fetchedAt: Date.now() });
    if (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
  }

  async fetchDeduped<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }
    const promise = fetcher()
      .then((result) => {
        this.set(key, result);
        return result;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }
}

export const queryCache = new InMemoryQueryCache();

export function buildFlagsCacheKey(
  mode: string,
  region: string,
  projectKey: string,
  envKeys: string[],
  archived: boolean
): string {
  const sortedEnvs = [...envKeys].sort().join(',');
  return `flags:${mode}:${region}:${projectKey}:${archived ? 'archived' : 'active'}:${sortedEnvs}`;
}

export function buildFlagDetailCacheKey(
  mode: string,
  region: string,
  projectKey: string,
  flagKey: string
): string {
  return `flagDetail:${mode}:${region}:${projectKey}:${flagKey}`;
}
