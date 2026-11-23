import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../../../src/host/server.js";
import { ControlService } from "../../../src/run/control.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";

/**
 * `docs/run-lifecycle.md` §Session listing: `startedAt` is "when the host accepted the action that
 * created the execution, not when its row was written", and a row whose acceptance predates that
 * stamping "carries no start time and reads as unknown rather than as the moment something later
 * wrote it".
 *
 * Both halves matter to the sidebar. Ordering is by this value, so a row dated by its write time
 * sorts against the wrong sessions; and a fabricated date is worse than a missing one, because
 * nothing downstream can tell it apart from a real start.
 */

const roots: string[] = [];
const stores: ExecutionStore[] = [];
const servers: { close: () => Promise<void> }[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-start-time-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(stores.splice(0).map((store) => store.close()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A host with a store, whose control service records request identities durably. */
async function listening(): Promise<{
  origin: string;
  store: ExecutionStore;
  token: string;
}> {
  const directory = await root();
  const store = await ExecutionStore.open(directory);
  stores.push(store);
  const control = new ControlService({
    readInput: () => "input",
    requests: {
      read: (requestId) => store.readRequest(requestId),
      claim: (entry) => store.recordRequest({
        id: entry.requestId, actorId: entry.actorId, payloadRef: entry.requestId,
        payloadHash: entry.payloadHash, state: "claimed", resultRef: "{}",
      }),
      complete: (requestId, entry) => store.completeRequest(requestId, entry.state, entry.resultRef),
    },
  });
  const server = new HostServer({ port: 0, control, store });
  const published = await server.listen();
  servers.push({ close: () => server.close() });
  return { origin: published.origin, store, token: server.credential };
}

function start(origin: string, token: string, requestId: string): Promise<Response> {
  return fetch(`${origin}/api/requests`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, authorization: `Bearer ${token}` },
    body: JSON.stringify({
      requestId,
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w", prompt: "first task" },
    }),
  });
}

describe("an execution's recorded start time", () => {
  it("is the instant the host accepted the action, not the instant its row was written", async () => {
    const { origin, store, token } = await listening();

    const accepted = await start(origin, token, "request-1");
    expect(accepted.status).toBe(202);
    const body = (await accepted.json()) as { executionId: string; acceptedAt?: string };

    // The response carries the stamp the row is written from, so the two name one instant: a row
    // dated by its own clock would disagree with the outcome a retry reproduces.
    expect(body.acceptedAt).toBeDefined();
    expect(store.readExecution(body.executionId)?.startedAt).toBe(body.acceptedAt);
  });

  it("stays absent when the recorded outcome predates the stamp, rather than borrowing the write clock", async () => {
    const { origin, store, token } = await listening();
    // An outcome completed by a build that did not stamp an acceptance time. The row was never
    // written — a persistence failure after the fact leaves exactly this — so this request is the
    // write that has to decide what the row's start is.
    store.recordRequest({
      id: "request-legacy",
      actorId: "host-user",
      payloadRef: "request-legacy",
      payloadHash: JSON.stringify({
        actor: { principalId: "host-user" },
        action: { kind: "start", aboutMeRef: "a", whitherRef: "w", prompt: "first task" },
      }),
      state: "running",
      resultRef: JSON.stringify({
        requestId: "request-legacy",
        accepted: true,
        state: "running",
        executionId: "run-legacy",
        revision: 1,
      }),
    });

    const accepted = await start(origin, token, "request-legacy");
    expect(accepted.status).toBe(202);

    const row = store.readExecution("run-legacy");
    expect(row).toBeDefined();
    // Unknown, not "now": an invented date cannot be told apart from a real start once stored.
    expect(row?.startedAt).toBeUndefined();
  });
});
