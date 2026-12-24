/* Short-lived LRU cache for remote file preview reads: switching between
 * already-open file tabs should not re-request the device. Manual refresh
 * bypasses the cache. */
export interface FileReadCache<T> {
  get(key: string, now?: number): T | null;
  set(key: string, value: T, now?: number): void;
  delete(key: string): void;
  clear(): void;
  size(): number;
}

export function createFileReadCache<T>(ttlMs = 30_000, maxEntries = 32): FileReadCache<T> {
  const entries = new Map<string, { value: T; at: number }>();
  return {
    get(key, now = Date.now()) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (now - entry.at > ttlMs) {
        entries.delete(key);
        return null;
      }
      // Touch for LRU ordering.
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, now = Date.now()) {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, { value, at: now });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
  };
}
