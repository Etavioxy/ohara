import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildMemoryServices } from "../../../src/memory/services.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-memory-services-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("buildMemoryServices", () => {
  it("builds a store, a link index and a subscription set over one repository", async () => {
    const services = buildMemoryServices({
      repositoryDirectory: await root(),
      authorize: () => true,
    });

    expect(services.store).toBeDefined();
    expect(services.links).toBeDefined();
    expect(services.subscriptions).toBeDefined();
  });

  it("reads back a document the store published", async () => {
    const services = buildMemoryServices({
      repositoryDirectory: await root(),
      authorize: () => true,
    });

    await services.store.change({
      requestId: "change-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers flights" }],
      rationale: "record the preference",
    });

    const read = await services.store.read({ documentId: "doc-1" });

    expect(read.available).toBe(true);
    expect(read.markdown).toContain("prefers flights");
  });

  it("resolves a link through the same store the change went through", async () => {
    const services = buildMemoryServices({
      repositoryDirectory: await root(),
      authorize: () => true,
    });

    await services.store.change({
      requestId: "change-1",
      expectedRepositoryRevision: "0",
      edits: [
        { documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b)" },
        { documentId: "doc-b", markdown: "# B" },
      ],
      rationale: "link them",
    });

    // The link index reads the store it was built with, so a document written
    // through the store is navigable through the index.
    const navigation = await services.links.navigate("doc-a", "doc-b");

    expect(navigation.available).toBe(true);
  });

  it("delivers a change to a subscription over the same store", async () => {
    const services = buildMemoryServices({
      repositoryDirectory: await root(),
      authorize: () => true,
      // A batch is judged as the subscriber execution; this fixture's gate allows
      // everything, so the execution reads what the store allows.
      subscriberAuthority: (_executionId, documentId) => documentId === "doc-1",
    });
    const subscription = services.subscriptions.subscribe({
      executionId: "execution-1",
      documentIds: ["doc-1"],
    });

    await services.store.change({
      requestId: "change-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel" }],
      rationale: "record it",
    });

    const batch = services.subscriptions.deliver(subscription.subscriptionId);

    expect(batch?.changes).toHaveLength(1);
    expect(batch?.changes[0]?.documentId).toBe("doc-1");
  });
});
