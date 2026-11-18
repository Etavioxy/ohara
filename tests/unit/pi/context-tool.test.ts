import { describe, expect, it } from "vitest";
import { contextTool } from "../../../src/pi/context-tool.js";
import { ContextTool } from "../../../src/rlm/context-tool.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";

/**
 * `docs/rlm-runtime.md` §Model Input: "`open` accepts only concrete content
 * references of kind `material`, `probe`, `report`, `memory_revision` or
 * `session_entry`, and returns a handle plus format/size metadata. `inspect`
 * accepts a handle, either byte range or literal match terms, and a positive
 * maximum result size." "Oversized output reports truncation and a continuation
 * handle rather than silently dropping evidence."
 */

const context: ApplicationToolContext = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
};

function tool(options: { readable?: string[]; content?: string } = {}) {
  const readable = new Set(options.readable ?? ["ohara://material/notes?revision=1"]);
  const content = options.content ?? "the route is guarded at the second gate";
  const inner = new ContextTool({
    readMaterial: (reference) => (readable.has(reference) ? { content, format: "text/plain" } : undefined),
    authorize: (reference) => readable.has(reference),
    compute: async ({ read, handleIds }) => ({
      output: handleIds.map((handleId) => read(handleId)).join(""),
      outputRef: "ohara://context/computed?revision=1",
    }),
    invoke: async () => ({ unresolved: [] }),
  });
  return { inner, tool: contextTool({ context: inner }) };
}

describe("contextTool", () => {
  it("opens a concrete material reference and returns its metadata", async () => {
    const { tool: subject } = tool();

    const result = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({ reference: "ohara://material/notes?revision=1", format: "text/plain" });
  });

  it("refuses a reference the caller may not read", async () => {
    const { tool: subject } = tool({ readable: [] });

    const result = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/restricted?revision=1",
    } as never);

    expect(result.isError).toBe(true);
    // The refusal names the rule, never the material it refused to read.
    expect(result.content).not.toContain("guarded");
  });

  it("refuses a reference kind the tool does not open", async () => {
    const { tool: subject } = tool();

    const result = await subject.execute(context, {
      operation: "open",
      reference: "ohara://checkpoint/checkpoint-1?revision=1",
    } as never);

    // A checkpoint is not retained material; opening it would hand the model a
    // record the contract does not list.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("concrete content references");
  });

  it("inspects a byte range without returning the whole source", async () => {
    const { tool: subject } = tool();
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "inspect", handleId, maxBytes: 64, range: { start: 0, end: 3 },
    } as never);

    expect((result.details as { text: string }).text).toBe("the");
  });

  it("reports where the terms are without returning the text", async () => {
    const { tool: subject } = tool();
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "inspect", handleId, maxBytes: 64, terms: ["gate"],
    } as never);

    // Asking where something is, is not a way to read the whole source.
    expect((result.details as { text: string }).text).toBe("");
    expect((result.details as { matches: unknown[] }).matches).toHaveLength(1);
  });

  it("refuses an inspection that states no maximum result size", async () => {
    const { tool: subject } = tool({ content: "x".repeat(500) });
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "inspect",
      handleId,
      range: { start: 0, end: 500 },
    } as never);

    // `docs/rlm-runtime.md` §Model Input: "`inspect` accepts a handle, either
    // byte range or literal match terms, and a positive maximum result size."
    // The size is the caller's to state, so the tool does not fill in its own.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("maximum result size");
  });

  it("bounds an inspection to the size the caller stated", async () => {
    const { tool: subject } = tool({ content: "x".repeat(500) });
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "inspect",
      handleId,
      maxBytes: 8,
      range: { start: 0, end: 500 },
    } as never);

    expect((result.details as { text: string }).text.length).toBe(8);
    expect((result.details as { truncated: boolean }).truncated).toBe(true);
  });

  it("continues a truncated inspection through the handle it issued", async () => {
    const { tool: subject } = tool({ content: "x".repeat(500) });
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;
    const inspected = await subject.execute(context, {
      operation: "inspect",
      handleId,
      maxBytes: 8,
      range: { start: 0, end: 500 },
    } as never);
    const continuationHandle = (inspected.details as { continuationHandle: string }).continuationHandle;

    // `docs/rlm-runtime.md` §Model Input: "Oversized output reports truncation
    // and a continuation handle rather than silently dropping evidence." The
    // continuation handle is a handle, so `inspect` reads it directly.
    const result = await subject.execute(context, {
      operation: "inspect", handleId: continuationHandle, maxBytes: 8, range: { start: 0, end: 8 },
    } as never);

    expect(result.isError).toBeUndefined();
    expect((result.details as { text: string }).text).toBe("xxxxxxxx");
  });

  it("refuses a continuation handle it never issued", async () => {
    const { tool: subject } = tool();

    const result = await subject.execute(context, {
      operation: "inspect", handleId: "invented", maxBytes: 8,
    } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("unknown context handle");
  });

  it("refuses a computation with no output ceiling", async () => {
    const { tool: subject } = tool();
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "compute",
      handleIds: [handleId],
      program: "return inputs[0]",
    } as never);

    // The tool does not invent a ceiling the caller never chose.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("output ceiling");
  });

  it("forwards no field the tool does not declare", async () => {
    const { tool: subject } = tool();
    const opened = await subject.execute(context, {
      operation: "open",
      reference: "ohara://material/notes?revision=1",
    } as never);
    const handleId = (opened.details as { handleId: string }).handleId;

    const result = await subject.execute(context, {
      operation: "compute",
      handleIds: [handleId],
      program: "return 1",
      maxOutputBytes: 64,
      // `docs/rlm-runtime.md` §Model Input: "The computation interface accepts
      // context reads and recursive calls, not Memory mutation or general
      // command execution." The tool rebuilds the request from its declared
      // fields, so a model cannot smuggle either one through an undeclared
      // argument.
      allowShell: true,
      mutateMemory: true,
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({ outputRef: "ohara://context/computed?revision=1" });
  });

  it("refuses an operation it does not declare", async () => {
    const { tool: subject } = tool();

    const result = await subject.execute(context, { operation: "delete" } as never);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("delete");
  });
});
