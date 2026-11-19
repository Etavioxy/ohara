import { describe, expect, it } from "vitest";
import { QueryCache, type QueryCacheKey } from "../../../app/link/query-cache.js";

function key(overrides: Partial<QueryCacheKey> = {}): QueryCacheKey {
  return {
    hostId: "http://127.0.0.1:4511",
    recordRef: "ohara://report/report-1?revision=1",
    revision: "1",
    authorizationRevision: "1",
    ...overrides,
  };
}

function counting(): { cache: QueryCache; reads: QueryCacheKey[] } {
  const reads: QueryCacheKey[] = [];
  const cache = new QueryCache({
    async fetch(requested) {
      reads.push(requested);
      return `body for ${requested.authorizationRevision}`;
    },
  });
  return { cache, reads };
}

describe("QueryCache identity", () => {
  it("serves a repeated read from memory", async () => {
    const { cache, reads } = counting();

    await cache.read(key());
    await cache.read(key());

    expect(reads).toHaveLength(1);
  });

  it("does not collide equal references on different hosts", async () => {
    // Two enrolled hosts can publish the same reference; serving one host's
    // body for the other would show content the reader never fetched.
    const { cache, reads } = counting();

    await cache.read(key());
    await cache.read(key({ hostId: "http://127.0.0.1:4512" }));

    expect(reads).toHaveLength(2);
  });

  it("does not serve content read under authority that has since changed", async () => {
    // A revocation advances the authorization revision. The content is still at
    // the same revision, but the reader may no longer see it.
    const { cache, reads } = counting();

    await cache.read(key());
    await cache.read(key({ authorizationRevision: "2" }));

    expect(reads).toHaveLength(2);
  });

  it("drops every entry for a host when its authority is revoked", async () => {
    const { cache, reads } = counting();
    await cache.read(key());
    await cache.read(key({ recordRef: "ohara://report/report-2?revision=1" }));

    cache.clearHost("http://127.0.0.1:4511");

    expect(cache.size()).toBe(0);
    await cache.read(key());
    expect(reads).toHaveLength(3);
  });

  it("rejects an outstanding read after reset without replacing the fresh body", async () => {
    const respond: Array<(body: string) => void> = [];
    const cache = new QueryCache({ fetch: () => new Promise((resolve) => respond.push(resolve)) });
    const original = cache.read(key());
    cache.clearHost(key().hostId);
    const fresh = cache.read(key());
    respond[1]!("fresh body");
    expect(await fresh).toBe("fresh body");
    const rejected = expect(original).rejects.toThrow("Record read invalidated");
    respond[0]!("old body");
    await rejected;
    expect(await cache.read(key())).toBe("fresh body");
  });

  it("keeps another host's entries when one host is revoked", async () => {
    const { cache } = counting();
    await cache.read(key());
    await cache.read(key({ hostId: "http://127.0.0.1:4512" }));

    cache.clearHost("http://127.0.0.1:4511");

    expect(cache.size()).toBe(1);
  });

  it("drops an entry whose revision an event superseded", async () => {
    const { cache, reads } = counting();
    await cache.read(key());

    cache.invalidate("ohara://report/report-1?revision=1");
    await cache.read(key());

    expect(reads).toHaveLength(2);
  });
});
