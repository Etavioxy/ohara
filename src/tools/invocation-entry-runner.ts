/**
 * Runs a resolved catalog entry.
 *
 * `_` is a single executable on `PATH`, equivalent to `ohara tool`. It takes
 * the classification path as its first argument, resolves it under the toolset
 * root, rejects a path that escapes that root, checks the resolved path against
 * the execution's `commandPaths`, and only then executes the executable named
 * by the last segment. Everything after the path is passed through unchanged.
 *
 * A terminated child is reported as terminated, not as an exit code: a signal
 * and a command that exits non-zero are different outcomes, and collapsing them
 * would make a killed invocation look like a failed one.
 */

import { spawn } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { sep } from "node:path";
import { InvocationEntryError, resolveCatalogPath, type CatalogView, type ResolvedInvocation } from "./invocation-entry.js";
import { checkTraits, TraitError, type CommandTraits, type TraitScope } from "./traits.js";

/**
 * The entry's absolute path, after resolving symlinks.
 *
 * The classification path cannot contain `..`, so a string check never sees this
 * escape: a registered name may be a link pointing anywhere. Comparing the real
 * path against the real toolset root is the check the string cannot make.
 */
function executedPathOf(root: string, path: string): string {
  const rooted = `${root}${root.endsWith(sep) ? "" : sep}${path}`;
  let real: string;
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
    real = realpathSync(rooted);
  } catch (error) {
    throw new InvocationEntryError(`the catalog entry is not reachable: ${path}`, { cause: error });
  }
  if (real !== realRoot && !real.startsWith(`${realRoot}${sep}`)) {
    throw new InvocationEntryError(`the catalog entry resolves outside the toolset root: ${path}`);
  }
  if (!lstatSync(rooted).isFile() || !statSync(real).isFile()) {
    throw new InvocationEntryError(`the catalog entry is not a regular file: ${path}`);
  }
  return real;
}

export interface InvocationResult {
  kind: "executable" | "category";
  /** The child's exit code, or null when a signal ended it instead of an exit. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  children?: string[];
  /** Set when the child was terminated by a signal rather than exiting. */
  signal?: string;
  /**
   * Set when the output ceiling cut the child's output.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Output limits, truncation
   * flags and authorized result references apply to native tool results as well
   * as application tools." A result that was cut without saying so reports a
   * complete output that is not the child's.
   */
  truncated?: boolean;
}

export interface InvocationEntryOptions extends CatalogView {
  /**
   * Declared traits per classification path; a path without traits is unavailable.
   *
   * Required, not optional: an optional check is skipped by every caller that
   * omits it, and the command then runs with no trait check at all.
   */
  traits: ReadonlyMap<string, CommandTraits>;
  /** What the execution's scope admits. Required for the same reason. */
  scope: TraitScope;
  /**
   * The most bytes of the child's output the entry returns.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Output limits, truncation
   * flags and authorized result references apply to native tool results as well
   * as application tools." Omitted means the caller has no ceiling to apply,
   * which is the CLI's own case: `ohara tool` prints what the child printed.
   * A session passes the ceiling its configuration carries.
   */
  outputBytes?: number;
  /** Cancels the child when the owning call is cancelled. */
  signal?: AbortSignal;
}

export class InvocationEntry {
  readonly #options: InvocationEntryOptions;

  constructor(options: InvocationEntryOptions) {
    this.#options = options;
  }

  resolve(path: string, argv: readonly string[]): ResolvedInvocation {
    return resolveCatalogPath(this.#options, path, argv);
  }

  /**
   * Resolves and, for an executable, runs it.
   *
   * A category path is a discovery request: it lists children and executes
   * nothing. Declared traits are checked before the child is spawned.
   */
  async run(path: string, argv: readonly string[]): Promise<InvocationResult> {
    const resolved = this.resolve(path, argv);
    if (resolved.kind === "category") {
      return { kind: "category", exitCode: 0, stdout: "", stderr: "", children: resolved.children };
    }

    const traits = this.#options.traits.get(resolved.path);
    if (traits === undefined) {
      throw new TraitError(`the command's traits cannot be resolved; it is unavailable: ${resolved.path}`);
    }
    checkTraits({ traits, scope: this.#options.scope });

    const executable = executedPathOf(this.#options.root, resolved.path);

    return new Promise<InvocationResult>((resolve, reject) => {
      const child = spawn(executable, resolved.argv, { stdio: ["ignore", "pipe", "pipe"] });
      const ceiling = this.#options.outputBytes;
      // The ceiling is applied as the data arrives, not after the child exits.
      // `docs/tool-execution.md` §Capability enforcement: "Output limits,
      // truncation flags and authorized result references apply to native tool
      // results as well as application tools." Concatenating first and bounding
      // afterwards lets a chatty child exhaust memory before the limit applies,
      // which is the failure the limit exists to prevent.
      const out = new BoundedBuffer(ceiling);
      const err = new BoundedBuffer(ceiling);
      child.stdout.on("data", (chunk: Buffer) => out.append(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.append(chunk));

      const onAbort = (): void => {
        child.kill("SIGTERM");
      };
      this.#options.signal?.addEventListener("abort", onAbort, { once: true });

      child.on("error", (error) => {
        this.#options.signal?.removeEventListener("abort", onAbort);
        reject(error);
      });
      child.on("close", (code, signal) => {
        this.#options.signal?.removeEventListener("abort", onAbort);
        // A child killed by a signal has no exit code. Reporting one would make
        // "terminated" and "exited with that code" indistinguishable, so the
        // result carries `exitCode: null` and the signal that ended it.
        resolve({
          kind: "executable",
          exitCode: code,
          stdout: out.text(),
          stderr: err.text(),
          ...(signal === null ? {} : { signal }),
          ...(out.truncated || err.truncated ? { truncated: true } : {}),
        });
      });
    });
  }
}

/**
 * Keeps at most `limit` bytes of a stream, discarding the rest as it arrives.
 *
 * The retained prefix is cut back to a character boundary when the stream ends,
 * because a byte boundary can land mid-character and the result would then be a
 * replacement character rather than the child's output.
 */
class BoundedBuffer {
  readonly #limit: number | undefined;
  readonly #chunks: Buffer[] = [];
  #retained = 0;
  #truncated = false;

  constructor(limit: number | undefined) {
    this.#limit = limit;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  append(chunk: Buffer): void {
    if (this.#limit === undefined) {
      this.#chunks.push(chunk);
      this.#retained += chunk.byteLength;
      return;
    }
    if (this.#retained >= this.#limit) {
      // Nothing more is kept, but the stream is still drained: a child blocked
      // on a full pipe would never exit, and the caller would wait forever.
      this.#truncated = true;
      return;
    }
    const room = this.#limit - this.#retained;
    if (chunk.byteLength <= room) {
      this.#chunks.push(chunk);
      this.#retained += chunk.byteLength;
      return;
    }
    this.#chunks.push(chunk.subarray(0, room));
    this.#retained = this.#limit;
    this.#truncated = true;
  }

  text(): string {
    const bytes = Buffer.concat(this.#chunks);
    if (this.#limit === undefined || bytes.byteLength < this.#limit) return bytes.toString("utf8");
    // The retained prefix ends at the ceiling, which may be mid-character. The
    // scan starts at the last retained byte, not one past it: `bytes[end]` at
    // `byteLength` is out of range, and reading it would leave the cut where the
    // ceiling fell.
    let end = bytes.byteLength;
    while (end > 0 && (bytes[end - 1]! & 0b1100_0000) === 0b1000_0000) end -= 1;
    // A lead byte whose continuation bytes were cut away is not a character
    // either, so it goes too.
    if (end > 0 && (bytes[end - 1]! & 0b1110_0000) === 0b1100_0000) end -= 1;
    else if (end > 0 && (bytes[end - 1]! & 0b1111_0000) === 0b1110_0000) end -= 1;
    else if (end > 0 && (bytes[end - 1]! & 0b1111_1000) === 0b1111_0000) end -= 1;
    return bytes.subarray(0, end).toString("utf8");
  }
}

