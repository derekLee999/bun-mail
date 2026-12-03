/**
 * A small LRU cache bounded by entry count and total size.
 *
 * Mail-side caches (proxied remote images, sender favicons) are naturally
 * unbounded in value size: one photo can be several MB, so a plain entry cap
 * still lets a cache grow to hundreds of megabytes. Every cache therefore
 * carries an explicit byte budget and entries are evicted least-recently-used
 * first. Oversized values (larger than `maxEntryBytes`) are not cached at all:
 * they are cheap to re-fetch and would evict everything else.
 */
export interface ByteLruOptions<V> {
  maxEntries: number;
  maxBytes: number;
  /** Values larger than this are never stored. */
  maxEntryBytes?: number;
  /** Approximate retained size of one value, in bytes. */
  sizeOf: (value: V) => number;
}

export class ByteLruCache<V> {
  private readonly entries = new Map<string, V>();
  private retained = 0;

  constructor(private readonly options: ByteLruOptions<V>) {}

  get size(): number {
    return this.entries.size;
  }

  /** Approximate bytes currently retained by cached values. */
  get bytes(): number {
    return this.retained;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    // Re-insert so the map's insertion order doubles as LRU order.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    const size = this.options.sizeOf(value);
    const limit = this.options.maxEntryBytes;
    if (limit !== undefined && size > limit) return;

    const existing = this.entries.get(key);
    if (existing !== undefined || this.entries.has(key)) {
      this.retained -= this.options.sizeOf(existing as V);
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    this.retained += size;

    while (
      this.entries.size > this.options.maxEntries ||
      this.retained > this.options.maxBytes
    ) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest) as V;
      this.entries.delete(oldest);
      this.retained -= this.options.sizeOf(evicted);
    }
  }

  clear(): void {
    this.entries.clear();
    this.retained = 0;
  }
}