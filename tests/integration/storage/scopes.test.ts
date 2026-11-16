import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ScopeStore } from "../../../src/storage/scopes.js";
import { resolveScope, ScopeError, type CapabilityScope } from "../../../src/tools/scope.js";

const roots: string[] = [];

async function store(): Promise<ExecutionStore> {
  const root = await mkdtemp(join(tmpdir(), "ohara-scopes-"));
  roots.push(root);
  return ExecutionStore.open(root);
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function scope(overrides: Partial<CapabilityScope> = {}): CapabilityScope {
  return {
    id: "ohara://scope/main?revision=1",
    principalId: "host-user",
    toolNames: ["rlm", "context", "goal", "message"],
    commandPaths: ["finance/tax/*"],
    resources: [{ id: "memory:notes", actions: ["read", "write"] }],
    mayInvoke: true,
    messageRecipientIds: ["agent-2"],
    presentationRecipientIds: [],
    ...overrides,
  };
}

describe("ScopeStore", () => {
  it("resolves a reference to the scope it names", async () => {
    const scopes = new ScopeStore(await store());
    scopes.publish("ohara://scope/main?revision=1", scope());

    expect(scopes.require("ohara://scope/main?revision=1").toolNames).toContain("rlm");
  });

  it("refuses a reference that resolves to nothing rather than defaulting to an empty scope", async () => {
    // An empty scope authorizes nothing, so a caller would see "denied" where the
    // real answer is "the host holds no such scope".
    const scopes = new ScopeStore(await store());

    expect(() => scopes.require("ohara://scope/missing?revision=1")).toThrow(/resolves to nothing/);
  });

  it("replaces a scope published at the same reference", async () => {
    const scopes = new ScopeStore(await store());
    scopes.publish("ohara://scope/main?revision=1", scope());
    scopes.publish("ohara://scope/main?revision=1", scope({ toolNames: ["rlm"] }));

    expect(scopes.require("ohara://scope/main?revision=1").toolNames).toEqual(["rlm"]);
  });
});

describe("a child scope resolved through the store", () => {
  it("narrows the caller's scope and stores the result under its own reference", async () => {
    const scopes = new ScopeStore(await store());
    scopes.publish("ohara://scope/main?revision=1", scope());

    const caller = scopes.require("ohara://scope/main?revision=1");
    const child = resolveScope(caller, { toolNames: ["rlm"], commandPaths: ["finance/tax/e-tax"] });
    scopes.publish("ohara://scope/child?revision=1", child);

    const resolved = scopes.require("ohara://scope/child?revision=1");
    expect(resolved.toolNames).toEqual(["rlm"]);
    expect(resolved.commandPaths).toEqual(["finance/tax/e-tax"]);
    expect(resolved.parentScopeRef).toBe("ohara://scope/main?revision=1");
  });

  it("refuses a delegation that would widen the caller", async () => {
    const scopes = new ScopeStore(await store());
    scopes.publish("ohara://scope/main?revision=1", scope());
    const caller = scopes.require("ohara://scope/main?revision=1");

    expect(() => resolveScope(caller, { toolNames: ["rlm", "presentation"] })).toThrow(ScopeError);
    expect(() => resolveScope(caller, { commandPaths: ["work/design/*"] })).toThrow(ScopeError);
    expect(() => resolveScope(caller, { resources: [{ id: "memory:notes", actions: ["control"] }] })).toThrow(
      ScopeError,
    );
  });

  it("does not let a child widen invocation authority the caller lacks", () => {
    const caller = scope({ mayInvoke: false });

    expect(() => resolveScope(caller, { mayInvoke: true })).toThrow(/invocation authority/);
  });
});
