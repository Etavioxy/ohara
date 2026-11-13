import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ManagedAccess, PolicyStore } from "../../../src/storage/policies.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-policy-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function store(): Promise<ExecutionStore> {
  return ExecutionStore.open(await root());
}

describe("PolicyStore", () => {
  it("grants a resource action to a principal", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);

    const policy = policies.publish({
      id: "policy-1",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: [],
    });

    expect(policy.revision).toBe("1");
    expect(policies.authorizes("policy-1", "user-1", "memory:notes", "read")).toBe(true);
    await executionStore.close();
  });

  it("denies an action the grant does not name", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({
      id: "policy-1",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: [],
    });

    expect(policies.authorizes("policy-1", "user-1", "memory:notes", "write")).toBe(false);
    await executionStore.close();
  });

  it("requires every inherited policy to authorize access", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({
      id: "policy-base",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: [],
    });
    policies.publish({
      id: "policy-derived",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: ["policy-base"],
    });

    expect(policies.authorizes("policy-derived", "user-1", "memory:notes", "read")).toBe(true);

    policies.publish({
      id: "policy-base",
      grants: [{ principalId: "user-2", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: [],
    });

    expect(policies.authorizes("policy-derived", "user-1", "memory:notes", "read")).toBe(false);
    await executionStore.close();
  });

  it("propagates revocation to derived content by resolving current revisions", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({
      id: "policy-base",
      grants: [{ principalId: "user-1", resourceId: "probe:visa", actions: ["read"] }],
      inheritedRefs: [],
    });
    policies.publish({
      id: "policy-derived",
      grants: [{ principalId: "user-1", resourceId: "probe:visa", actions: ["read"] }],
      inheritedRefs: ["policy-base"],
    });

    policies.publish({ id: "policy-base", grants: [], inheritedRefs: [] });

    expect(policies.authorizes("policy-derived", "user-1", "probe:visa", "read")).toBe(false);
    await executionStore.close();
  });

  it("rejects cyclic inheritance", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({ id: "policy-a", grants: [], inheritedRefs: ["policy-b"] });

    expect(() => policies.publish({ id: "policy-b", grants: [], inheritedRefs: ["policy-a"] })).toThrow(/cyclic/);
    await executionStore.close();
  });

  it("authorizes a diamond inheritance where two siblings share one base", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    const grant = [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read" as const] }];
    policies.publish({ id: "policy-base", grants: grant, inheritedRefs: [] });
    policies.publish({ id: "policy-left", grants: grant, inheritedRefs: ["policy-base"] });
    policies.publish({ id: "policy-right", grants: grant, inheritedRefs: ["policy-base"] });
    policies.publish({
      id: "policy-top",
      grants: grant,
      inheritedRefs: ["policy-left", "policy-right"],
    });

    // Both siblings inherit the same base. That is not a cycle, so the shared
    // base must not be treated as already visited when the second sibling
    // reaches it.
    expect(policies.authorizes("policy-top", "user-1", "memory:notes", "read")).toBe(true);
    await executionStore.close();
  });

  it("increments the revision on every publish", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);

    policies.publish({ id: "policy-1", grants: [], inheritedRefs: [] });
    const second = policies.publish({ id: "policy-1", grants: [], inheritedRefs: [] });

    expect(second.revision).toBe("2");
    await executionStore.close();
  });

  it("keeps historical policy revisions addressable", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({
      id: "policy-1",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read"] }],
      inheritedRefs: [],
    });
    policies.publish({ id: "policy-1", grants: [], inheritedRefs: [] });

    // The historical revision is still readable, and it still carries the grant
    // that applied when the content was published. Without this assertion the
    // test would pass even if `revision()` returned undefined for every
    // historical revision.
    expect(policies.revision("policy-1", "1")?.grants).toEqual([
      { principalId: "user-1", resourceId: "memory:notes", actions: ["read"] },
    ]);
    expect(policies.revision("policy-1", "2")?.grants).toEqual([]);

    // A historical read needs both halves: the revision that applied when the
    // content was published, and current authorization. Revocation wins.
    expect(policies.authorizesRevision("policy-1", "1", "user-1", "memory:notes", "read")).toBe(false);
    expect(policies.authorizesRevision("policy-1", "2", "user-1", "memory:notes", "read")).toBe(false);
    await executionStore.close();
  });

  it("makes denial and unavailability indistinguishable", async () => {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({ id: "policy-1", grants: [], inheritedRefs: [] });

    expect(policies.authorizes("policy-1", "user-1", "memory:notes", "read")).toBe(false);
    expect(policies.authorizes("policy-absent", "user-1", "memory:notes", "read")).toBe(false);
    await executionStore.close();
  });
});

describe("ManagedAccess", () => {
  async function seeded(): Promise<{ policies: PolicyStore; access: ManagedAccess; store: ExecutionStore }> {
    const executionStore = await store();
    const policies = new PolicyStore(executionStore);
    policies.publish({
      id: "collection-policy",
      grants: [{ principalId: "user-1", resourceId: "memory:notes", actions: ["read", "write"] }],
      inheritedRefs: [],
    });
    policies.publish({
      id: "member-policy",
      grants: [{ principalId: "user-1", resourceId: "memory:notes/doc-1", actions: ["read"] }],
      inheritedRefs: [],
    });
    // The registry is what makes the policy references non-negotiable: the
    // caller names a member, and the policies come from the stored resource.
    executionStore.recordResource({ id: "memory:notes", kind: "collection", policyRef: "collection-policy" });
    executionStore.recordResource({
      id: "memory:notes/doc-1",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });
    return { policies, access: new ManagedAccess(policies, executionStore), store: executionStore };
  }

  it("requires both the collection policy and the member policy", async () => {
    const { access, store: executionStore } = await seeded();
    const scope = [{ resourceId: "memory:notes/doc-1", actions: ["read" as const] }];

    expect(access.authorizesStored("memory:notes/doc-1", "user-1", "read", scope)).toBe(true);
    await executionStore.close();
  });

  it("denies when the member policy does not grant the action", async () => {
    const { access, store: executionStore } = await seeded();
    const scope = [{ resourceId: "memory:notes/doc-1", actions: ["write" as const] }];

    expect(access.authorizesStored("memory:notes/doc-1", "user-1", "write", scope)).toBe(false);
    await executionStore.close();
  });

  it("denies when the execution scope does not carry the action", async () => {
    const { access, store: executionStore } = await seeded();

    expect(access.authorizesStored("memory:notes/doc-1", "user-1", "read", [])).toBe(false);
    await executionStore.close();
  });

  it("denies a member that is not registered rather than treating it as unrestricted", async () => {
    const { access, store: executionStore } = await seeded();

    expect(access.authorizesStored("memory:notes/doc-9", "user-1", "read", [])).toBe(false);
    await executionStore.close();
  });

  it("requires collection write authority to create a member", async () => {
    const { access, store: executionStore } = await seeded();

    expect(access.authorizesCreation("memory:notes", "user-1", [{ resourceId: "memory:notes", actions: ["write"] }])).toBe(
      true,
    );
    expect(access.authorizesCreation("memory:notes", "user-1", [{ resourceId: "memory:notes", actions: ["read"] }])).toBe(
      false,
    );
    await executionStore.close();
  });
});
