import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { PolicyStore } from "../../../src/storage/policies.js";
import { ensureExecutionPolicy } from "../../../src/host/execution-policy.js";

/**
 * `docs/host-connection-protocol.md` §HTTP surface lists `POST /api/query` ("Authorized workspace
 * read model") and §Negotiation names `workspace_queries` among the capability names.
 * `docs/run-lifecycle.md` §Session listing owns the `runs` selection and the row fields.
 *
 * Two things this file holds to, because both are easy to lose:
 *
 * - A route that is not served answers `unsupported_query`, not an empty page: an empty list is a
 *   claim that nothing exists, and the sidebar would show it as a real empty state.
 * - The cursor continues the ordering the page established. Paging that repeats or skips a row
 *   loses a session silently, which for a list meant to hold every session is the worst outcome.
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];
const servers: { close: () => Promise<void> }[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-query-route-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function listening() {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  stores.push(store);
  const policies = new PolicyStore(store);
  const control = new ControlService({
    store,
    readInput: () => Promise.resolve(""),
    startExecution: () => Promise.resolve(),
  } as never);
  const server = new HostServer({ port: 0, control, store, policies });
  const published = await server.listen();
  servers.push({ close: () => server.close() });
  return { origin: published.origin, store, policies, token: server.credential };
}

/**
 * Gives every recorded row the policy the host authorizes reads under.
 *
 * A row with no published policy resolves to no grant, and the route filters unreadable rows out
 * before paginating — so a fixture that recorded rows without policies would assert an empty list
 * and pass for the wrong reason.
 */
function authorizeAll(store: ExecutionStore, policies: PolicyStore): void {
  for (const row of store.readAllExecutions()) ensureExecutionPolicy(policies, row.id);
}

type QueryBody = {
  queryId: string;
  snapshotRevision: string;
  items: { executionId: string; startedAt?: string; role: string; parentId?: string;
    direction?: string; firstTaskSummary?: string }[];
  nextCursor?: string;
  completeness: string;
};

async function query(
  origin: string,
  token: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: QueryBody & { code?: string } }> {
  const response = await fetch(`${origin}/api/query`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as QueryBody & { code?: string } };
}

/** Three sessions whose start times decide their order, written oldest last. */
function seed(store: ExecutionStore): void {
  store.recordExecution({
    id: "run-b", rootRunId: "run-b", role: "main", activeGeneration: "1",
    state: "waiting", revision: 1, startedAt: "2026-01-02T10:00:00.000Z",
    firstTaskSummary: "Second task",
  });
  store.recordExecution({
    id: "run-a", rootRunId: "run-a", role: "main", activeGeneration: "1",
    state: "waiting", revision: 1, startedAt: "2026-01-02T09:00:00.000Z",
    firstTaskSummary: "First task",
  });
  store.recordExecution({
    id: "run-c", rootRunId: "run-c", role: "main", activeGeneration: "1",
    state: "waiting", revision: 1, startedAt: "2026-01-02T11:00:00.000Z",
  });
}

describe("POST /api/query runs", () => {
  it("answers the runs kind with rows ordered by start time, newest first", async () => {
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const { status, body } = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 20,
    });

    expect(status).toBe(200);
    expect(body.queryId).toBe("q-1");
    expect(body.items.map((row) => row.executionId)).toEqual(["run-c", "run-b", "run-a"]);
    expect(body.completeness).toBe("complete");
    // The row carries what the sidebar sorts, groups and labels by, so it needs no second request.
    expect(body.items[1]).toMatchObject({
      role: "main", startedAt: "2026-01-02T10:00:00.000Z", firstTaskSummary: "Second task",
    });
  });

  it("continues the established order across pages without repeating or skipping a row", async () => {
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const first = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
    });
    expect(first.body.items.map((row) => row.executionId)).toEqual(["run-c", "run-b"]);
    expect(first.body.completeness).toBe("partial");
    expect(first.body.nextCursor).toBeDefined();

    const second = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
      cursor: first.body.nextCursor,
    });
    expect(second.body.items.map((row) => row.executionId)).toEqual(["run-a"]);
    expect(second.body.completeness).toBe("complete");
    expect(second.body.nextCursor).toBeUndefined();
  });

  it("refuses a cursor presented against another selection", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface: "Cursors bind principal, policy revision,
    // host, kind and canonical selection." A cursor reused for a different selection would page
    // one list by another list's position.
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const first = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
    });
    const reused = await query(origin, token, {
      queryId: "q-2", kind: "runs", selection: { hostIds: [], roles: ["fork"] }, pageSize: 2,
      cursor: first.body.nextCursor,
    });

    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe("query_cursor_invalid");
  });

  it("filters by role and by direction", async () => {
    const { origin, store, policies, token } = await listening();
    store.recordExecution({
      id: "run-1", rootRunId: "run-1", role: "main", activeGeneration: "1",
      state: "waiting", revision: 1, startedAt: "2026-01-02T09:00:00.000Z",
    });
    store.recordExecution({
      id: "fork-task", rootRunId: "run-1", role: "fork", parentId: "run-1", activeGeneration: "1",
      state: "waiting", revision: 1, startedAt: "2026-01-02T10:00:00.000Z", direction: "retain_task",
    });
    store.recordExecution({
      id: "fork-chat", rootRunId: "run-1", role: "fork", parentId: "run-1", activeGeneration: "1",
      state: "waiting", revision: 1, startedAt: "2026-01-02T11:00:00.000Z", direction: "release_task",
    });
    authorizeAll(store, policies);

    const forked = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [], roles: ["fork"] }, pageSize: 20,
    });
    expect(forked.body.items.map((row) => row.executionId)).toEqual(["fork-chat", "fork-task"]);

    const released = await query(origin, token, {
      queryId: "q-2", kind: "runs", selection: { hostIds: [], direction: "release_task" }, pageSize: 20,
    });
    expect(released.body.items.map((row) => row.executionId)).toEqual(["fork-chat"]);
    // The direction reaches the row, so the client can tell a conversation from a task.
    expect(released.body.items[0]?.direction).toBe("release_task");
    expect(released.body.items[0]?.parentId).toBe("run-1");
  });

  it("excludes sessions that started outside the requested window", async () => {
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const { body } = await query(origin, token, {
      queryId: "q-1", kind: "runs", pageSize: 20,
      selection: {
        hostIds: [],
        startedAfter: "2026-01-02T09:30:00.000Z",
        startedBefore: "2026-01-02T10:30:00.000Z",
      },
    });

    // Half-open on both ends: the older boundary is excluded, the newer one is inside.
    expect(body.items.map((row) => row.executionId)).toEqual(["run-b"]);
  });

  it("answers unsupported_query for a kind it does not serve", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface: "Unknown kinds return `unsupported_query`".
    // Answering an empty collection would report "this kind holds nothing" instead.
    const { origin, token } = await listening();

    const { status, body } = await query(origin, token, {
      queryId: "q-1", kind: "probes", selection: { hostIds: [] }, pageSize: 20,
    });

    expect(status).toBe(400);
    expect(body.code).toBe("unsupported_query");
  });

  it("rejects a selection field outside the closed schema", async () => {
    // "Each kind validates a closed schema owned by its domain module; arbitrary SQL, paths and
    // executable predicates are rejected."
    const { origin, token } = await listening();

    const { status, body } = await query(origin, token, {
      queryId: "q-1", kind: "runs", pageSize: 20, selection: { hostIds: [], sql: "select 1" },
    });

    expect(status).toBe(400);
    expect(body.code).toBe("malformed_input");
  });

  it("advertises workspace_queries because it serves the route", async () => {
    const { origin, token } = await listening();
    const hello = (await (await fetch(`${origin}/api/host`, {
      headers: { authorization: `Bearer ${token}` },
    })).json()) as { capabilities: string[] };

    expect(hello.capabilities).toContain("workspace_queries");
  });

  it("omits a session the principal may not read, and gives the page slot to one it may", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface: "Query counts, facets and fragments are
    // filtered before pagination or projection." A row that consumed a slot and was then removed
    // would shorten the page for a reason the reader cannot see.
    const { origin, store, policies, token } = await listening();
    seed(store);
    // Only the oldest row is granted; the other two have no policy and resolve to no grant.
    ensureExecutionPolicy(policies, "run-a");

    const { body } = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
    });

    expect(body.items.map((row) => row.executionId)).toEqual(["run-a"]);
    // The list is complete after one row because the two unreadable rows were never candidates:
    // a page of 2 that returned 1 row and claimed `partial` would promise more that never arrives.
    expect(body.completeness).toBe("complete");
    expect(body.nextCursor).toBeUndefined();
  });

  it("refuses a cursor issued before the policy revision moved", async () => {
    // "Cursors bind principal, policy revision, host, kind and canonical selection." A cursor that
    // outlived a revocation would keep paging rows the reader can no longer see.
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const first = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
    });
    expect(first.body.nextCursor).toBeDefined();

    // Any policy advance changes the fingerprint, including one on an unrelated execution.
    policies.publish({
      id: "ohara://policy/execution/run-c",
      inheritedRefs: [],
      grants: [{ principalId: "host-user", resourceId: "run-c", actions: ["read"] }],
    });

    const stale = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 2,
      cursor: first.body.nextCursor,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("query_cursor_invalid");
  });

  it("returns no rows when the selection names another host", async () => {
    // `hostIds` is part of the closed selection, so it has to mean something: a host that ignored
    // it would answer "these sessions" for a selection that excluded it.
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const { body } = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: ["another-host"] }, pageSize: 20,
    });

    expect(body.items).toEqual([]);
    expect(body.completeness).toBe("complete");
  });

  it("rejects an envelope missing queryId or pageSize", async () => {
    // `docs/host-connection-protocol.md` §HTTP surface spells the envelope
    // `{queryId, kind, selection, cursor?, pageSize}`: only `cursor` is optional. A host that
    // filled in a missing identity or page size would answer a request the contract does not
    // describe, and the client bug that produced it would stay hidden.
    const { origin, store, policies, token } = await listening();
    seed(store);
    authorizeAll(store, policies);

    const withoutId = await query(origin, token, {
      kind: "runs", selection: { hostIds: [] }, pageSize: 20,
    });
    expect(withoutId.status).toBe(400);
    expect(withoutId.body.code).toBe("malformed_input");

    const withoutPageSize = await query(origin, token, {
      queryId: "q-1", kind: "runs", selection: { hostIds: [] },
    });
    expect(withoutPageSize.status).toBe(400);
    expect(withoutPageSize.body.code).toBe("malformed_input");
  });

  it("does not serve the route without a policy store to authorize against", async () => {
    // A host that listed rows without checking a grant would answer a wider question than the
    // contract asks, so it reports the capability as unavailable instead.
    const directory = await root();
    const store = await ExecutionStore.open(directory);
    stores.push(store);
    seed(store);
    const control = new ControlService({
      store, readInput: () => Promise.resolve(""), startExecution: () => Promise.resolve(),
    } as never);
    const server = new HostServer({ port: 0, control, store });
    const published = await server.listen();
    servers.push({ close: () => server.close() });

    const response = await fetch(`${published.origin}/api/query`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: published.origin,
        authorization: `Bearer ${server.credential}`,
      },
      body: JSON.stringify({ queryId: "q-1", kind: "runs", selection: { hostIds: [] }, pageSize: 20 }),
    });

    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("workspace_queries_unavailable");
    const hello = (await (await fetch(`${published.origin}/api/host`, {
      headers: { authorization: `Bearer ${server.credential}` },
    })).json()) as { capabilities: string[] };
    expect(hello.capabilities).not.toContain("workspace_queries");
  });
});
