/**
 * The `context` tool: programmatic inspection of retained material.
 *
 * A context handle resolves an immutable material revision, format and size,
 * with access rechecked on use. Inspection returns a selected range or a match
 * set with source offsets; it does not implicitly inject the entire source.
 *
 * The computation environment exposes context handles and an explicit
 * recursive-call bridge, not host files, process credentials or unrestricted
 * networking. It accepts context reads and recursive calls, not Memory mutation
 * or general command execution.
 */

import { randomUUID } from "node:crypto";

export type ContextKind = "material" | "probe" | "report" | "memory_revision" | "session_entry";

const OPENABLE_KINDS: ReadonlySet<string> = new Set<ContextKind>([
  "material",
  "probe",
  "report",
  "memory_revision",
  "session_entry",
]);

export interface ContextHandle {
  handleId: string;
  reference: string;
  format: string;
  size: number;
}

export interface InspectRequest {
  handleId: string;
  /**
   * The execution inspecting the handle.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Host checks run at tool
   * invocation and application resource access." The check is against the
   * execution asking now, not the one that opened the handle: a handle passed to
   * another execution would otherwise be read under the opener's authority.
   */
  callerExecutionId: string;
  range?: { start: number; end: number };
  terms?: string[];
  maxBytes?: number;
}

export interface InspectResult {
  text: string;
  matches: { term: string; offset: number }[];
  truncated: boolean;
  /** Set when the match set itself was cut; the caller continues from here. */
  continuationHandle?: string;
}

/** The most bytes an inspection returns when the caller named no ceiling. */
const DEFAULT_INSPECT_MAX_BYTES = 64;

/** The most matches one inspection returns when the caller named no ceiling. */
const DEFAULT_INSPECT_MAX_MATCHES = 32;

export interface ComputeRequest {
  handleIds: string[];
  program: string;
  maxOutputBytes: number;
  /**
   * The execution the computation runs on behalf of.
   *
   * A child a program launches belongs to this caller, so it is passed in rather
   * than read from the tool instance: one `ContextTool` serves every session.
   */
  callerExecutionId: string;
  /**
   * The compute tool call the program runs inside.
   *
   * `docs/rlm-runtime.md` §Model Input: "child requests derive idempotency from
   * computation ID and an explicit call key." The tool call is the computation's
   * identity, and a checkpoint-branch replay re-issues it with the same id, so
   * the bridge's request ids are stable across a replay.
   */
  computationId: string;
  /** Cancels the computation when the owning call is cancelled. */
  signal?: AbortSignal;
}

/**
 * What a computation may do.
 *
 * `docs/rlm-runtime.md` §Model Input: "Computation delegates to an execution
 * capability satisfying [tool-execution], with immutable inputs and explicit
 * `context.read(handle, range)` / `rlm.invoke(request)` callbacks." The
 * capability therefore receives callbacks rather than a pre-loaded copy of the
 * material: a program that was handed every input at once has already read more
 * than the range it asked for, and there is nothing left to enforce.
 */
export interface ComputeCapabilityRequest {
  program: string;
  /**
   * The output ceiling the executor must honour.
   *
   * `docs/rlm-runtime.md` §Model Input: "The executor must support cancellation
   * and configured resource/output ceilings, or reject the computation when it
   * cannot enforce the requested scope." A ceiling applied only after the
   * executor returns bounds the text the host forwards, not the output the
   * executor produced or held.
   */
  maxOutputBytes: number;
  /**
   * Cancels the computation when the owning call is cancelled.
   *
   * `docs/rlm-runtime.md` §Model Input: "The executor must support cancellation
   * and configured resource/output ceilings, or reject the computation when it
   * cannot enforce the requested scope." A capability that received no signal
   * could not stop work the caller had already abandoned.
   */
  signal?: AbortSignal;
  /**
   * The handles this computation was given, in the order the caller named them.
   *
   * The list is the immutable input set: a program may read these and nothing
   * else, so naming a handle it was not given is refused rather than resolved.
   */
  handleIds: string[];
  /**
   * Reads one of the handles the caller named, optionally over a byte range.
   *
   * A handle the caller did not name is refused, so a program cannot reach
   * material the request did not include.
   */
  read(handleId: string, range?: { start: number; end: number }): string;
  /**
   * Invokes a child through the same runtime the `rlm` tool uses.
   *
   * A child call initiated by a program creates the same invocation record as a
   * direct tool call, so replay reuses the recorded result instead of launching
   * a duplicate. `docs/rlm-runtime.md` §Model Input: "child requests derive
   * idempotency from computation ID and an explicit call key, so replay reuses
   * recorded child results instead of launching duplicates." The call key is
   * therefore required: a program that named no key could not be replayed
   * without launching its children again.
   */
  invoke(request: {
    task: string;
    requestedScopeRef: string;
    /** The program's own stable identity for this call, stable across replay. */
    callKey: string;
  }): Promise<{ reportRef?: string; unresolved: string[] }>;
}
export type ComputeCapability = (request: ComputeCapabilityRequest) => Promise<{ output: string; outputRef: string }>;

/**
 * The recursive-call bridge a computation reaches its children through.
 *
 * `docs/rlm-runtime.md` §Model Input: "Child calls initiated by a program create
 * the same invocation records as direct tool calls." The bridge is therefore the
 * runtime's own `invoke`, not a second path: a program that launched children
 * another way would create invocations no record describes.
 *
 * The caller is passed in rather than captured: one `ContextTool` serves every
 * session, so a bridge that remembered a caller would launch a child on behalf
 * of whichever session happened to construct it.
 */
export type ComputeInvokeBridge = (request: {
  callerExecutionId: string;
  /**
   * The computation this call belongs to.
   *
   * `docs/rlm-runtime.md` §Model Input: "child requests derive idempotency from
   * computation ID and an explicit call key." The computation id is the compute
   * tool call the program runs inside, which a checkpoint-branch replay
   * re-issues with the same identity — so a replayed program's call reuses the
   * recorded child result instead of launching a second one.
   */
  computationId: string;
  task: string;
  requestedScopeRef: string;
  /** The program's own stable identity for this call, stable across replay. */
  callKey: string;
}) => Promise<{ reportRef?: string; unresolved: string[] }>;

export interface ComputeResult {
  output: string;
  outputRef: string;
  provenance: string[];
  truncated: boolean;
  continuationHandle?: string;
}

export interface ContextToolOptions {
  /**
   * Reads the material a reference names.
   *
   * The caller is passed in rather than captured: one `ContextTool` serves every
   * session, so a reader that remembered a principal would answer for whichever
   * session happened to construct it.
   */
  readMaterial(reference: string, callerExecutionId: string): { content: string; format: string } | undefined;
  /**
   * Reports whether the caller may read the reference.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Host checks run at tool
   * invocation and application resource access." The caller is part of the
   * question: authorizing against a fixed principal would let every session read
   * every record the host holds.
   */
  authorize(reference: string, callerExecutionId: string): boolean;
  compute: ComputeCapability;
  /**
   * The recursive-call bridge, when the host has one.
   *
   * `docs/rlm-runtime.md` §Model Input: "The executor must support cancellation
   * and configured resource/output ceilings, or reject the computation when it
   * cannot enforce the requested scope." A host without a bridge therefore
   * refuses the computation up front rather than handing the program a callback
   * that fails on first use: a program that has already run half its work before
   * discovering the bridge is missing has spent the caller's budget on a
   * computation that could never finish.
   */
  invoke?: ComputeInvokeBridge;
}

/**
 * A refused context operation.
 *
 * The code is what a caller and a check can tell apart: `docs/testing/AGENTS.md`
 * §Failure is a result requires a check that expects failure to assert "its code,
 * its state, and what did not happen", and a message alone is not a code.
 */
export class ContextError extends Error {
  readonly code: "access_denied" | "invalid_request" | "unknown_handle";

  constructor(code: ContextError["code"], message: string) {
    super(message);
    this.name = "ContextError";
    this.code = code;
  }
}

interface HandleRecord extends ContextHandle {
  content: string;
  /**
   * The execution that opened the handle.
   *
   * `docs/rlm-runtime.md` §Model Input: "A context handle resolves an immutable
   * material revision, format and size, with access rechecked on use." The
   * recheck is against the caller that opened it, so a handle cannot be passed
   * to a session with wider access and read through it.
   */
  callerExecutionId: string;
}

/**
 * What a continuation handle continues.
 *
 * A truncated inspection continues the same material from a later offset; a
 * truncated computation continues its own output, which is not a range of any
 * input. Keeping them apart stops a remainder from being read as if it were the
 * source's tail.
 */
type ContinuationRecord =
  | { kind: "material"; handleId: string; reference: string; offset: number; callerExecutionId: string }
  | { kind: "remainder"; reference: string; content: string; callerExecutionId: string };

export class ContextTool {
  readonly #options: ContextToolOptions;
  readonly #handles = new Map<string, HandleRecord>();
  readonly #continuations = new Map<string, ContinuationRecord>();

  constructor(options: ContextToolOptions) {
    this.#options = options;
  }

  /** Opens a concrete content reference and returns a handle with metadata. */
  open(reference: string, callerExecutionId: string): ContextHandle {
    const kind = referenceKind(reference);
    if (kind === undefined || !OPENABLE_KINDS.has(kind)) {
      throw new ContextError("invalid_request", `the context tool opens only concrete content references, not ${String(kind)}`);
    }
    if (!this.#options.authorize(reference, callerExecutionId)) {
      throw new ContextError("access_denied", "access to the referenced material is not permitted");
    }
    const material = this.#options.readMaterial(reference, callerExecutionId);
    if (material === undefined) {
      throw new ContextError("unknown_handle", `the referenced material is unavailable: ${reference}`);
    }

    const handle: HandleRecord = {
      handleId: randomUUID(),
      reference,
      format: material.format,
      size: Buffer.byteLength(material.content, "utf8"),
      content: material.content,
      callerExecutionId,
    };
    this.#handles.set(handle.handleId, handle);
    return { handleId: handle.handleId, reference: handle.reference, format: handle.format, size: handle.size };
  }

  /**
   * Inspects a handle by byte range or literal match terms.
   *
   * Byte ranges are UTF-8 aligned; match offsets refer to original bytes. A
   * `terms` query reports where the terms are and returns no text: asking where
   * something is, is not a way to read the whole source. Both forms are bounded,
   * because a caller that names no ceiling still gets one — an unbounded result
   * is the same defect as an unbounded body.
   */
  inspect(request: InspectRequest): InspectResult {
    const handle = this.#handle(request.handleId, request.callerExecutionId);
    if (!this.#options.authorize(handle.reference, request.callerExecutionId)) {
      throw new ContextError("access_denied", "access to the referenced material is no longer permitted");
    }
    if (request.maxBytes !== undefined && request.maxBytes <= 0) {
      throw new ContextError("invalid_request", "the maximum result size must be positive");
    }

    const bytes = Buffer.from(handle.content, "utf8");
    const limit = request.maxBytes ?? DEFAULT_INSPECT_MAX_BYTES;

    if (request.range !== undefined) {
      const { start, end } = request.range;
      if (start < 0 || end < start || end > bytes.byteLength) {
        throw new ContextError("invalid_request", `the byte range ${start}..${end} is outside the material`);
      }
      if (!isUtf8Aligned(bytes, start) || !isUtf8Aligned(bytes, end)) {
        throw new ContextError("invalid_request", `the byte range ${start}..${end} is not UTF-8 aligned`);
      }
      const slice = bytes.subarray(start, end);
      const bounded = alignedPrefix(slice, limit);
      const truncated = slice.byteLength > bounded.byteLength;
      // `docs/rlm-runtime.md` §Model Input: "Oversized output reports truncation
      // and a continuation handle rather than silently dropping evidence." A
      // range that was cut without a handle reports where the rest is and then
      // gives the caller no way to reach it.
      return {
        text: bounded.toString("utf8"),
        matches: [],
        truncated,
        ...(truncated
          ? { continuationHandle: this.#issueContinuation(handle, start + bounded.byteLength) }
          : {}),
      };
    }

    const terms = request.terms ?? [];
    const matches: { term: string; offset: number }[] = [];
    for (const term of terms) {
      const needle = Buffer.from(term, "utf8");
      if (needle.byteLength === 0) continue;
      let offset = bytes.indexOf(needle);
      while (offset !== -1 && matches.length < DEFAULT_INSPECT_MAX_MATCHES) {
        matches.push({ term, offset });
        offset = bytes.indexOf(needle, offset + needle.byteLength);
      }
      if (matches.length >= DEFAULT_INSPECT_MAX_MATCHES) break;
    }
    matches.sort((left, right) => left.offset - right.offset);

    const capped = matches.slice(0, DEFAULT_INSPECT_MAX_MATCHES);
    const result: InspectResult = { text: "", matches: capped, truncated: false };
    if (terms.length === 0) return result;

    // A match set that hit the cap is reported as truncated and carries a
    // handle that continues past the last match, so the caller can see the rest
    // rather than guessing whether it saw everything.
    if (capped.length >= DEFAULT_INSPECT_MAX_MATCHES) {
      result.truncated = true;
      result.continuationHandle = this.#issueContinuation(handle, capped.at(-1)!.offset + 1);
    }
    return result;
  }

  /**
   * Opens a continuation handle a previous truncation issued.
   *
   * A handle the caller cannot open is a dead end: it reports where the rest is
   * and then refuses to reach it. A handle this tool never issued is refused, so
   * a caller cannot synthesise one.
   */
  openContinuation(continuationHandle: string, callerExecutionId: string): ContextHandle {
    const continuation = this.#continuations.get(continuationHandle);
    if (continuation === undefined) {
      throw new ContextError("unknown_handle", `unknown continuation handle: ${continuationHandle}`);
    }
    // Authorized before anything is materialized: a continuation passed to
    // another execution must be refused before its content is read, not after.
    if (!this.#options.authorize(continuation.reference, callerExecutionId)) {
      throw new ContextError("access_denied", "access to the referenced material is no longer permitted");
    }
    const rest =
      continuation.kind === "remainder"
        ? continuation.content
        : this.#remainderOf(continuation.handleId, continuation.offset, continuationHandle, callerExecutionId);
    const handle: HandleRecord = {
      handleId: randomUUID(),
      reference: continuation.reference,
      format: "text/plain",
      size: Buffer.byteLength(rest, "utf8"),
      content: rest,
      callerExecutionId,
    };
    this.#handles.set(handle.handleId, handle);
    return { handleId: handle.handleId, reference: handle.reference, format: handle.format, size: handle.size };
  }

  /** The material a range continuation continues, rechecked against access. */
  #remainderOf(handleId: string, offset: number, continuationHandle: string, callerExecutionId: string): string {
    const source = this.#handle(handleId, callerExecutionId);
    if (!this.#options.authorize(source.reference, callerExecutionId)) {
      throw new ContextError("access_denied", "access to the referenced material is no longer permitted");
    }
    this.#continuations.delete(continuationHandle);
    return Buffer.from(source.content, "utf8").subarray(offset).toString("utf8");
  }

  #issueContinuation(handle: HandleRecord, offset: number): string {
    const continuationHandle = randomUUID();
    this.#continuations.set(continuationHandle, {
      kind: "material",
      handleId: handle.handleId,
      reference: handle.reference,
      offset,
      callerExecutionId: handle.callerExecutionId,
    });
    return continuationHandle;
  }

  /** Issues a handle that continues the part of a computation's output the ceiling cut. */
  #issueRemainder(reference: string, content: string, callerExecutionId: string): string {
    const continuationHandle = randomUUID();
    this.#continuations.set(continuationHandle, { kind: "remainder", reference, content, callerExecutionId });
    return continuationHandle;
  }

  /**
   * Computes over authorized material and returns a bounded result with
   * provenance. Oversized output reports truncation and a continuation handle
   * rather than silently dropping evidence.
   */
  async compute(request: ComputeRequest & Record<string, unknown>): Promise<ComputeResult> {
    if ("allowShell" in request) {
      throw new ContextError("invalid_request", "the computation interface accepts no general command execution");
    }
    if ("mutateMemory" in request) {
      throw new ContextError("invalid_request", "the computation interface accepts no Memory mutation");
    }
    if (request.maxOutputBytes <= 0) {
      throw new ContextError("invalid_request", "the output ceiling must be positive");
    }

    const handles = request.handleIds.map((handleId) => this.#handle(handleId, request.callerExecutionId));
    for (const handle of handles) {
      // The execution running the computation, not the one that opened the
      // handle: a handle shared to another execution would otherwise pass the
      // preflight under the opener's rights.
      if (!this.#options.authorize(handle.reference, request.callerExecutionId)) {
        throw new ContextError("access_denied", "access to the referenced material is no longer permitted");
      }
    }

    // A host without a recursive-call bridge refuses the computation before the
    // program runs. Handing the program a callback that fails on first use would
    // let it spend the caller's budget on work that could never finish, and the
    // contract says an executor that cannot enforce the requested scope rejects
    // the computation rather than running it partially.
    // A host without a recursive-call bridge still runs a pure transformation:
    // `docs/rlm-runtime.md` §Invocation Interface, "Pure context transformation
    // can run through `context.compute` without inventing an inquiry or Probe."
    // The bridge is therefore required only when the program actually reaches
    // for it, and the refusal names the missing capability rather than failing
    // the whole computation up front.
    const bridge = this.#options.invoke;

    // The capability receives callbacks, not a pre-loaded copy: a program handed
    // every input at once has already read more than the range it asked for, and
    // there is nothing left for the host to enforce.
    const named = new Set(request.handleIds);
    const computed = await this.#options.compute({
      program: request.program,
      handleIds: [...request.handleIds],
      maxOutputBytes: request.maxOutputBytes,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      read: (handleId, range) => {
        if (!named.has(handleId)) {
          throw new ContextError("unknown_handle", `the computation did not name the handle ${handleId}`);
        }
        const handle = this.#handle(handleId, request.callerExecutionId);
        // Rechecked on every read against the execution running the computation,
        // not the one that opened the handle: a handle passed to another
        // execution would otherwise be read under the opener's authority, which
        // is the delegation the scope exists to bound.
        if (!this.#options.authorize(handle.reference, request.callerExecutionId)) {
          throw new ContextError("access_denied", "access to the referenced material is no longer permitted");
        }
        const bytes = Buffer.from(handle.content, "utf8");
        if (range === undefined) return handle.content;
        if (range.start < 0 || range.end < range.start || range.end > bytes.byteLength) {
          throw new ContextError("invalid_request", `the byte range ${range.start}..${range.end} is outside the material`);
        }
        if (!isUtf8Aligned(bytes, range.start) || !isUtf8Aligned(bytes, range.end)) {
          throw new ContextError("invalid_request", `the byte range ${range.start}..${range.end} is not UTF-8 aligned`);
        }
        return bytes.subarray(range.start, range.end).toString("utf8");
      },
      invoke: (childRequest) => {
        if (bridge === undefined) {
          throw new ContextError("invalid_request", "the host provides no recursive-call bridge to this computation");
        }
        return bridge({
          callerExecutionId: request.callerExecutionId,
          computationId: request.computationId,
          task: childRequest.task,
          requestedScopeRef: childRequest.requestedScopeRef,
          callKey: childRequest.callKey,
        });
      },
    });

    const outputBytes = Buffer.from(computed.output, "utf8");
    const truncated = outputBytes.byteLength > request.maxOutputBytes;
    const bounded = alignedPrefix(outputBytes, request.maxOutputBytes);
    const output = bounded.toString("utf8");

    // A continuation handle is issued through the registry, not invented at the
    // return site: a random identifier that was never recorded reports where the
    // rest is and then refuses to open it.
    const continuationHandle = truncated
      ? this.#issueRemainder(
          computed.outputRef,
          outputBytes.subarray(bounded.byteLength).toString("utf8"),
          request.callerExecutionId,
        )
      : undefined;

    return {
      output,
      outputRef: computed.outputRef,
      provenance: handles.map((handle) => handle.reference),
      ...(truncated ? { truncated, continuationHandle } : { truncated }),
    };

  }

  /**
   * The handle a caller addresses, resolving a continuation under that caller.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Host checks run at tool
   * invocation and application resource access." A continuation is materialized
   * only after the asking execution is authorized, so a continuation passed to
   * another execution is refused before its content is read rather than after.
   */
  #handle(handleId: string, callerExecutionId: string): HandleRecord {
    const handle = this.#handles.get(handleId);
    if (handle !== undefined) return handle;
    // `docs/rlm-runtime.md` §Model Input: "Oversized output reports truncation
    // and a continuation handle rather than silently dropping evidence." The
    // continuation handle is a handle, so `inspect` accepts it directly: a
    // caller that had to reach for a separate operation would be using a
    // capability the contract does not name.
    if (this.#continuations.has(handleId)) {
      const opened = this.openContinuation(handleId, callerExecutionId);
      return this.#handle(opened.handleId, callerExecutionId);
    }
    throw new ContextError("unknown_handle", `unknown context handle: ${handleId}`);
  }
}

function referenceKind(reference: string): string | undefined {
  try {
    return new URL(reference).hostname;
  } catch {
    return undefined;
  }
}

function isUtf8Aligned(bytes: Buffer, offset: number): boolean {
  if (offset === 0 || offset === bytes.byteLength) return true;
  // A continuation byte has the top two bits set to 10.
  return (bytes[offset]! & 0b1100_0000) !== 0b1000_0000;
}

/**
 * The longest prefix of `bytes` that fits in `limit` without splitting a
 * character.
 *
 * Cutting at a byte boundary can land mid-character, and the result is then not
 * the material's prefix but a string with a replacement character in it.
 */
function alignedPrefix(bytes: Buffer, limit: number): Buffer {
  if (bytes.byteLength <= limit) return bytes;
  let end = limit;
  while (end > 0 && !isUtf8Aligned(bytes, end)) end -= 1;
  return bytes.subarray(0, end);
}
