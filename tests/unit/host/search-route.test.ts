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
const servers: { close: () => Promise<void> }[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-search-route-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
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

async function listening(search?: UnifiedSearch) {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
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
      const body = (await response.json()) as { queryId: string; hits: { reference: string }[]; completeness: string };
      expect(body.queryId).toBeDefined();
      expect(body.hits.map((hit) => hit.reference)).toEqual(["ohara://probe/p-1"]);
      expect(body.completeness).toBe("complete");
    } finally {
      await store.close();
    }
  });

  it("reports the capability only when the route is served", async () => {
    const withSearch = await listening(
      new UnifiedSearch({
        store: await ExecutionStore.open(await root()),
        workCeiling: 100,
        pageSize: 20,
        sources: () => sources,
      }),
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
});
