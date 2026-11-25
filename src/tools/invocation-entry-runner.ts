/**
 * Runs a resolved catalog entry.
 *
 * `_` is a single executable on `PATH`, equivalent to `ohara tool`. It takes
 * the classification path as its first argument, resolves it under the toolset
 * root, rejects a path that escapes that root, checks the resolved path against
 * the catalog it read, and only then executes the executable named by the last
 * segment. Everything after the path is passed through unchanged.
 *
 * The check is registration, not authorization. `docs/tool-execution.md`
 * §Invocation entry says the path is checked "against the execution's
 * `commandPaths`"; nobody is told which execution an entry point serves, so no
 * scope is passed and the grant is not enforced here. What is checked is that the
 * path is registered and that the command's traits resolve.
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
    throw new InvocationEntryError("unregistered_path", `the catalog entry is not reachable: ${path}`, { cause: error });
  }
  if (real !== realRoot && !real.startsWith(`${realRoot}${sep}`)) {
    throw new InvocationEntryError("unregistered_path", `the catalog entry resolves outside the toolset root: ${path}`);
  }
  if (!lstatSync(rooted).isFile() || !statSync(real).isFile()) {
    throw new InvocationEntryError("unregistered_path", `the catalog entry is not a regular file: ${path}`);
  }
  return real;
}

/**
 * The ceiling an entry applies when its caller names none.
 *
 * `docs/tool-execution.md` §Capability enforcement: "Output limits, truncation
 * flags and authorized result references apply to native tool results as well as
 * application tools." A caller that names no ceiling still gets one, because an
 * unbounded result is the same defect whether a session or a shell asked for it.
 */
const DEFAULT_OUTPUT_BYTES = 1_048_576;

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
  /**
   * The most bytes of the child's output the entry returns.
   *
   * `docs/tool-execution.md` §Capability enforcement: "Output limits, truncation
   * flags and authorized result references apply to native tool results as well
   * as application tools." There is no exception for the CLI's own path: an
   * unbounded result is the same defect whether a session or a shell asked for
   * it, so an omitted ceiling takes the default rather than meaning "none".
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
   * Resolves and, for an executable, runs it under `scope`.
   *
   * A category path is a discovery request: it lists children and executes nothing. Declared traits
   * are checked against `scope` before the child is spawned.
   *
   * The scope is an argument because it belongs to the execution invoking the command, not to the
   * catalog the command was found in: `docs/tool-execution.md` §Capability enforcement makes a scope the
   * caller's authority, and a scope the catalog derived from the same traits is admitted by
   * construction. A discovery request executes nothing and needs none.
   */
  async run(path: string, argv: readonly string[], scope?: TraitScope): Promise<InvocationResult> {
    const resolved = this.resolve(path, argv);
    if (resolved.kind === "category") {
      return { kind: "category", exitCode: 0, stdout: "", stderr: "", children: resolved.children };
    }

    const traits = this.#options.traits.get(resolved.path);
    if (traits === undefined) {
      throw new TraitError("unresolved_traits", `the command's traits cannot be resolved; it is unavailable: ${resolved.path}`);
    }
    // The scope the caller passed, never one derived from this trait: a check against the catalog's own
    // declaration admits by construction, which is the tautology this seam used to be. An entry point with
    // no execution to answer for passes none, and `checkTraits` then runs only the checks that can fail.
    checkTraits({ traits, ...(scope === undefined ? {} : { scope }) });

    const executable = executedPathOf(this.#options.root, resolved.path);

    return new Promise<InvocationResult>((resolve, reject) => {
      const child = spawn(executable, resolved.argv, { stdio: ["ignore", "pipe", "pipe"] });
      const ceiling = this.#options.outputBytes ?? DEFAULT_OUTPUT_BYTES;
      // The ceiling is applied as the data arrives, not after the child exits.
      // `docs/tool-execution.md` §Capability enforcement: "Output limits,
      // truncation flags and authorized result references apply to native tool
      // results as well as application tools." Concatenating first and bounding
      // afterwards lets a chatty child exhaust memory before the limit applies,
      // which is the failure the limit exists to prevent.
      //
      // One budget covers both streams: the ceiling is the most bytes of the
      // child's output, and a result that kept the ceiling on stdout and again
      // on stderr would return twice what the caller configured.
      const budget = new OutputBudget(ceiling);
      const out = new BoundedBuffer(budget);
      const err = new BoundedBuffer(budget);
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
          ...(budget.truncated ? { truncated: true } : {}),
        });
      });
    });
  }
}

/**
 * The bytes one invocation may retain across all of its streams.
 *
 * The ceiling belongs to the invocation, not to each stream: a child that wrote
 * the ceiling to stdout and again to stderr produced twice the configured
 * output, and a caller that sized its buffers from the ceiling would be wrong
 * about both.
 */
class OutputBudget {
  readonly #limit: number | undefined;
  #retained = 0;
  #truncated = false;

  constructor(limit: number | undefined) {
    this.#limit = limit;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  /** Reserves up to `wanted` bytes, reporting how many the budget allows. */
  take(wanted: number): number {
    if (this.#limit === undefined) {
      this.#retained += wanted;
      return wanted;
    }
    const room = Math.max(0, this.#limit - this.#retained);
    if (wanted <= room) {
      this.#retained += wanted;
      return wanted;
    }
    this.#retained = this.#limit;
    this.#truncated = true;
    return room;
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
  readonly #budget: OutputBudget;
  readonly #chunks: Buffer[] = [];

  constructor(budget: OutputBudget) {
    this.#budget = budget;
  }

  append(chunk: Buffer): void {
    // The budget is shared with the other stream, so what this stream keeps
    // depends on what the other one already took.
    const allowed = this.#budget.take(chunk.byteLength);
    if (allowed === 0) {
      // Nothing more is kept, but the stream is still drained: a child blocked
      // on a full pipe would never exit, and the caller would wait forever.
      return;
    }
    this.#chunks.push(allowed === chunk.byteLength ? chunk : chunk.subarray(0, allowed));
  }

  text(): string {
    const bytes = Buffer.concat(this.#chunks);
    // Only an incomplete trailing character is dropped: a complete one that
    // happens to end exactly at the ceiling is the child's output and stays.
    return bytes.subarray(0, completeCharacterEnd(bytes)).toString("utf8");
  }
}

/**
 * The end of the last complete UTF-8 character in `bytes`.
 *
 * Scans back over at most three continuation bytes to the lead byte, then asks
 * whether the character that lead byte starts actually fits. A lead byte whose
 * continuation bytes were cut away is dropped; a complete character is kept,
 * even when it ends exactly at the last byte.
 */
function completeCharacterEnd(bytes: Buffer): number {
  let end = bytes.byteLength;
  // Walk back over continuation bytes (10xxxxxx) to the lead byte.
  let lead = end - 1;
  while (lead > 0 && (bytes[lead]! & 0b1100_0000) === 0b1000_0000) lead -= 1;
  const leadByte = bytes[lead]!;
  const expected =
    (leadByte & 0b1000_0000) === 0
      ? 1
      : (leadByte & 0b1110_0000) === 0b1100_0000
        ? 2
        : (leadByte & 0b1111_0000) === 0b1110_0000
          ? 3
          : (leadByte & 0b1111_1000) === 0b1111_0000
            ? 4
            : 1;
  // The character is complete only when every byte it declares is present.
  if (lead + expected <= end) return end;
  return lead;
}

