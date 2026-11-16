import { describe, expect, it } from "vitest";
import { ContextTool, ContextError } from "../../../src/rlm/context-tool.js";

const materials = new Map<string, { content: string; format: string }>([
  ["ohara://material/doc-1?revision=1", { content: "0123456789abcdef", format: "text/plain" }],
  ["ohara://material/doc-2?revision=1", { content: "the visa route requires a sponsor", format: "text/plain" }],
]);

function tool(): ContextTool {
  return new ContextTool({
    readMaterial: (ref) => materials.get(ref),
    authorize: () => true,
    compute: async ({ program, inputs }) => ({ output: `${program}:${inputs.length}`, outputRef: "ohara://context/out?revision=1" }),
  });
}

describe("ContextTool", () => {
  it("opens a concrete material reference and returns a handle with metadata", () => {
    const context = tool();

    const handle = context.open("ohara://material/doc-1?revision=1");

    expect(handle.format).toBe("text/plain");
    expect(handle.size).toBe(16);
    expect(handle.handleId).toBeDefined();
  });

  it("rejects a reference that is not a concrete content reference", () => {
    const context = tool();

    expect(() => context.open("ohara://execution/execution-1?revision=1")).toThrow(ContextError);
  });

  it("rechecks access on use", () => {
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => false,
      compute: async () => ({ output: "", outputRef: "r" }),
    });

    expect(() => context.open("ohara://material/doc-1?revision=1")).toThrow(/access/);
  });

  it("inspects a byte range without injecting the whole source", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1");

    const inspected = context.inspect({ handleId: handle.handleId, range: { start: 2, end: 6 } });

    expect(inspected.text).toBe("2345");
    expect(inspected.text).not.toContain("abcdef");
  });

  it("returns match offsets that refer to original bytes", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-2?revision=1");

    const inspected = context.inspect({ handleId: handle.handleId, terms: ["visa"] });

    expect(inspected.matches[0]?.offset).toBe(4);
  });

  it("rejects a byte range that is not UTF-8 aligned", () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "签证", format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "", outputRef: "r" }),
    });
    const handle = context.open("ohara://material/doc-3?revision=1");

    expect(() => context.inspect({ handleId: handle.handleId, range: { start: 1, end: 4 } })).toThrow(/aligned/);
  });

  it("rejects a non-positive maximum result size", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1");

    expect(() => context.inspect({ handleId: handle.handleId, range: { start: 0, end: 4 }, maxBytes: 0 })).toThrow(
      ContextError,
    );
  });

  it("computes over authorized material and returns a bounded result with provenance", async () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1");

    const result = await context.compute({ handleIds: [handle.handleId], program: "count", maxOutputBytes: 1024 });

    expect(result.outputRef).toBe("ohara://context/out?revision=1");
    expect(result.provenance).toEqual([handle.reference]);
  });

  it("reports truncation and a continuation handle rather than dropping evidence", async () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "x".repeat(100), format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "y".repeat(200), outputRef: "ohara://context/big?revision=1" }),
    });
    const handle = context.open("ohara://material/doc-4?revision=1");

    const result = await context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 10 });

    expect(result.truncated).toBe(true);
    expect(result.continuationHandle).toBeDefined();
  });

  it("lets the continuation handle be opened", async () => {
    // A handle the caller cannot use is a dead end: it reports where the rest is
    // and then refuses to reach it.
    const context = new ContextTool({
      readMaterial: () => ({ content: "x".repeat(100), format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "y".repeat(200), outputRef: "ohara://context/big?revision=1" }),
    });
    const handle = context.open("ohara://material/doc-4?revision=1");
    const result = await context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 10 });

    const continuation = context.openContinuation(result.continuationHandle!);
    const rest = context.inspect({ handleId: continuation.handleId, range: { start: 10, end: 20 } });

    expect(continuation.size).toBe(190);
    expect(rest.text).toBe("y".repeat(10));
  });

  it("refuses a continuation handle that was never issued", () => {
    const context = tool();

    expect(() => context.openContinuation("not-a-handle")).toThrow(/unknown continuation/);
  });

  it("does not return the whole source when only terms were asked for", () => {
    // `terms` asks where something is, not for the material. Returning the
    // material anyway makes a match query a way to read a source whose size the
    // caller never had to reason about.
    const context = tool();
    const handle = context.open("ohara://material/doc-2?revision=1");

    const inspected = context.inspect({ handleId: handle.handleId, terms: ["visa"] });

    expect(inspected.text).toBe("");
    expect(inspected.matches.length).toBe(1);
  });

  it("bounds the matches it returns when no maximum size was given", () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "a".repeat(5_000), format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "", outputRef: "r" }),
    });
    const handle = context.open("ohara://material/big?revision=1");

    const inspected = context.inspect({ handleId: handle.handleId, terms: ["a"] });

    // An unbounded match set is the same defect as an unbounded body: the caller
    // asked where something is and received the whole source's worth of results.
    expect(inspected.truncated).toBe(true);
    expect(Buffer.byteLength(inspected.text, "utf8")).toBeLessThanOrEqual(64);
  });

  it("rejects a computation that would need Memory mutation or general command execution", async () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1");

    await expect(
      context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 10, allowShell: true } as never),
    ).rejects.toThrow(/command execution/);
  });
});
