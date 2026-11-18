import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { UnifiedSearch, type UnifiedSource } from "../../../src/search/unified.js";

/**
 * `docs/host-connection-protocol.md` §HTTP surface lists `POST /api/search`
 * ("Unified Search") and names `unified_search` among the capability names. A
 * host that serves the route advertises the capability and answers with the
 * result the view contract owns (`docs/views/global-search.md` §Query and
 * result); one that does not must say so rather than answer an empty page.
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];
const servers: { close: () => Promise<void> }[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-search-route-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sources: UnifiedSource[] = [
  {
    kind: "probe",
    reference: "ohara://probe/p-1",
    revision: "1",
    title: "Route",
    body: "the visa route needs a sponsor",
    recordedAt: "2026-01-01T00:00:00Z",
    tags: ["visa route"],
    authorize: () => true,
  },
];

async function listening(searchBuilder?: (store: ExecutionStore) => UnifiedSearch) {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  // Every store this helper opens is closed by the fixture: a store left to the
  // garbage collector keeps its database handle, and the directory removal in
  // `afterEach` would race a live handle on the next run.
  stores.push(store);
  const search = searchBuilder?.(store);
  const control = new ControlService({
    store,
    readInput: () => Promise.resolve(""),
    startExecution: () => Promise.resolve(),
  } as never);
  const server = new HostServer({
    port: 0,
    control,
    store,
    ...(search === undefined ? {} : { search }),
  });
  const published = await server.listen();
  servers.push({ close: () => server.close() });
  return { origin: published.origin, store, token: server.credential };
}

const datedSources: UnifiedSource[] = [
  { kind: "probe", reference: "ohara://probe/january", revision: "1", title: "Route", body: "the visa route needs a sponsor", recordedAt: "2026-01-10T00:00:00Z", tags: [], authorize: () => true },
  // A second in-range revision makes the caller's page size observable: with one
  // hit a page size of 1 and the configured 20 look the same.
  { kind: "probe", reference: "ohara://probe/january-two", revision: "1", title: "Route two", body: "the visa route needs a sponsor too", recordedAt: "2026-01-11T00:00:00Z", tags: [], authorize: () => true },
  { kind: "probe", reference: "ohara://probe/february", revision: "1", title: "Route", body: "the visa route needs a sponsor", recordedAt: "2026-02-10T00:00:00Z", tags: [], authorize: () => true },
];

const zoneSources: UnifiedSource[] = [
  // 2025-12-31T20:00Z is 2026-01-01T05:00 in Asia/Tokyo: inside the local day.
  { kind: "probe", reference: "ohara://probe/tokyo-inside", revision: "1", title: "Route", body: "the visa route needs a sponsor", recordedAt: "2025-12-31T20:00:00Z", tags: [], authorize: () => true },
  // 2026-01-01T02:00Z is 2026-01-01T11:00 in Tokyo: also inside, so a UTC reading
  // of the same bounds would wrongly include the first and exclude neither.
  { kind: "probe", reference: "ohara://probe/tokyo-inside-two", revision: "1", title: "Route two", body: "the visa route needs a sponsor too", recordedAt: "2026-01-01T02:00:00Z", tags: [], authorize: () => true },
  // 2025-12-30T20:00Z is 2025-12-31T05:00 in Tokyo: outside the local day.
  { kind: "probe", reference: "ohara://probe/tokyo-outside", revision: "1", title: "Route three", body: "the visa route needs a sponsor as well", recordedAt: "2025-12-30T20:00:00Z", tags: [], authorize: () => true },
];

describe("POST /api/search", () => {
  it("answers a search request with the view contract's result", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    const search = new UnifiedSearch({ store, workCeiling: 100, pageSize: 20, sources: () => sources });
    search.reindex();
    const control = new ControlService({
      store,
      readInput: () => Promise.resolve(""),
      startExecution: () => Promise.resolve(),
    } as never);
    const server = new HostServer({ port: 0, control, store, search });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const response = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Every API call carries the host-only credential and the configured
          // Origin; a loopback socket is not authentication.
          authorization: `Bearer ${server.credential}`,
          origin: published.origin,
        },
        body: JSON.stringify({ queryId: "q-1", text: "visa route", kinds: [], tagKeys: [], tagMode: "all", pageSize: 20 }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { queryId: string; hits: { recordRef: string }[]; completeness: string };
      expect(body.queryId).toBeDefined();
      expect(body.hits.map((hit) => hit.recordRef)).toEqual(["ohara://probe/p-1"]);
      expect(body.completeness).toBe("complete");
    } finally {
      await store.close();
    }
  });

  it("reports the capability only when the route is served", async () => {
    const withSearch = await listening(
      (store) => new UnifiedSearch({ store, workCeiling: 100, pageSize: 20, sources: () => sources }),
    );
    const hello = (await (await fetch(`${withSearch.origin}/api/host`, {
      headers: { authorization: `Bearer ${withSearch.token}` },
    })).json()) as { capabilities: string[] };

    // `docs/host-connection-protocol.md` §Negotiation: "a missing capability
    // disables its feature rather than falling back to unrestricted access."
    expect(hello.capabilities).toContain("unified_search");

    // A host that serves no search must not advertise it: a client's feature
    // check would succeed where the request then fails.
    const withoutSearch = await listening();
    const bare = (await (await fetch(`${withoutSearch.origin}/api/host`, {
      headers: { authorization: `Bearer ${withoutSearch.token}` },
    })).json()) as { capabilities: string[] };
    expect(bare.capabilities).not.toContain("unified_search");
  });

  it("answers unavailable rather than 404 when the host serves no search", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    const control = new ControlService({
      store,
      readInput: () => Promise.resolve(""),
      startExecution: () => Promise.resolve(),
    } as never);
    const server = new HostServer({ port: 0, control, store });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const response = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Every API call carries the host-only credential and the configured
          // Origin; a loopback socket is not authentication.
          authorization: `Bearer ${server.credential}`,
          origin: published.origin,
        },
        body: JSON.stringify({ queryId: "q-1", text: "visa route", kinds: [], tagKeys: [], tagMode: "all", pageSize: 20 }),
      });

      // "An absent record reader returns an explicit unavailable capability":
      // a host without search says so instead of pretending the route is missing.
      expect(response.status).toBe(503);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe("unified_search_unavailable");
    } finally {
      await store.close();
    }
  });

  it("honours the request's query identity, page size and date filter", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const search = new UnifiedSearch({ store, workCeiling: 100, pageSize: 20, sources: () => datedSources });
    search.reindex();
    const control = new ControlService({ store, readInput: () => Promise.resolve(""), startExecution: () => Promise.resolve() } as never);
    const server = new HostServer({ port: 0, control, store, search });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const response = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.credential}`, origin: published.origin },
        body: JSON.stringify({
          queryId: "query-1",
          text: "visa route",
          kinds: ["probe", "memory"],
          tagKeys: [],
          tagMode: "all",
          // `date` is the contract's shape; a time zone is part of it.
          date: { from: "2026-01-01T00:00:00Z", until: "2026-02-01T00:00:00Z", timeZone: "UTC" },
          pageSize: 1,
        }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { queryId: string; hits: { recordRef: string }[] };
      // The caller's query identity is echoed back, not replaced.
      expect(body.queryId).toBe("query-1");
      // pageSize 1 bounds the page even though the host's configured size is 20.
      expect(body.hits).toHaveLength(1);
      // The date filter excludes the February revision, and the recorded-time
      // ordering puts the earlier of the two January hits first.
      expect(body.hits[0]?.recordRef).toBe("ohara://probe/january-two");
    } finally {
      await store.close();
    }
  });

  it("refuses a request that names a kind or tag mode the contract does not have", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const search = new UnifiedSearch({ store, workCeiling: 100, pageSize: 20, sources: () => sources });
    search.reindex();
    const control = new ControlService({ store, readInput: () => Promise.resolve(""), startExecution: () => Promise.resolve() } as never);
    const server = new HostServer({ port: 0, control, store, search });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const kind = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.credential}`, origin: published.origin },
        body: JSON.stringify({ queryId: "q", text: "visa route", kinds: ["cli"], tagKeys: [], tagMode: "all", pageSize: 20 }),
      });
      const mode = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.credential}`, origin: published.origin },
        body: JSON.stringify({ queryId: "q", text: "visa route", kinds: [], tagKeys: [], tagMode: "none", pageSize: 20 }),
      });

      // A kind outside `SearchObjectKind` is invalid input, not a filter that
      // silently matches nothing.
      expect(kind.status).toBe(400);
      expect(((await kind.json()) as { code: string }).code).toBe("malformed_input");
      expect(mode.status).toBe(400);
    } finally {
      await store.close();
    }
  });
});

describe("POST /api/search date boundaries", () => {
  it("derives the half-open instants from the selected time zone", async () => {
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const search = new UnifiedSearch({ store, workCeiling: 100, pageSize: 20, sources: () => zoneSources });
    search.reindex();
    const control = new ControlService({ store, readInput: () => Promise.resolve(""), startExecution: () => Promise.resolve() } as never);
    const server = new HostServer({ port: 0, control, store, search });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const response = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.credential}`, origin: published.origin },
        body: JSON.stringify({
          queryId: "q-1",
          text: "visa route",
          kinds: [],
          tagKeys: [],
          tagMode: "all",
          // A local day in Tokyo: 2026-01-01 local midnight is 2025-12-31T15:00Z,
          // so this date range must include the 2025-12-31T20:00Z revision and
          // exclude the one recorded at 2026-01-01T02:00Z (11:00 local, Jan 1 in
          // UTC-only terms but still inside the Tokyo window's exclusion... it is
          // inside Jan 1 Tokyo, so it must be EXCLUDED by the until bound).
          date: { from: "2026-01-01", until: "2026-01-02", timeZone: "Asia/Tokyo" },
          pageSize: 20,
        }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { hits: { recordRef: string }[] };
      // Under Tokyo, 2025-12-31T20:00Z is 2026-01-01 05:00 local, so it is
      // inside — and it is the discriminator: a UTC reading of the same bounds
      // would exclude it. Both in-window revisions are present; the revision
      // before the local day is not.
      expect(body.hits.map((hit) => hit.recordRef).sort()).toEqual(
        ["ohara://probe/tokyo-inside", "ohara://probe/tokyo-inside-two"].sort(),
      );
    } finally {
      await store.close();
    }
  });
});

describe("POST /api/search failure kinds", () => {
  it("answers an unreadable index as an unavailable capability, not a stale cursor", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface: 503 is "unavailable host
    // capability". A storage failure reported as 400 or 409 would send the client
    // to the wrong remedy.
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    const search = {
      search: () => {
        throw new Error("the index cannot be read");
      },
    };
    const control = new ControlService({ store, readInput: () => Promise.resolve(""), startExecution: () => Promise.resolve() } as never);
    const server = new HostServer({ port: 0, control, store, search: search as never });
    const published = await server.listen();
    servers.push({ close: () => server.close() });
    try {
      const response = await fetch(`${published.origin}/api/search`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${server.credential}`, origin: published.origin },
        body: JSON.stringify({ queryId: "q-1", text: "visa", kinds: [], tagKeys: [], tagMode: "all", pageSize: 20 }),
      });

      expect(response.status).toBe(503);
      const body = (await response.json()) as { code: string };
      expect(body.code).toBe("unified_search_unavailable");
    } finally {
      await store.close();
    }
  });
});
