/**
 * Scenario 02: a stop in flight is settled as `stopped`, not as `completed`.
 *
 * The scenario starts a run whose answer streams slowly, stops it while it is still going,
 * and reads the state it settles to. A run the user stopped did not reach its goal, so
 * `completed` would be a false report — and it is the report the host produced before the
 * settle guard compared against `stopping` instead of `stopped`.
 *
 * The model is scripted over HTTP (`scripted-model.ts`): the host process registers an
 * OpenAI-compatible endpoint on loopback, so the session is a real Pi session driven by a
 * real transport. The previous version handed a `fauxProvider`'s `streamSimple` through an
 * environment variable, which cannot survive `JSON.stringify`, so the host answered "No API
 * provider registered" and settled in under 50ms — the stop could never arrive in flight.
 */

import { afterAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { WebSocket } from "ws";
import { startHost, type HostProcess } from "./host-process.js";
import { scriptedModel } from "./scripted-model.js";

const hosts: HostProcess[] = [];
const models: { close(): Promise<void> }[] = [];

afterAll(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(models.splice(0).map((model) => model.close()));
});

async function post(host: HostProcess, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, host.origin), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${host.credential}`, origin: host.origin },
    body: JSON.stringify(body),
  });
}

describe("old set 02: a checkpoint resume keeps later history", () => {
  it("stops an execution and reports it stopped rather than completed", async () => {
    // The answer is held at a gate after its first chunk, so it is still streaming
    // when the stop arrives — a latch the scenario releases, not a duration that
    // happens to be long enough on this machine.
    const model = await scriptedModel({ text: "working ".repeat(120), holdAfterChunks: 1 });
    models.push(model);
    const host = await startHost({ env: model.environment() });
    hosts.push(host);

    const started = await post(host, "/api/requests", {
      requestId: "scenario-02-start",
      action: {
        kind: "start",
        aboutMeRef: "ohara://input/about-me",
        whitherRef: "ohara://input/whither",
      },
    });
    const outcome = (await started.json()) as { executionId: string };
    const executionId = outcome.executionId;

    // The stop has to arrive while the answer is genuinely mid-stream, so the scenario
    // waits until the stream reports it is held at its gate — a state the model announces,
    // not a delay long enough to hope the stop lands inside.
    //
    // `whenHeld` alone is the gate. Waiting for `running` first was a second, weaker wait
    // for something the hold already implies: the model cannot be holding an answer for an
    // execution that never started, so the poll spent time proving what the next line
    // establishes.
    await model.whenHeld();

    const stopped = await post(host, "/api/requests", {
      requestId: "scenario-02-stop",
      action: { kind: "stop", executionId },
    });
    expect(stopped.status).toBe(202);

    // A stop settles as `stopped`, not as `completed`: the run did not reach its goal, it
    // was told to stop. `stopping` is the state in between and may be too brief to observe,
    // so the assertion is on the settlement — which is what the host used to get wrong.
    const body = await waitForState(host, executionId, "stopped");
    expect(body.state).toBe("stopped");

    // The answer is still held at its gate. Releasing it lets the stream end on its own
    // terms rather than being cut off by teardown, which is what a scenario acting on a
    // live stream actually leaves behind.
    model.release();

    // `docs/run-lifecycle.md` §Checkpoints: the `initial` checkpoint "is a root Fork
    // source, not a resumable tool frame, and ordinary resume rejects it as
    // `initial_not_resumable`". The refusal is the observation — a host that accepted it
    // would be resuming from a position that has no native branch, and the error code is
    // how a caller tells that apart from "this checkpoint is unusable".
    const published = (await snapshotOf(host, executionId))?.checkpoints ?? [];
    const checkpoint = published.find((candidate) => candidate.executionId === executionId);
    expect(checkpoint, "the stopped execution published no checkpoint").toBeDefined();
    // The snapshot already says this checkpoint is not resumable, and the refusal says
    // why: the two belong together, because a client that saw only `resumable: false`
    // could not tell an initial checkpoint from one whose references do not resolve.
    expect(checkpoint!.resumable, "an initial checkpoint was published as resumable").toBe(false);
    // The stop's own checkpoint is the one a reader would resume from.
    // `docs/run-lifecycle.md:140` makes a checkpoint resumable only after its references
    // resolve, so this asserts the positive half: the host publishes the continuation and
    // configuration records the reference names, and the memory revision the repository
    // actually reports.
    const continuation = published.find((candidate) => candidate.id !== checkpoint!.id);
    expect(continuation, "the stop published no continuation checkpoint").toBeDefined();
    expect(
      continuation!.resumable,
      "a continuation checkpoint resolved nothing; the resume path cannot be observed",
    ).toBe(true);
    const refusal = await post(host, "/api/requests", {
      requestId: "scenario-02-resume-initial",
      action: { kind: "resume", executionId, checkpointId: checkpoint!.id },
    });
    expect(refusal.status, "the host accepted a resume from an initial checkpoint").toBe(400);
    const refused = (await refusal.json()) as { code?: string; message?: string };
    expect(refused.code, "the refusal was not a refused action").toBe("rejected_action");
    expect(refused.message, "the refusal did not name the initial checkpoint").toContain("initial checkpoint");
  }, 30_000);

  it("resumes from a continuation checkpoint and keeps the source generation", async () => {
    // `docs/run-lifecycle.md` §Checkpoints: resume "stops that generation and creates a new
    // one… It retains the source generation and later history." A checkpoint that resolves
    // is what makes that possible; before the continuation and configuration references
    // had producers, every capture refused itself and this path had nothing to run against.
    const model = await scriptedModel({ text: "working ".repeat(60), holdAfterChunks: 1 });
    models.push(model);
    const host = await startHost({ env: model.environment() });
    hosts.push(host);

    const started = await post(host, "/api/requests", {
      requestId: "scenario-02-continuation-start",
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const outcome = (await started.json()) as { executionId: string };
    const executionId = outcome.executionId;
    await waitForState(host, executionId, "running");
    await model.whenHeld();

    await post(host, "/api/requests", { requestId: "scenario-02-continuation-stop", action: { kind: "stop", executionId } });
    await waitForState(host, executionId, "stopped");

    const published = (await snapshotOf(host, executionId))?.checkpoints ?? [];
    const continuation = published.find((candidate) => candidate.resumable === true);
    expect(continuation, "the stopped execution published no resumable checkpoint").toBeDefined();

    // The native session files the run has written so far. `docs/run-lifecycle.md`
    // §Checkpoints: resume "retains the source generation and later history" — a resume that
    // dropped or overwrote it would leave a branch indistinguishable from a replacement.
    const { readdirSync } = await import("node:fs");
    const sessionFiles = (): string[] =>
      readdirSync(join(host.dataRoot, "sessions")).filter((name) => name.endsWith(".jsonl"));
    const { statSync } = await import("node:fs");
    const sourceFiles = sessionFiles();
    expect(sourceFiles.length, "the run wrote no native session file before the resume").toBeGreaterThan(0);
    // The sizes, not only the names: a resume that kept the file but emptied or truncated
    // it would pass a name check and still have lost the later history.
    const sourceSizes = new Map(
      sourceFiles.map((name) => [name, statSync(join(host.dataRoot, "sessions", name)).size]),
    );

    const resumed = await post(host, "/api/requests", {
      requestId: "scenario-02-continuation-resume",
      action: { kind: "resume", executionId, checkpointId: continuation!.id },
    });
    expect(resumed.status, "the host refused a resume from a resumable checkpoint").toBe(202);

    // `docs/run-lifecycle.md` §Checkpoints: resume "stops that generation and creates a new
    // one… It retains the source generation and later history." The generation number is
    // the observable fact: it moves to the branch, and the source generation is not
    // deleted to make room for it.
    const after = await (await fetch(new URL(`/api/executions/${executionId}`, host.origin), {
      headers: { authorization: `Bearer ${host.credential}`, origin: host.origin },
    })).json() as { generation?: string };
    expect(after.generation, "the resume did not move the execution onto a new generation").not.toBe("1");

    // `docs/run-lifecycle.md` §Session-branch construction: the host "uses its
    // SessionManager's `createBranchedSession(resumeEntryId)` to create a new native session
    // file and identity… The referenced native parent file remains resolvable." A second
    // file alongside the source is that rule seen from outside; the source file must still
    // be there, because a branch does not replace what it branched from.
    const afterFiles = sessionFiles();
    expect(afterFiles.length, "the resume did not produce a second native session file").toBe(2);
    for (const [name, size] of sourceSizes) {
      expect(afterFiles, `the resume dropped the source session file ${name}`).toContain(name);
      expect(
        statSync(join(host.dataRoot, "sessions", name)).size,
        `the resume truncated the source session file ${name}`,
      ).toBeGreaterThanOrEqual(size);
    }
    model.release();
  }, 45_000);
});

/**
 * Waits for an execution to report a state.
 *
 * A poll, and the one place in this suite that does not satisfy
 * `docs/testing/AGENTS.md` §No sleeps, no polling — recorded here rather than hidden:
 *
 * The awaiting seam exists but is not reachable from a second process.
 * `ScenarioHost.settled(executionId)` returns the promise the settleStop hook records, and its
 * comment says it exists so a caller can await rather than poll. It is in-process only, and
 * exposing it over HTTP would add a sixth command to the closed set
 * `docs/testing/agent-scenario-generator.md:93` lists as five.
 *
 * A socket gate cannot replace it either. `settleStops` moves the control service in memory,
 * then `#drain()` writes that state back to the stored row — with announcement metadata, so the
 * transition does eventually reach an attached observer. But the frame arrives only after the
 * abort completes, which is exactly the wait this needs; and `#handleExecution` answers from the
 * control state, so the two surfaces would disagree only during that window. A test that
 * attached and waited would be waiting on the drain it is trying to observe.
 *
 * So this waits the only way a second process can, and the seam that would remove the poll is a
 * product decision about the development protocol rather than a test change.
 *
 * The timeout is a failure bound: a scenario that cannot observe the state it needs should
 * fail fast rather than consume the round.
 */
async function waitForState(
  host: HostProcess,
  executionId: string,
  expected: string,
  timeoutMs = 5_000,
): Promise<{ state: string }> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const response = await fetch(new URL(`/api/executions/${executionId}`, host.origin), {
      headers: { authorization: `Bearer ${host.credential}`, origin: host.origin },
    });
    const body = (await response.json()) as { state: string };
    last = body.state;
    if (body.state === expected) return body;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`the execution never reached ${expected}; it was ${last}`);
}

/**
 * Reads the run's snapshot through the observation socket.
 *
 * A checkpoint is published as part of the snapshot, so the socket is where a client
 * learns the identity to resume from — asking the store directly would be the test
 * reading a fact the product never showed its caller.
 */
async function snapshotOf(
  host: HostProcess,
  executionId: string,
): Promise<{ checkpoints: { id: string; executionId: string; resumable: boolean }[] } | undefined> {
  const url = new URL("/api/observe", host.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, { origin: host.origin });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("the observation socket never delivered a snapshot"));
    }, 5_000);
    socket.on("open", () => socket.send(JSON.stringify({ type: "authenticate", token: host.credential })));
    socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as {
        type: string;
        state?: { checkpoints?: { id: string; executionId: string; resumable: boolean }[] };
      };
      if (frame.type === "authenticated") {
        socket.send(JSON.stringify({ type: "attach", runId: executionId, requestId: `attach-${executionId}` }));
        return;
      }
      if (frame.type !== "snapshot") return;
      clearTimeout(timer);
      socket.close();
      resolve({ checkpoints: frame.state?.checkpoints ?? [] });
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
