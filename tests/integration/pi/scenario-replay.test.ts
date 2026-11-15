import { afterEach, describe, expect, it } from "vitest";
import { ScenarioKernel } from "../../../src/scenarios/scenario-kernel.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-replay-"));
  roots.push(dir);
  return dir;
}

/** The trace without the identities a process assigns, which are not replayable. */
function normalized(kernel: ScenarioKernel): unknown {
  const described = kernel.describe() as {
    position: number;
    logicalTime: string;
    trace: readonly { position: number; logicalTime: string; kind: string; actor?: string; status: string; code?: string }[];
  };
  return {
    position: described.position,
    logicalTime: described.logicalTime,
    trace: described.trace.map((entry) => ({
      position: entry.position,
      logicalTime: entry.logicalTime,
      kind: entry.kind,
      ...(entry.actor === undefined ? {} : { actor: entry.actor }),
      status: entry.status,
      ...(entry.code === undefined ? {} : { code: entry.code }),
    })),
  };
}

describe("replaying a designed sequence", () => {
  it("produces the same normalized trace from the same program and seed", async () => {
    // The contract says replaying the same program and seed gives the same
    // normalized trace. Without this the "replay" half of the acceptance
    // criterion is a claim nothing checks.
    const first = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    let firstTrace: unknown;
    try {
      await first.runUntil("inspect-waiting");
      firstTrace = normalized(first);
    } finally {
      await first.close();
    }

    const second = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "fixed" });
    try {
      await second.runUntil("inspect-waiting");
      expect(normalized(second)).toEqual(firstTrace);
    } finally {
      await second.close();
    }
  }, 20_000);

  it("reaches the same barrier from a fresh dataset", async () => {
    const first = await ScenarioKernel.open({ root: await root(), packId: "daily-and-fork", seed: "fixed" });
    let firstPosition: number;
    try {
      firstPosition = (await first.runUntil("fork-initial")).position;
    } finally {
      await first.close();
    }

    const second = await ScenarioKernel.open({ root: await root(), packId: "daily-and-fork", seed: "fixed" });
    try {
      expect((await second.runUntil("fork-initial")).position).toBe(firstPosition);
    } finally {
      await second.close();
    }
  }, 20_000);

  it("records the seed it was given, so a trace names the dataset it came from", async () => {
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "recursive-work", seed: "another" });
    try {
      expect(kernel.describe()).toMatchObject({ seed: "another" });
    } finally {
      await kernel.close();
    }
  }, 20_000);
});

describe("a pack with a fork actor", () => {
  it("launches the fork when the program first addresses it", async () => {
    // A fork is an independently directed execution, so it starts when the
    // program first addresses it. Without that the pack's first fork step is
    // reported as unsupported and the sequence cannot run at all.
    const kernel = await ScenarioKernel.open({ root: await root(), packId: "daily-and-fork", seed: "fixed" });
    try {
      kernel.release("start-daily");
      await kernel.step();
      // The second gate is reached before it can be released, so the program is
      // stepped to it first and only then released.
      await kernel.step();
      kernel.release("fork-initial");
      await kernel.step();
      const progress = await kernel.step();

      expect(progress.blockedOn).toBeUndefined();
      const described = kernel.describe() as { executionIds: Record<string, string> };
      expect(Object.keys(described.executionIds).sort()).toEqual(["conversation", "main"]);
    } finally {
      await kernel.close();
    }
  }, 20_000);
});
