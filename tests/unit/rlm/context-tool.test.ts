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
    compute: async ({ program, read, handleIds }) => ({
      output: `${program}:${handleIds.length}`,
      outputRef: "ohara://context/out?revision=1",
    }),
    invoke: async () => ({ unresolved: [] }),
  });
}

describe("ContextTool", () => {
  it("opens a concrete material reference and returns a handle with metadata", () => {
    const context = tool();

    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    expect(handle.format).toBe("text/plain");
    expect(handle.size).toBe(16);
    expect(handle.handleId).toBeDefined();
  });

  it("rejects a reference that is not a concrete content reference", () => {
    const context = tool();

    expect(() => context.open("ohara://execution/execution-1?revision=1", "execution-1")).toThrow(
      expect.objectContaining({ code: "invalid_request" }),
    );
  });

  it("rechecks access on use", () => {
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => false,
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });

    expect(() => context.open("ohara://material/doc-1?revision=1", "execution-1")).toThrow(/access/);
  });

  it("rechecks access on every use", () => {
    // `docs/rlm-runtime.md` §Model Input: "A context handle resolves an immutable
    // material revision, format and size, with access rechecked on use."
    const permitted = new Set(["execution-1"]);
    const checked: string[] = [];
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: (_ref, callerExecutionId) => {
        checked.push(callerExecutionId);
        return permitted.has(callerExecutionId);
      },
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    // The caller's access is withdrawn while the handle is still held.
    permitted.delete("execution-1");

    // `docs/testing/AGENTS.md` §Failure is a result: the check asserts the code
    // and what did not happen, not just that something threw.
    expect(() =>
      context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", maxBytes: 8 }),
    ).toThrow(expect.objectContaining({ code: "access_denied" }));
    expect(checked).toEqual(["execution-1", "execution-1"]);
  });

  it("refuses a handle passed to an execution that may not read it", () => {
    // `docs/tool-execution.md` §Capability enforcement: "Host checks run at tool
    // invocation and application resource access." The check is against the
    // execution asking now: a handle passed to another execution would otherwise
    // be read under the opener's authority.
    const permitted = new Set(["execution-1"]);
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: (_ref, callerExecutionId) => permitted.has(callerExecutionId),
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    expect(() =>
      context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-2", maxBytes: 8 }),
    ).toThrow(expect.objectContaining({ code: "access_denied" }));
  });

  it("refuses a computation over a handle the computing execution may not read", async () => {
    // `docs/tool-execution.md` §Capability enforcement: "Host checks run at tool
    // invocation and application resource access." The preflight is against the
    // execution running the computation, so a handle shared to another execution
    // does not pass it under the opener's rights.
    const permitted = new Set(["execution-1"]);
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: (_ref, callerExecutionId) => permitted.has(callerExecutionId),
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await expect(
      context.compute({
        handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-2", computationId: "call-1",
      }),
    ).rejects.toMatchObject({ code: "access_denied" });
  });

  it("refuses a continuation passed to an execution that may not read it", async () => {
    // A continuation is materialized only after the asking execution is
    // authorized, so a continuation passed to another execution is refused
    // before its content is read rather than after.
    const permitted = new Set(["execution-1"]);
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: (_ref, callerExecutionId) => permitted.has(callerExecutionId),
      compute: async () => ({ output: "y".repeat(200), outputRef: "ohara://context/big?revision=1" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");
    const computed = await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 10, callerExecutionId: "execution-1", computationId: "call-1",
    });

    expect(() =>
      context.openContinuation(computed.continuationHandle!, "execution-2"),
    ).toThrow(expect.objectContaining({ code: "access_denied" }));
  });

  it("inspects a byte range without injecting the whole source", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    const inspected = context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", range: { start: 2, end: 6 } });

    expect(inspected.text).toBe("2345");
    expect(inspected.text).not.toContain("abcdef");
  });

  it("returns match offsets that refer to original bytes", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-2?revision=1", "execution-1");

    const inspected = context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", terms: ["visa"] });

    expect(inspected.matches[0]?.offset).toBe(4);
  });

  it("rejects a byte range that is not UTF-8 aligned", () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "签证", format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-3?revision=1", "execution-1");

    expect(() => context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", range: { start: 1, end: 4 } })).toThrow(/aligned/);
  });

  it("rejects a non-positive maximum result size", () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    expect(() => context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", range: { start: 0, end: 4 }, maxBytes: 0 })).toThrow(
      expect.objectContaining({ code: "invalid_request" }),
    );
  });

  it("computes over authorized material and returns a bounded result with provenance", async () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    const result = await context.compute({
      handleIds: [handle.handleId], program: "count", maxOutputBytes: 1024, callerExecutionId: "execution-1", computationId: "call-1",
    });

    expect(result.outputRef).toBe("ohara://context/out?revision=1");
    expect(result.provenance).toEqual([handle.reference]);
  });

  it("reports truncation and a continuation handle rather than dropping evidence", async () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "x".repeat(100), format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "y".repeat(200), outputRef: "ohara://context/big?revision=1" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-4?revision=1", "execution-1");

    const result = await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 10, callerExecutionId: "execution-1", computationId: "call-1",
    });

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
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-4?revision=1", "execution-1");
    const result = await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 10, callerExecutionId: "execution-1", computationId: "call-1",
    });

    const continuation = context.openContinuation(result.continuationHandle!, "execution-1");
    const rest = context.inspect({ handleId: continuation.handleId, callerExecutionId: "execution-1", range: { start: 10, end: 20 } });

    expect(continuation.size).toBe(190);
    expect(rest.text).toBe("y".repeat(10));
  });

  it("refuses a continuation handle that was never issued", () => {
    const context = tool();

    expect(() => context.openContinuation("not-a-handle", "execution-1")).toThrow(/unknown continuation/);
  });

  it("does not return the whole source when only terms were asked for", () => {
    // `terms` asks where something is, not for the material. Returning the
    // material anyway makes a match query a way to read a source whose size the
    // caller never had to reason about.
    const context = tool();
    const handle = context.open("ohara://material/doc-2?revision=1", "execution-1");

    const inspected = context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", terms: ["visa"] });

    expect(inspected.text).toBe("");
    expect(inspected.matches.length).toBe(1);
  });

  it("bounds the matches it returns when no maximum size was given", () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "a".repeat(5_000), format: "text/plain" }),
      authorize: () => true,
      compute: async () => ({ output: "", outputRef: "r" }),
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/big?revision=1", "execution-1");

    const inspected = context.inspect({ handleId: handle.handleId, callerExecutionId: "execution-1", terms: ["a"] });

    // An unbounded match set is the same defect as an unbounded body: the caller
    // asked where something is and received the whole source's worth of results.
    expect(inspected.truncated).toBe(true);
    expect(Buffer.byteLength(inspected.text, "utf8")).toBeLessThanOrEqual(64);
  });

  it("rejects a computation that would need Memory mutation or general command execution", async () => {
    const context = tool();
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await expect(
      context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 10, allowShell: true } as never),
    ).rejects.toThrow(/command execution/);
  });
});

/**
 * `docs/rlm-runtime.md` §Model Input: "Computation delegates to an execution
 * capability satisfying [tool-execution], with immutable inputs and explicit
 * `context.read(handle, range)` / `rlm.invoke(request)` callbacks."
 *
 * The capability receives callbacks rather than a pre-loaded copy: a program
 * handed every input at once has already read more than the range it asked for,
 * and there is nothing left for the host to enforce.
 */
describe("the computation bridge", () => {
  function bridge(reads: string[]) {
    return new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ handleIds, read }) => {
        for (const handleId of handleIds) reads.push(read(handleId, { start: 0, end: 4 }));
        return { output: "done", outputRef: "ohara://context/out?revision=1" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
  }

  it("reads through the callback rather than receiving the whole material", async () => {
    const reads: string[] = [];
    const context = bridge(reads);
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1" });

    // The range the program asked for, not the whole 16-byte source.
    expect(reads).toEqual(["0123"]);
  });

  it("refuses a read of a handle the computation was not given", async () => {
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ read }) => {
        read("some-other-handle");
        return { output: "", outputRef: "r" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await expect(
      context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1" }),
    ).rejects.toThrow(/did not name the handle/);
  });

  it("rechecks access on every read, not only before the program starts", async () => {
    let permitted = true;
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => permitted,
      compute: async ({ read, handleIds }) => {
        // Access is withdrawn while the program runs.
        permitted = false;
        read(handleIds[0]!);
        return { output: "", outputRef: "r" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await expect(
      context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1" }),
    ).rejects.toMatchObject({ code: "access_denied" });
  });

  it("refuses a byte range that is not UTF-8 aligned", async () => {
    const context = new ContextTool({
      readMaterial: () => ({ content: "é", format: "text/plain" }),
      authorize: () => true,
      compute: async ({ read, handleIds }) => {
        read(handleIds[0]!, { start: 0, end: 1 });
        return { output: "", outputRef: "r" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    // `é` is two bytes; cutting at 1 lands mid-character.
    await expect(
      context.compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1" }),
    ).rejects.toThrow(/not UTF-8 aligned/);
  });

  it("passes the output ceiling to the computation", async () => {
    // `docs/rlm-runtime.md` §Model Input: "The executor must support cancellation
    // and configured resource/output ceilings, or reject the computation when it
    // cannot enforce the requested scope." A ceiling applied only after the
    // executor returns bounds the text the host forwards, not the output the
    // executor produced or held.
    let received: number | undefined;
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ maxOutputBytes }) => {
        received = maxOutputBytes;
        return { output: "", outputRef: "r" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1",
    });

    expect(received).toBe(64);
  });

  it("passes the call's cancellation signal to the computation", async () => {
    // `docs/rlm-runtime.md` §Model Input: "The executor must support cancellation
    // and configured resource/output ceilings." A capability that received no
    // signal could not stop work the caller had already abandoned.
    let received: AbortSignal | undefined;
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ signal }) => {
        received = signal;
        return { output: "", outputRef: "r" };
      },
      invoke: async () => ({ unresolved: [] }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");
    const controller = new AbortController();

    await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 64,
      callerExecutionId: "execution-1", computationId: "call-1", signal: controller.signal,
    });

    expect(received).toBe(controller.signal);
  });

  it("runs a pure transformation on a host with no bridge", async () => {
    // `docs/rlm-runtime.md` §Invocation Interface: "Pure context transformation
    // can run through `context.compute` without inventing an inquiry or Probe."
    // Requiring the bridge up front would refuse work that never reaches for it.
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ read, handleIds }) => ({
        output: read(handleIds[0]!),
        outputRef: "r",
      }),
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    const result = await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1",
    });

    expect(result.output).toBe("0123456789abcdef");
  });

  it("refuses a recursive call when the host has no bridge", async () => {
    let programRan = false;
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ invoke }) => {
        programRan = true;
        await invoke({ task: "investigate", requestedScopeRef: "scope-child", callKey: "call-1" });
        return { output: "", outputRef: "r" };
      },
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    // The refusal names the missing capability rather than failing the whole
    // computation before it starts. The failure is a result: its code says
    // which rule refused, and the state it leaves is a computation that ran
    // and was refused at the child call, not one refused wholesale.
    const error = await context
      .compute({ handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1" })
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ContextError);
    expect((error as ContextError).code).toBe("invalid_request");
    expect((error as ContextError).message).toMatch(/no recursive-call bridge/);
    expect(programRan).toBe(true);
  });

  it("reaches a child through the bridge with the caller and call key the request named", async () => {
    const calls: { callerExecutionId: string; task: string; requestedScopeRef: string; callKey: string }[] = [];
    const context = new ContextTool({
      readMaterial: (ref) => materials.get(ref),
      authorize: () => true,
      compute: async ({ invoke }) => {
        const result = await invoke({ task: "investigate", requestedScopeRef: "scope-child", callKey: "call-1" });
        return { output: result.reportRef ?? "no report", outputRef: "r" };
      },
      invoke: async (request) => {
        calls.push(request);
        return { reportRef: "ohara://report/child?revision=1", unresolved: [] };
      },
    });
    const handle = context.open("ohara://material/doc-1?revision=1", "execution-1");

    const result = await context.compute({
      handleIds: [handle.handleId], program: "p", maxOutputBytes: 64, callerExecutionId: "execution-1", computationId: "call-1",
    });

    // The child belongs to the caller the request named, not to whoever
    // constructed the tool: one ContextTool serves every session. The call key
    // travels with it, because `docs/rlm-runtime.md` §Model Input derives replay
    // idempotency from it.
    expect(calls).toEqual([
      { callerExecutionId: "execution-1", computationId: "call-1", task: "investigate", requestedScopeRef: "scope-child", callKey: "call-1" },
    ]);
    expect(result.output).toBe("ohara://report/child?revision=1");
  });
});
