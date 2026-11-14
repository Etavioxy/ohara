/**
 * Reads history pages and record bodies.
 *
 * The cache is keyed by `(recordRef, revision)` and holds only what the view
 * model requested. It is not a second projection: an entry is discarded when an
 * event supersedes its revision, and it never answers a question the projection
 * already answers.
 */

export interface QueryCacheOptions {
  /** Fetches one record at a concrete revision. */
  fetch(recordRef: string, revision: string): Promise<string>;
}

export class QueryCache {
  readonly #options: QueryCacheOptions;
  readonly #entries = new Map<string, { revision: string; body: string }>();

  constructor(options: QueryCacheOptions) {
    this.#options = options;
  }

  /** Reads a record, reusing a cached body only for the same revision. */
  async read(recordRef: string, revision: string): Promise<string> {
    const cached = this.#entries.get(recordRef);
    if (cached !== undefined && cached.revision === revision) {
      return cached.body;
    }
    const body = await this.#options.fetch(recordRef, revision);
    this.#entries.set(recordRef, { revision, body });
    return body;
  }

  /** Discards an entry whose revision an event superseded. */
  invalidate(recordRef: string): void {
    this.#entries.delete(recordRef);
  }

  size(): number {
    return this.#entries.size;
  }
}
