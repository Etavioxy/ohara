import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ScenarioKernel } from "../../../src/scenarios/scenario-kernel.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-cancel-"));
  roots.push(dir);
  return dir;
}

describe("cancelling a designed sequence", () => {
  it("accepts a stop through the control path and reports it as stopping", async () => {
    // The acceptance criterion names cancellation. Without a check through the
    // control path, "cancel" is a claim nothing exercises.
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;
      const revision = kernel.control.revisionOf(runId)!;

      const outcome = await kernel.control.submit({
        requestId: "cancel-1",
        actor: { principalId: "host-user" },
        action: { kind: "stop", executionId: runId },
        expectedRevision: revision,
      });

      expect(outcome.accepted).toBe(true);
      // Acceptance is not completion: the execution is stopping, not stopped.
      expect(kernel.control.stateOf(runId)).toBe("stopping");
    } finally {
      await kernel.close();
    }
  }, 20_000);

  it("refuses a stop whose expected revision is stale", async () => {
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;

      // The failure is asserted by its code, not by its message: a caller
      // distinguishes a stale revision from any other refusal by the code.
      await expect(kernel.control.submit({
        requestId: "cancel-stale",
        actor: { principalId: "host-user" },
        action: { kind: "stop", executionId: runId },
        expectedRevision: 0,
      })).rejects.toThrow(expect.objectContaining({ code: "revision_conflict" }));
      // A refused action changes nothing.
      expect(kernel.control.stateOf(runId)).not.toBe("stopping");
    } finally {
      await kernel.close();
    }
  }, 20_000);

  it("returns the recorded outcome for a repeated request identity", async () => {
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;
      const request = {
        requestId: "cancel-repeat",
        actor: { principalId: "host-user" },
        action: { kind: "stop" as const, executionId: runId },
        expectedRevision: kernel.control.revisionOf(runId)!,
      };

      const first = await kernel.control.submit(request);
      const second = await kernel.control.submit(request);

      expect(second).toEqual(first);
    } finally {
      await kernel.close();
    }
  }, 20_000);
});

describe("a cancelled sequence stops advancing", () => {
  it("refuses to step after an accepted stop", async () => {
    // Acceptance is not completion, but a stopped execution must not keep
    // producing work: the player would otherwise run the whole program after
    // the user asked it to stop.
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;
      await kernel.control.submit({
        requestId: "cancel-then-step",
        actor: { principalId: "host-user" },
        action: { kind: "stop", executionId: runId },
        expectedRevision: kernel.control.revisionOf(runId)!,
      });
      const before = kernel.describe().position;

      await expect(kernel.step()).rejects.toThrow(expect.objectContaining({ code: "scenario_stopped" }));

      expect(kernel.describe().position).toBe(before);
    } finally {
      await kernel.close();
    }
  }, 20_000);
});

describe("a stop settles", () => {
  it("reaches stopped rather than staying in stopping", async () => {
    // An accepted stop that never settles leaves the execution reported as
    // stopping forever, and the live session is never aborted. The control
    // service exposes settlement; the kernel has to call it.
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;
      await kernel.control.submit({
        requestId: "cancel-settle",
        actor: { principalId: "host-user" },
        action: { kind: "stop", executionId: runId },
        expectedRevision: kernel.control.revisionOf(runId)!,
      });

      // The kernel settles the stop once the work it owns has been cancelled.
      await kernel.settleStops();

      expect(kernel.control.stateOf(runId)).toBe("stopped");
    } finally {
      await kernel.close();
    }
  }, 20_000);

  it("aborts the session the stopped execution was running", async () => {
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      const runId = kernel.runId;
      await kernel.control.submit({
        requestId: "cancel-abort",
        actor: { principalId: "host-user" },
        action: { kind: "stop", executionId: runId },
        expectedRevision: kernel.control.revisionOf(runId)!,
      });

      await kernel.settleStops();

      // A stopped execution's session is aborted, not left able to publish.
      expect(kernel.isSessionAborted(runId)).toBe(true);
    } finally {
      await kernel.close();
    }
  }, 20_000);
});
