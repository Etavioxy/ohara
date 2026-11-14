/**
 * Reads history pages and record bodies.
 *
 * The cache is keyed by `(hostId, recordRef, revision, authorizationRevision)`
 * so equal references on different hosts, or under authority that has since
 * been revoked, cannot collide. It holds only what the view model requested and
 * is not a second projection: an entry is discarded when an event supersedes
 * its revision, and it never answers a question the projection already answers.
 */

export interface QueryCacheKey {
  /** The enrolled host the record belongs to. */
  hostId: string;
  recordRef: string;
  revision: string;
  /**
   * The authority the read was made under.
   *
   * A revocation advances this value, so content read before it is not served
   * after it: the same reference under different authority is a different
   * entry, not a cache hit.
   */
  authorizationRevision: string;
}

export interface QueryCacheOptions {
  /** Fetches one record at a concrete revision. */
  fetch(key: QueryCacheKey): Promise<string>;
}

export class QueryCache {
  readonly #options: QueryCacheOptions;
  readonly #entries = new Map<string, { key: QueryCacheKey; body: string }>();

  constructor(options: QueryCacheOptions) {
    this.#options = options;
  }

  /** Reads a record, reusing a cached body only for the same key. */
  async read(key: QueryCacheKey): Promise<string> {
    const id = identityOf(key);
    const cached = this.#entries.get(id);
    if (cached !== undefined) return cached.body;
    const body = await this.#options.fetch(key);
    this.#entries.set(id, { key, body });
    return body;
  }

  /** Discards an entry whose revision an event superseded. */
  invalidate(recordRef: string): void {
    for (const [id, entry] of this.#entries) {
      if (entry.key.recordRef === recordRef) this.#entries.delete(id);
    }
  }

  /**
   * Discards everything read under authority that no longer holds.
   *
   * A revocation is not a revision change: the content is still at the same
   * revision, but the reader may no longer see it, so every entry for that host
   * is dropped rather than revalidated.
   */
  clearHost(hostId: string): void {
    for (const [id, entry] of this.#entries) {
      if (entry.key.hostId === hostId) this.#entries.delete(id);
    }
  }

  size(): number {
    return this.#entries.size;
  }
}

function identityOf(key: QueryCacheKey): string {
  return [key.hostId, key.recordRef, key.revision, key.authorizationRevision].join("\u0000");
}
