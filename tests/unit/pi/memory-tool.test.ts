import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { buildMemoryServices, type MemoryServices } from "../../../src/memory/services.js";
import { memoryTool } from "../../../src/pi/memory-tool.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";

/**
 * `docs/memory.md` §Access Interface: "The `memory` tool exposes `read`,
 * `change`, `links`, `subscribe` and `unsubscribe`, with operation-tagged
 * payloads. The authenticated identity and scope are supplied by the host."
 */

const directories: string[] = [];

// `docs/testing/AGENTS.md` §Fixtures own their resources: each Git repository
// this fixture creates is removed after its test, on every exit path.
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function services(): MemoryServices {
  const dir = mkdtempSync(join(tmpdir(), "ohara-memory-tool-"));
  directories.push(dir);
  return buildMemoryServices({ repositoryDirectory: dir, authorize: () => true });
}

function tool(memory: MemoryServices) {
  return memoryTool({
    memoryOf: () => memory,
    authorizeDocument: () => true,
  });
}

const context: ApplicationToolContext = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
} as never;

describe("memoryTool", () => {
  it("reads a document the caller may read", async () => {
    const memory = services();
    await memory.store.change({
      requestId: "change-1",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "record it",
    });

    const result = await tool(memory).execute(context, {
      operation: "read",
      documentId: "doc-1",
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("prefers trains");
  });

  it("changes a document through the tool", async () => {
    const memory = services();

    const result = await tool(memory).execute(context, {
      operation: "change",
      expectedRepositoryRevision: "0",
      edits: [{ documentId: "doc-1", markdown: "# Travel\n\nprefers trains" }],
      rationale: "record it",
    } as never);

    expect(result.isError).toBeUndefined();
    const read = await memory.store.read({ documentId: "doc-1" });
    expect(read.markdown).toContain("prefers trains");
  });

  it("lists the links a document carries", async () => {
    const memory = services();
    await memory.store.change({
      requestId: "change-1",
      expectedRepositoryRevision: "0",
      edits: [
        // A link pinned to a revision: that revision is what the target must be
        // authorized at.
        { documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b?revision=pinned)" },
        { documentId: "doc-b", markdown: "# B" },
      ],
      rationale: "link them",
    });

    const result = await tool(memory).execute(context, {
      operation: "links",
      documentId: "doc-a",
      direction: "outgoing",
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("doc-b");
  });

  it("subscribes the caller's execution and unsubscribes it", async () => {
    const memory = services();

    const subscribed = await tool(memory).execute(context, {
      operation: "subscribe",
      documentIds: ["doc-1"],
    } as never);
    expect(subscribed.isError).toBeUndefined();
    expect(subscribed.content).toMatch(/subscription/);

    const details = JSON.parse(subscribed.content) as { subscriptionId: string };
    const unsubscribed = await tool(memory).execute(context, {
      operation: "unsubscribe",
      subscriptionId: details.subscriptionId,
    } as never);

    expect(unsubscribed.isError).toBeUndefined();
  });

  it("refuses an operation the tool does not declare", async () => {
    const result = await tool(services()).execute(context, {
      operation: "purge",
    } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("does not declare the operation");
  });
});

describe("memoryTool link authorization", () => {
  it("asks the gate for each link target's own revision", async () => {
    // `docs/memory.md` §Documents and links: "Queries authorize the source and
    // target before exposing link metadata or counts." A callback that receives
    // only the target id cannot check the policy that governed the revision the
    // link names, so the tool must pass the revision through.
    const memory = services();
    await memory.store.change({
      requestId: "request-1",
      expectedRepositoryRevision: "0",
      edits: [
        // A link pinned to a revision: that revision is what the target must be
        // authorized at.
        { documentId: "doc-a", markdown: "# A\n\nsee [B](ohara://memory_revision/doc-b?revision=pinned)" },
        { documentId: "doc-b", markdown: "# B" },
      ],
      rationale: "seed",
    });
    const seen: (string | undefined)[] = [];
    const gated = memoryTool({
      memoryOf: () => memory,
      authorizeDocument: (_context, documentId, _action, revision) => {
        seen.push(revision);
        return true;
      },
    });

    await gated.execute(context, { operation: "links", documentId: "doc-a", direction: "outgoing" } as never);

    // The target's revision reached the gate rather than being dropped.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((revision) => revision !== undefined)).toBe(true);
  });
});
