import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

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
  const control = new ControlService({
    store,
    readInput: () => Promise.resolve(""),
    startExecution: () => Promise.resolve(),
  } as never);
  const server = new HostServer({ port: 0, control, store });
  const published = await server.listen();
  servers.push({ close: () => server.close() });
  return { origin: published.origin, store, token: server.credential };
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
    const { origin, store, token } = await listening();
    seed(store);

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
    const { origin, store, token } = await listening();
    seed(store);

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
    const { origin, store, token } = await listening();
    seed(store);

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
    const { origin, store, token } = await listening();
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
    const { origin, store, token } = await listening();
    seed(store);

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
});
