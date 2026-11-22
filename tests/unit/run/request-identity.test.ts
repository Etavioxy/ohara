import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ControlService } from "../../../src/run/control.js";

const roots: string[] = [];

async function open(): Promise<{ store: ExecutionStore; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-request-identity-"));
  roots.push(dir);
  return { store: await ExecutionStore.open(dir), dir };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * `docs/run-lifecycle.md`: "Accepted control actions have durable identities before they
 * change execution."
 *
 * The service recorded the request row after `#apply` returned, so a crash between the
 * effect and the record lost the identity: the replay found nothing, ran the action a second
 * time, and a second execution started from one submission. The row has to exist before the
 * action does — which means its outcome cannot be written yet, only claimed.
 */
describe("a control action's durable identity", () => {
  it("is claimed before the effect, and completed after", async () => {
    const { store } = await open();
    const seen: string[] = [];
    const control = new ControlService({
      // The effect itself, recorded in the same order list: a claim that happened after the
      // input was read is a claim written after the effect, which is exactly what a crash
      // between the two makes unrecoverable.
      readInput: () => {
        seen.push("effect");
        return "input";
      },
      requests: {
        read: (requestId) => store.readRequest(requestId),
        claim: (entry) => {
          seen.push(`claim:${entry.requestId}`);
          store.recordRequest({
            id: entry.requestId,
            actorId: entry.actorId,
            payloadRef: entry.requestId,
            payloadHash: entry.payloadHash,
            state: "claimed",
            resultRef: "{}",
          });
        },
        complete: (requestId, entry) => {
          seen.push(`complete:${requestId}`);
          store.completeRequest(requestId, entry.state, entry.resultRef);
        },
      },
    });

    const outcome = await control.submit({
      requestId: "request-1",
      actor: { principalId: "host-user" },
      action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
    });

    // The claim precedes the effect, and the completion follows it: anything else leaves a
    // window where the action happened and no identity names it.
    expect(seen).toEqual(["claim:request-1", "effect", "effect", "complete:request-1"]);
    expect(outcome.executionId).toBeDefined();
    await store.close();
  });

  it("finds a claimed but unfinished request instead of running it again", async () => {
    const { store } = await open();
    let applied = 0;
    const control = new ControlService({
      readInput: () => { applied += 1; return "input"; },
      requests: {
        read: (requestId) => store.readRequest(requestId),
        claim: (entry) => store.recordRequest({
          id: entry.requestId, actorId: entry.actorId, payloadRef: entry.requestId,
          payloadHash: entry.payloadHash, state: "claimed", resultRef: "{}",
        }),
        complete: (requestId, entry) => store.completeRequest(requestId, entry.state, entry.resultRef),
      },
    });
    // A crash between the claim and the effect leaves exactly this row.
    store.recordRequest({
      id: "request-crashed", actorId: "host-user", payloadRef: "request-crashed",
      payloadHash: JSON.stringify({ actor: { principalId: "host-user" }, action: { kind: "start", aboutMeRef: "a", whitherRef: "w" } }),
      state: "claimed", resultRef: "{}",
    });

    // The replay is refused as unresolved rather than executed: "a crash between an external
    // effect and its native result is preserved as an unresolved action, not inferred
    // success" (`docs/storage.md`). Running it again would be the duplicate the identity
    // exists to prevent.
    await expect(
      control.submit({
        requestId: "request-crashed",
        actor: { principalId: "host-user" },
        action: { kind: "start", aboutMeRef: "a", whitherRef: "w" },
      }),
    ).rejects.toThrow(/unresolved/);
    expect(applied).toBe(0);
    await store.close();
  });
});
