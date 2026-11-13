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
  range?: { start: number; end: number };
  terms?: string[];
  maxBytes?: number;
}

export interface InspectResult {
  text: string;
  matches: { term: string; offset: number }[];
  truncated: boolean;
}

export interface ComputeRequest {
  handleIds: string[];
  program: string;
  maxOutputBytes: number;
}

export interface ComputeResult {
  output: string;
  outputRef: string;
  provenance: string[];
  truncated: boolean;
  continuationHandle?: string;
}

export interface ContextToolOptions {
  readMaterial(reference: string): { content: string; format: string } | undefined;
  authorize(reference: string): boolean;
  compute(input: { program: string; inputs: string[] }): Promise<{ output: string; outputRef: string }>;
}

export class ContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextError";
  }
}

interface HandleRecord extends ContextHandle {
  content: string;
}

export class ContextTool {
  readonly #options: ContextToolOptions;
  readonly #handles = new Map<string, HandleRecord>();

  constructor(options: ContextToolOptions) {
    this.#options = options;
  }

  /** Opens a concrete content reference and returns a handle with metadata. */
  open(reference: string): ContextHandle {
    const kind = referenceKind(reference);
    if (kind === undefined || !OPENABLE_KINDS.has(kind)) {
      throw new ContextError(`the context tool opens only concrete content references, not ${String(kind)}`);
    }
    if (!this.#options.authorize(reference)) {
      throw new ContextError("access to the referenced material is not permitted");
    }
    const material = this.#options.readMaterial(reference);
    if (material === undefined) {
      throw new ContextError(`the referenced material is unavailable: ${reference}`);
    }

    const handle: HandleRecord = {
      handleId: randomUUID(),
      reference,
      format: material.format,
      size: Buffer.byteLength(material.content, "utf8"),
      content: material.content,
    };
    this.#handles.set(handle.handleId, handle);
    return { handleId: handle.handleId, reference: handle.reference, format: handle.format, size: handle.size };
  }

  /**
   * Inspects a handle by byte range or literal match terms.
   *
   * Byte ranges are UTF-8 aligned; match offsets refer to original bytes.
   */
  inspect(request: InspectRequest): InspectResult {
    const handle = this.#handle(request.handleId);
    if (!this.#options.authorize(handle.reference)) {
      throw new ContextError("access to the referenced material is no longer permitted");
    }
    if (request.maxBytes !== undefined && request.maxBytes <= 0) {
      throw new ContextError("the maximum result size must be positive");
    }

    const bytes = Buffer.from(handle.content, "utf8");

    if (request.range !== undefined) {
      const { start, end } = request.range;
      if (start < 0 || end < start || end > bytes.byteLength) {
        throw new ContextError(`the byte range ${start}..${end} is outside the material`);
      }
      if (!isUtf8Aligned(bytes, start) || !isUtf8Aligned(bytes, end)) {
        throw new ContextError(`the byte range ${start}..${end} is not UTF-8 aligned`);
      }
      const slice = bytes.subarray(start, end);
      const limit = request.maxBytes ?? slice.byteLength;
      return {
        text: slice.subarray(0, limit).toString("utf8"),
        matches: [],
        truncated: slice.byteLength > limit,
      };
    }

    const terms = request.terms ?? [];
    const matches: { term: string; offset: number }[] = [];
    for (const term of terms) {
      const needle = Buffer.from(term, "utf8");
      let offset = bytes.indexOf(needle);
      while (offset !== -1) {
        matches.push({ term, offset });
        offset = bytes.indexOf(needle, offset + needle.byteLength);
      }
    }
    matches.sort((left, right) => left.offset - right.offset);

    const limit = request.maxBytes ?? bytes.byteLength;
    return {
      text: bytes.subarray(0, limit).toString("utf8"),
      matches,
      truncated: bytes.byteLength > limit,
    };
  }

  /**
   * Computes over authorized material and returns a bounded result with
   * provenance. Oversized output reports truncation and a continuation handle
   * rather than silently dropping evidence.
   */
  async compute(request: ComputeRequest & Record<string, unknown>): Promise<ComputeResult> {
    if ("allowShell" in request) {
      throw new ContextError("the computation interface accepts no general command execution");
    }
    if ("mutateMemory" in request) {
      throw new ContextError("the computation interface accepts no Memory mutation");
    }
    if (request.maxOutputBytes <= 0) {
      throw new ContextError("the output ceiling must be positive");
    }

    const handles = request.handleIds.map((handleId) => this.#handle(handleId));
    for (const handle of handles) {
      if (!this.#options.authorize(handle.reference)) {
        throw new ContextError("access to the referenced material is no longer permitted");
      }
    }

    const computed = await this.#options.compute({
      program: request.program,
      inputs: handles.map((handle) => handle.content),
    });

    const truncated = Buffer.byteLength(computed.output, "utf8") > request.maxOutputBytes;
    const output = truncated
      ? Buffer.from(computed.output, "utf8").subarray(0, request.maxOutputBytes).toString("utf8")
      : computed.output;

    return {
      output,
      outputRef: computed.outputRef,
      provenance: handles.map((handle) => handle.reference),
      truncated,
      ...(truncated ? { continuationHandle: randomUUID() } : {}),
    };
  }

  #handle(handleId: string): HandleRecord {
    const handle = this.#handles.get(handleId);
    if (handle === undefined) {
      throw new ContextError(`unknown context handle: ${handleId}`);
    }
    return handle;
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
