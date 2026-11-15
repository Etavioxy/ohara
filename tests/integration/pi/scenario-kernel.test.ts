import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ScenarioKernel } from "../../../src/scenarios/scenario-kernel.js";
import { parseReference } from "../../../src/storage/reference.js";
import { afterEach, describe, expect, it } from "vitest";

/** Roots created by a fixture; a failed setup must not leak one. */
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// This is the scripted-session lane, not a second native Pi compatibility claim.
describe("isolated scenarios over actual host domain modules", () => {
  it("rejects a competing control while the previous step is still publishing real records", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-scenario-kernel-"));
    roots.push(root);
    const kernel = await ScenarioKernel.open({ root, packId: "recursive-work", seed: "fixed" });
    let competing: Promise<unknown> | undefined;
    const unsubscribe = kernel.store.onEvent(() => {
      if (competing !== undefined) return;
      competing = kernel.step();
      void competing.catch(() => undefined);
    });
    try {
      await kernel.step();
      expect(competing).toBeDefined();
      await expect(competing).rejects.toThrow("scenario_control_busy");
      expect(kernel.describe().position).toBe(1);
    } finally {
      unsubscribe();
      await kernel.close();
      if (!root.startsWith(join(tmpdir(), "ohara-scenario-kernel-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);

  it("joins real child settlements and publishes readable invocation records before the root completes", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-scenario-kernel-"));
    roots.push(root);
    const kernel = await ScenarioKernel.open({ root, packId: "recursive-work", seed: "fixed" });
    try {
      await kernel.runUntil("inspect-waiting");
      kernel.release("inspect-waiting");
      expect(await kernel.runUntil("open-report")).toEqual({ position: 15, blockedOn: "open-report" });
      const references = kernel.describe().recordRefs;
      // The pack's initial material is published before any execution starts,
      // so it is one of the references; the rest are the invocations the run
      // actually recorded.
      const invocations = references.filter((reference) => parseReference(reference).kind === "invocation");
      expect(invocations).toHaveLength(3);
      expect(references.filter((reference) => parseReference(reference).kind === "material")).toHaveLength(1);
      for (const reference of invocations) {
        const parsed = parseReference(reference);
        const record = await kernel.readRecord("host-user", parsed.id, parsed.revision);
        expect(record?.kind).toBe("invocation");
        expect(JSON.parse(record!.body)).toMatchObject({ state: "settled", result: { outcome: "completed" } });
      }
      kernel.release("open-report");
      await kernel.step();
      await kernel.step();
      expect(kernel.snapshot("host-user", kernel.runId)!.executions.every((execution) => execution.state === "completed")).toBe(true);
    } finally {
      await kernel.close();
      if (!root.startsWith(join(tmpdir(), "ohara-scenario-kernel-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);

  it("creates nested and parallel child records from real RLM tool calls, not a precomputed client tree", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-scenario-kernel-"));
    roots.push(root);
    const kernel = await ScenarioKernel.open({ root, packId: "recursive-work", seed: "fixed" });
    try {
      const progress = await kernel.runUntil("inspect-waiting");
      expect(progress).toEqual({ position: 5, blockedOn: "inspect-waiting" });
      const ids = kernel.describe().executionIds;
      expect(Object.keys(ids).sort()).toEqual(["alternatives", "evidence", "main", "verification"]);
      const executions = kernel.snapshot("host-user", kernel.runId)!.executions;
      const byId = new Map(executions.map((execution) => [execution.id, execution]));

      expect(executions).toHaveLength(4);
      expect(byId.get(ids.main!)).toMatchObject({ role: "main", state: "waiting" });
      expect(byId.get(ids.evidence!)).toMatchObject({ role: "child", parentId: ids.main, state: "waiting" });
      expect(byId.get(ids.alternatives!)).toMatchObject({ role: "child", parentId: ids.main, state: "running" });
      expect(byId.get(ids.verification!)).toMatchObject({ role: "child", parentId: ids.evidence });
      expect(executions.every((execution) => execution.activeEntryRefs.length > 0)).toBe(true);
      expect(kernel.snapshot("stranger", kernel.runId)).toBeUndefined();
    } finally {
      await kernel.close();
      if (!root.startsWith(join(tmpdir(), "ohara-scenario-kernel-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);
});
