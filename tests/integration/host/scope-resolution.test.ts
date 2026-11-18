/**
 * The host's own recursive scope resolution.
 *
 * `main.ts` used to compare the caller's scope reference against the requested
 * one as strings, and the reference it compared was the execution's generation
 * id. A generation id and a scope reference are two namespaces that never
 * intersect, so every delegation that did not name a generation prefix was
 * refused while the check looked like a scope check.
 *
 * The host now resolves both references to stored scopes and intersects the
 * scopes themselves.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ScopeStore } from "../../../src/storage/scopes.js";
import { hostScopeResolution } from "../../../src/host/scope-resolution.js";
import type { CapabilityScope } from "../../../src/tools/scope.js";

const roots: string[] = [];

async function composition(): Promise<{
  store: ExecutionStore;
  scopes: ScopeStore;
  resolution: ReturnType<typeof hostScopeResolution>;
}> {
  const root = await mkdtemp(join(tmpdir(), "ohara-host-scope-"));
  roots.push(root);
  const store = await ExecutionStore.open(root);
  const scopes = new ScopeStore(store);
  return { store, scopes, resolution: hostScopeResolution({ store, scopes }) };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function mainScope(overrides: Partial<CapabilityScope> = {}): CapabilityScope {
  return {
    id: "ohara://scope/main?revision=1",
    principalId: "host-user",
    toolNames: ["rlm", "context", "goal"],
    commandPaths: ["finance/tax/*"],
    resources: [{ id: "memory:notes", actions: ["read", "write"] }],
    mayInvoke: true,
    messageRecipientIds: [],
    presentationRecipientIds: [],
    ...overrides,
  };
}

async function executionWithScope(
  store: ExecutionStore,
  scopes: ScopeStore,
  options: { executionId: string; scopeRef: string; generation?: string },
): Promise<void> {
  store.recordExecution({
    id: options.executionId,
    rootRunId: options.executionId,
    role: "main",
    activeGeneration: options.generation ?? "1",
    state: "running",
    revision: 1,
  });
  store.recordGeneration({
    executionId: options.executionId,
    generation: options.generation ?? "1",
    sessionId: `session-${options.executionId}`,
    scopeRef: options.scopeRef,
    configurationRef: "ohara://configuration/runtime?revision=1",
    readPolicies: [],
    state: "running",
  });
  scopes.publish(options.scopeRef, { ...mainScope(), id: options.scopeRef });
}

describe("hostScopeResolution", () => {
  it("resolves the caller's scope from its execution identity, not from its generation", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });

    expect(resolution.callerScopeOf("execution-1")).toBe("ohara://scope/main?revision=1");
  });

  it("resolves the scope of the caller's active generation rather than an older one", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
      generation: "1",
    });
    store.recordGeneration({
      executionId: "execution-1",
      generation: "2",
      sessionId: "session-2",
      scopeRef: "ohara://scope/narrowed?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      readPolicies: [],
      state: "running",
    });
    scopes.publish("ohara://scope/narrowed?revision=1", {
      ...mainScope(),
      id: "ohara://scope/narrowed?revision=1",
      toolNames: ["rlm"],
    });
    store.recordExecution({
      id: "execution-1",
      rootRunId: "execution-1",
      role: "main",
      activeGeneration: "2",
      state: "running",
      revision: 2,
    });

    expect(resolution.callerScopeOf("execution-1")).toBe("ohara://scope/narrowed?revision=1");
  });

  it("intersects two stored scopes instead of comparing their references as strings", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });
    scopes.publish("ohara://scope/child?revision=1", {
      ...mainScope(),
      id: "ohara://scope/child?revision=1",
      toolNames: ["rlm"],
    });

    const narrowed = resolution.intersectScope("ohara://scope/main?revision=1", "ohara://scope/child?revision=1");

    // The child's own reference is returned, and it names a narrower scope: the
    // two references share no prefix, which is what the old string check read as
    // a delegation that widens.
    expect(narrowed).toBe("ohara://scope/child?revision=1");
    expect(scopes.require(narrowed).toolNames).toEqual(["rlm"]);
  });

  it("refuses a requested scope that widens the caller's", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/narrowed?revision=1",
    });
    scopes.publish("ohara://scope/narrowed?revision=1", {
      ...mainScope(),
      id: "ohara://scope/narrowed?revision=1",
      toolNames: ["rlm"],
    });
    // The wider scope is published, so the refusal comes from the intersection
    // rather than from the reference being unknown.
    scopes.publish("ohara://scope/main?revision=1", mainScope());

    expect(() => resolution.intersectScope("ohara://scope/narrowed?revision=1", "ohara://scope/main?revision=1")).toThrow(
      /cannot add/,
    );
  });

  it("refuses a requested scope the host never published", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });

    expect(() => resolution.intersectScope("ohara://scope/main?revision=1", "ohara://scope/invented?revision=1")).toThrow(
      /not a published scope/,
    );
  });

  it("refuses a caller whose scope reference resolves to nothing", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });
    await rm(join(store.root, "noop.txt"), { force: true });
    scopes.publish("ohara://scope/main?revision=1", mainScope());

    expect(resolution.callerScopeOf("no-such-execution")).toBeUndefined();
  });
});

/**
 * `docs/tool-execution.md` §Capability enforcement: "Scope controls both Pi
 * model-side tools and permitted resource operations."
 *
 * The host's registry answered `true` for every tool name, so `toolNames` was a
 * declaration nothing consulted and a narrowed child still reached every tool.
 * The authority now reads the session's own scope.
 */
describe("the tool authority the host composes", () => {
  /** The authority `main.ts` builds, over the same scope resolution. */
  function authorityOf(scopes: ScopeStore, resolution: ReturnType<typeof hostScopeResolution>) {
    return (scope: { executionId: string }) => ({
      permits: (toolName: string) => {
        const scopeRef = resolution.callerScopeOf(scope.executionId);
        if (scopeRef === undefined) return false;
        try {
          return scopes.require(scopeRef).toolNames.includes(toolName);
        } catch {
          return false;
        }
      },
    });
  }

  it("permits a tool the session's scope names", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });
    scopes.publish("ohara://scope/main?revision=1", mainScope());

    expect(authorityOf(scopes, resolution)({ executionId: "execution-1" }).permits("rlm")).toBe(true);
  });

  it("refuses a tool the session's scope does not name", async () => {
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-1",
      scopeRef: "ohara://scope/main?revision=1",
    });
    scopes.publish("ohara://scope/main?revision=1", mainScope());

    // `presentation` is not in the scope's toolNames, so a session under it
    // cannot reach the tool by asking.
    expect(authorityOf(scopes, resolution)({ executionId: "execution-1" }).permits("presentation")).toBe(false);
  });

  it("refuses every tool for an execution the host never launched", async () => {
    const { scopes, resolution } = await composition();

    // An unknown execution has no scope, and an empty scope authorizes nothing.
    expect(authorityOf(scopes, resolution)({ executionId: "no-such-execution" }).permits("rlm")).toBe(false);
  });

  it("refuses every tool when the scope reference resolves to nothing", async () => {
    const { store, scopes, resolution } = await composition();
    // The generation names a scope the host never published: the reference
    // resolves, but to nothing.
    store.recordExecution({
      id: "execution-1", rootRunId: "execution-1", role: "main",
      activeGeneration: "1", state: "running", revision: 1,
    });
    store.recordGeneration({
      executionId: "execution-1", generation: "1", sessionId: "session-execution-1",
      scopeRef: "ohara://scope/absent?revision=1",
      configurationRef: "ohara://configuration/runtime?revision=1",
      readPolicies: [], state: "running",
    });

    expect(authorityOf(scopes, resolution)({ executionId: "execution-1" }).permits("rlm")).toBe(false);
  });
});

describe("hostScopeResolution for a child that has not opened a session", () => {
  it("answers with the scope its caller was granted", async () => {
    // A child the host creates holds an `executions` row and no `execution_generations`
    // row until its session exists. Resolving to no scope leaves it with no tools, and a
    // session with no tools cannot be opened at all — the child stayed `running` forever
    // while its invocation settled `failed`. A child narrows a scope and never widens one,
    // so what it may do before its own row exists is what its caller was granted.
    const { store, scopes, resolution } = await composition();
    await executionWithScope(store, scopes, {
      executionId: "execution-main",
      scopeRef: "ohara://scope/main?revision=1",
    });
    store.recordExecution({
      id: "execution-child",
      rootRunId: "execution-main",
      role: "child",
      parentId: "execution-main",
      activeGeneration: "1",
      state: "running",
      revision: 1,
    });

    expect(resolution.callerScopeOf("execution-child")).toBe("ohara://scope/main?revision=1");
  });

  it("still answers nothing for a root execution with no generation row", async () => {
    // The fallback is the caller's scope, and a root has no caller. Answering one anyway
    // would grant authority nobody holds, which is the widening the scope rules forbid.
    const { store, resolution } = await composition();
    store.recordExecution({
      id: "execution-orphan",
      rootRunId: "execution-orphan",
      role: "main",
      activeGeneration: "1",
      state: "running",
      revision: 1,
    });

    expect(resolution.callerScopeOf("execution-orphan")).toBeUndefined();
  });
});
