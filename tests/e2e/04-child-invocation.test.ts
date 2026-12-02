/**
 * Scenario 04: a child invocation returns its result to the caller.
 *
 * Two halves, both reachable today. The entry half covers `_` refusing a path
 * that escapes the toolset root, refusing a path outside the authorized command
 * paths, and listing a category's children without executing anything.
 *
 * The child-invocation half drives the real `rlm` tool over the real runtime and
 * the real store: a caller invokes a child, the child's result comes back to the
 * caller's slot, and the invocation is readable afterwards through the host's
 * own record service. It runs against a scripted child launcher, because a real
 * provider is not available without a credential and this scenario is about the
 * invocation's identity, budget and return path rather than model quality.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readInvocationResult } from "../../src/rlm/invocation-result.js";

const directories: string[] = [];

/**
 * The instant these published records are stamped with.
 *
 * `docs/testing/AGENTS.md` §Determinism: the same input yields the same output, and a
 * wall-clock read makes two runs differ for a reason this scenario did not choose. Nothing
 * here asserts the value, so a fixed logical instant is the whole requirement.
 */
const RECORDED_AT = "2024-01-01T00:00:00.000Z";

afterAll(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `_` with a toolset root, the way a shell would. */
async function runEntry(toolsetRoot: string, args: string[]): Promise<Run> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(process.cwd(), "dist", "cli", "invocation-entry.js"), ...args], {
      env: { ...process.env, OHARA_TOOLSET_ROOT: toolsetRoot },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** A toolset with one executable filed under a category. */
async function toolset(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ohara-toolset-"));
  directories.push(root);
  await mkdir(join(root, "finance", "tax"), { recursive: true });
  await writeFile(join(root, "finance", "tax", "e-tax"), "#!/bin/sh\necho ran\n", { mode: 0o700 });
  await writeFile(
    join(root, "finance", "tax", "e-tax.traits.json"),
    JSON.stringify({ effects: ["read"], resourceClasses: [] }),
    { mode: 0o600 },
  );
  return root;
}

describe("old set 04: `_` refuses what it must refuse", () => {
  it("refuses a path that escapes the toolset root before executing anything", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["../../etc/passwd"]);

    // The refusal happens before an executable is resolved, so nothing ran.
    expect(run.code).not.toBe(0);
    expect(run.stdout).not.toContain("ran");
  }, 15_000);

  it("lists a category's children and executes nothing", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax"]);

    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe("e-tax");
    // A category path is a discovery request: the executable under it did not run.
    expect(run.stdout).not.toContain("ran");
  }, 15_000);

  it("executes the resolved executable with the passthrough argv", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax/e-tax", "submit", "return.csv"]);

    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe("ran");
  }, 15_000);

  it("refuses a path that is not in the catalog", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax/not-registered"]);

    expect(run.code).not.toBe(0);
    expect(run.stdout).not.toContain("ran");
  }, 15_000);
});

/**
 * The child-invocation half.
 *
 * `docs/rlm-runtime.md` §Invocation Interface: "One invocation owns one child
 * session and its result slot. The host settles each result slot once and
 * returns it as the parent Pi tool result." The runtime, the tool and the store
 * are the host's own; only the child launcher is a substitute, because a real
 * provider needs a credential this scenario must not require.
 */
describe("old set 04: a child invocation returns its result to the caller", () => {
  it("returns the child's report to the caller and records the invocation", async () => {
    const { ExecutionStore } = await import("../../src/storage/execution-store.js");
    const { buildRlmRuntime } = await import("../../src/rlm/services.js");
    const { rlmTool } = await import("../../src/pi/rlm-tool.js");

    const root = await mkdtemp(join(tmpdir(), "ohara-invocation-"));
    directories.push(root);
    const store = await ExecutionStore.open(root);
    const { ContentObjectStore } = await import("../../src/storage/content-objects.js");
    const { RecordService } = await import("../../src/storage/records.js");
    const records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      const launched: string[] = [];
      const runtime = buildRlmRuntime({
        limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
        resolveProfile: (ref) => ({
          profileId: ref, provider: "stub", model: "stub-model", capabilities: ["tool_use"],
        }),
        callerScopeOf: () => "ohara://scope/main?revision=1",
        intersectScope: (_caller, requested) => requested,
        parentChainOf: () => [],
        launchChild: async (request) => {
          launched.push(request.task);
          return {
            childExecutionId: "child-1",
            reportRef: "ohara://report/child-1?revision=1",
            probeRecordRefs: [],
            unresolved: [],
          };
        },
        recordInvocation: (record) => {
          store.recordInvocation({
            invocationId: record.invocationId,
            requestId: record.requestId,
            callerExecutionId: record.callerExecutionId,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
            depth: record.depth,
            state: record.state,
            parentToolCallId: record.parentToolCallId,
            payloadHash: record.payloadHash,
          });
          store.updateInvocation({
            invocationId: record.invocationId,
            state: record.state,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
          });
        },
        settleInvocation: async (record: { invocationId: string; requestId: string; callerExecutionId: string;
          childExecutionId?: string; depth: number; state: string; parentToolCallId: string;
          payloadHash: string; result?: unknown }) => {
          // The result is published through the real record service before the
          // row settles, so the row a restart reads carries a reference that
          // resolves.
          const resultRef = `ohara://invocation/${record.invocationId}?revision=1`;
          await records.publish(
            {
              // The record row is keyed by the bare domain id; the reference is
              // what the row holds and the reader parses back.
              id: record.invocationId,
              revision: "1",
              kind: "invocation",
              content: JSON.stringify(record.result),
              policyRef: "ohara://policy/execution-1?revision=1",
              recordedAt: RECORDED_AT,
            },
            () => true,
          );
          store.recordInvocation({
            invocationId: record.invocationId,
            requestId: record.requestId,
            callerExecutionId: record.callerExecutionId,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
            depth: record.depth,
            state: record.state,
            parentToolCallId: record.parentToolCallId,
            payloadHash: record.payloadHash,
            resultRef,
          });
        },
      });
      const tool = rlmTool({ runtime, childProfileRef: () => "profile-child" });

      const result = await tool.execute(
        { toolCallId: "call-1", signal: undefined, scope: { executionId: "execution-1", generation: "1" } },
        { task: "investigate the visa route", scopeRef: "ohara://scope/child?revision=1" } as never,
      );

      // The child's report is the caller's tool result, not a summary of it.
      expect(result.isError).toBeUndefined();
      expect(result.content).toBe("ohara://report/child-1?revision=1");
      expect(launched).toEqual(["investigate the visa route"]);

      // The invocation is readable afterwards through the store, which is what a
      // restart reconciles against.
      const recorded = store.readInvocationByRequest("rlm-call-1");
      expect(recorded).toMatchObject({
        callerExecutionId: "execution-1",
        childExecutionId: "child-1",
        state: "settled",
        parentToolCallId: "call-1",
      });
    } finally {
      await store.close();
    }
  }, 20_000);

  it("returns the recorded result instead of launching a second child", async () => {
    const { ExecutionStore } = await import("../../src/storage/execution-store.js");
    const { buildRlmRuntime } = await import("../../src/rlm/services.js");
    const { rlmTool } = await import("../../src/pi/rlm-tool.js");

    const root = await mkdtemp(join(tmpdir(), "ohara-invocation-"));
    directories.push(root);
    const store = await ExecutionStore.open(root);
    const { ContentObjectStore } = await import("../../src/storage/content-objects.js");
    const { RecordService } = await import("../../src/storage/records.js");
    const records = new RecordService(store, new ContentObjectStore(join(root, "objects")));
    try {
      store.recordExecution({
        id: "execution-1", rootRunId: "execution-1", role: "main",
        activeGeneration: "1", state: "running", revision: 1,
      });
      const launched: string[] = [];
      const options = {
        limits: { maxDepth: 3, maxInvocations: 5, maxRunnableChildren: 2 },
        resolveProfile: (ref: string) => ({
          profileId: ref, provider: "stub", model: "stub-model", capabilities: ["tool_use"],
        }),
        callerScopeOf: () => "ohara://scope/main?revision=1",
        intersectScope: (_caller: string, requested: string) => requested,
        parentChainOf: () => [],
        launchChild: async (request: { task: string }) => {
          launched.push(request.task);
          return {
            childExecutionId: "child-1",
            reportRef: "ohara://report/child-1?revision=1",
            probeRecordRefs: [],
            unresolved: [],
          };
        },
        recordInvocation: (record: { invocationId: string; requestId: string; callerExecutionId: string;
          childExecutionId?: string; depth: number; state: string; parentToolCallId: string;
          payloadHash: string }) => {
          store.recordInvocation({
            invocationId: record.invocationId,
            requestId: record.requestId,
            callerExecutionId: record.callerExecutionId,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
            depth: record.depth,
            state: record.state,
            parentToolCallId: record.parentToolCallId,
            payloadHash: record.payloadHash,
          });
          store.updateInvocation({
            invocationId: record.invocationId,
            state: record.state,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
          });
        },
        settleInvocation: async (record: { invocationId: string; requestId: string; callerExecutionId: string;
          childExecutionId?: string; depth: number; state: string; parentToolCallId: string;
          payloadHash: string; result?: unknown }) => {
          // The result is published through the real record service before the
          // row settles, so the row a restart reads carries a reference that
          // resolves.
          const resultRef = `ohara://invocation/${record.invocationId}?revision=1`;
          await records.publish(
            {
              // The record row is keyed by the bare domain id; the reference is
              // what the row holds and the reader parses back.
              id: record.invocationId,
              revision: "1",
              kind: "invocation",
              content: JSON.stringify(record.result),
              policyRef: "ohara://policy/execution-1?revision=1",
              recordedAt: RECORDED_AT,
            },
            () => true,
          );
          store.recordInvocation({
            invocationId: record.invocationId,
            requestId: record.requestId,
            callerExecutionId: record.callerExecutionId,
            ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
            depth: record.depth,
            state: record.state,
            parentToolCallId: record.parentToolCallId,
            payloadHash: record.payloadHash,
            resultRef,
          });
        },
      };
      const first = buildRlmRuntime(options);
      const tool = rlmTool({ runtime: first, childProfileRef: () => "profile-child" });
      const context = {
        toolCallId: "call-1", signal: undefined,
        scope: { executionId: "execution-1", generation: "1" },
      };
      await tool.execute(context, { task: "investigate", scopeRef: "ohara://scope/child?revision=1" } as never);

      // A second runtime over the same store is the restart: it has no in-memory
      // record of the first invocation, so only the persisted row can stop it
      // from launching the same child again.
      const second = buildRlmRuntime({
        ...options,
        findInvocation: (requestId) => {
          const row = store.readInvocationByRequest(requestId);
          if (row === undefined) return undefined;
          return {
            invocationId: row.invocationId,
            requestId: row.requestId,
            callerExecutionId: row.callerExecutionId,
            ...(row.childExecutionId === undefined ? {} : { childExecutionId: row.childExecutionId }),
            depth: row.depth,
            state: row.state as "pending" | "settled" | "cancelled" | "retained" | "failed",
            parentToolCallId: row.parentToolCallId,
            payloadHash: row.payloadHash,
            // The result is read back with the row, the way the host's own
            // adoption does: an adopted decided slot carries the result the
            // settlement published.
            //
            // This lane is about restart reconciliation, not authority: the scenario writes
            // its records under one host-user policy and never revokes it, so the authority
            // answers yes. The denial path is checked where it belongs, in
            // `tests/unit/rlm/invocation-result.test.ts`.
            ...(row.resultRef === undefined
              ? {}
              : { result: readInvocationResult(row.resultRef, store, root, () => true) }),
          };
        },
      });
      const restarted = rlmTool({ runtime: second, childProfileRef: () => "profile-child" });
      const result = await restarted.execute(context, {
        task: "investigate", scopeRef: "ohara://scope/child?revision=1",
      } as never);

      // The child ran once. A restart that launched it again would repeat the
      // side effect the persisted row exists to prevent.
      expect(launched).toEqual(["investigate"]);
      expect(result.isError).toBeUndefined();
    } finally {
      await store.close();
    }
  }, 20_000);
});
