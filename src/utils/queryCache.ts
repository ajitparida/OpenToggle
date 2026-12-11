interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const MAX_CACHE_ENTRIES = 120;

class InMemoryQueryCache {
  private entries = new Map<string, CacheEntry<unknown>>();
  private inFlight = new Map<string, Promise<unknown>>();
  private generation = 0;
  private namespace = 'default';

  private scopedKey(key: string): string {
    return `${this.namespace}::${key}`;
  }

  getNamespace(): string {
    return this.namespace;
  }

  getGeneration(): number {
    return this.generation;
  }

  setNamespace(nextNamespace: string): void {
    const normalized = nextNamespace.trim() || 'default';
    if (normalized === this.namespace) return;
    this.namespace = normalized;
    this.clear();
  }

  get<T>(key: string, ttlMs = 30_000): { data: T; isFresh: boolean; fetchedAt: number } | null {
    const fullKey = this.scopedKey(key);
    const entry = this.entries.get(fullKey);
    if (!entry) return null;
    // Touch for LRU ordering
    this.entries.delete(fullKey);
    this.entries.set(fullKey, entry);
    return {
      data: entry.data as T,
      isFresh: Date.now() - entry.fetchedAt < ttlMs,
      fetchedAt: entry.fetchedAt,
    };
  }

  set<T>(key: string, data: T): void {
    const fullKey = this.scopedKey(key);
    if (this.entries.has(fullKey)) {
      this.entries.delete(fullKey);
    }
    this.entries.set(fullKey, { data, fetchedAt: Date.now() });
    if (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
  }

  async fetchDeduped<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    const fullKey = this.scopedKey(key);
    const existing = this.inFlight.get(fullKey);
    if (existing) {
      return existing as Promise<T>;
    }
    const startGeneration = this.generation;
    const promise = fetcher()
      .then((result) => {
        // Refuse to write stale in-flight responses if cache was cleared or namespace changed
        if (this.generation === startGeneration) {
          this.set(key, result);
        }
        return result;
      })
      .finally(() => {
        if (this.inFlight.get(fullKey) === promise) {
          this.inFlight.delete(fullKey);
        }
      });
    this.inFlight.set(fullKey, promise);
    return promise;
  }

  invalidatePrefix(prefix: string): void {
    const scopedPrefix = this.scopedKey(prefix);
    for (const key of this.entries.keys()) {
      if (key.startsWith(scopedPrefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.generation += 1;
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
