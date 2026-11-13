import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ManagedAccess, PolicyStore } from "../../../src/storage/policies.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-resource-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function store(): Promise<ExecutionStore> {
  return ExecutionStore.open(await root());
}

describe("resource registration", () => {
  it("records a collection and its member with the policies that govern them", async () => {
    const executionStore = await store();

    executionStore.recordResource({
      id: "memory:notes",
      kind: "collection",
      policyRef: "collection-policy",
    });
    executionStore.recordResource({
      id: "memory:notes/doc-1",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });

    expect(executionStore.readResource("memory:notes")).toMatchObject({
      id: "memory:notes",
      kind: "collection",
      policyRef: "collection-policy",
    });
    expect(executionStore.readResource("memory:notes/doc-1")).toMatchObject({
      id: "memory:notes/doc-1",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });

    await executionStore.close();
  });

  it("rejects a member whose parent is not a registered collection", async () => {
    const executionStore = await store();

    expect(() =>
      executionStore.recordResource({
        id: "memory:notes/doc-1",
        kind: "member",
        parentId: "memory:missing",
        policyRef: "member-policy",
      }),
    ).toThrow(/parent/);

    await executionStore.close();
  });

  it("rejects a member with no parent at all", async () => {
    const executionStore = await store();

    expect(() =>
      executionStore.recordResource({ id: "memory:notes/doc-1", kind: "member", policyRef: "member-policy" }),
    ).toThrow(/parent/);

    await executionStore.close();
  });

  it("lists the members of a collection", async () => {
    const executionStore = await store();
    executionStore.recordResource({ id: "memory:notes", kind: "collection", policyRef: "collection-policy" });
    executionStore.recordResource({
      id: "memory:notes/doc-1",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });
    executionStore.recordResource({
      id: "memory:notes/doc-2",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });

    expect(executionStore.readMembers("memory:notes", () => true).map((row) => row.id)).toEqual([
      "memory:notes/doc-1",
      "memory:notes/doc-2",
    ]);

    await executionStore.close();
  });
});

describe("ManagedAccess over stored resources", () => {
  async function seeded(): Promise<{ access: ManagedAccess; store: ExecutionStore }> {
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
    executionStore.recordResource({ id: "memory:notes", kind: "collection", policyRef: "collection-policy" });
    executionStore.recordResource({
      id: "memory:notes/doc-1",
      kind: "member",
      parentId: "memory:notes",
      policyRef: "member-policy",
    });
    return { access: new ManagedAccess(policies, executionStore), store: executionStore };
  }

  it("resolves the collection and member policies from the stored resource", async () => {
    const { access, store: executionStore } = await seeded();

    expect(
      access.authorizesStored("memory:notes/doc-1", "user-1", "read", [
        { resourceId: "memory:notes/doc-1", actions: ["read"] },
      ]),
    ).toBe(true);

    await executionStore.close();
  });

  it("denies an unregistered member rather than treating it as unrestricted", async () => {
    const { access, store: executionStore } = await seeded();

    expect(access.authorizesStored("memory:notes/doc-9", "user-1", "read", [])).toBe(false);

    await executionStore.close();
  });

  it("denies when the scope does not carry the action even though both policies grant it", async () => {
    const { access, store: executionStore } = await seeded();

    expect(access.authorizesStored("memory:notes/doc-1", "user-1", "read", [])).toBe(false);

    await executionStore.close();
  });
});
