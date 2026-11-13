/**
 * Runs a resolved catalog entry.
 *
 * `_` is a single executable on `PATH`, equivalent to `ohara tool`. It takes
 * the classification path as its first argument, resolves it under the toolset
 * root, rejects a path that escapes that root, checks the resolved path against
 * the execution's `commandPaths`, and only then executes the executable named
 * by the last segment. Everything after the path is passed through unchanged.
 */

import { spawn } from "node:child_process";
import { resolveCatalogPath, type CatalogView, type ResolvedInvocation } from "./invocation-entry.js";

export interface InvocationResult {
  kind: "executable" | "category";
  exitCode: number;
  stdout: string;
  stderr: string;
  children?: string[];
}

export class InvocationEntry {
  readonly #catalog: CatalogView;

  constructor(catalog: CatalogView) {
    this.#catalog = catalog;
  }

  resolve(path: string, argv: readonly string[]): ResolvedInvocation {
    return resolveCatalogPath(this.#catalog, path, argv);
  }

  /**
   * Resolves and, for an executable, runs it.
   *
   * A category path is a discovery request: it lists children and executes
   * nothing.
   */
  async run(path: string, argv: readonly string[]): Promise<InvocationResult> {
    const resolved = this.resolve(path, argv);
    if (resolved.kind === "category") {
      return { kind: "category", exitCode: 0, stdout: "", stderr: "", children: resolved.children };
    }

    return new Promise<InvocationResult>((resolve, reject) => {
      const child = spawn(resolved.executable, resolved.argv, { stdio: ["ignore", "pipe", "pipe"] });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        resolve({
          kind: "executable",
          exitCode: code ?? 1,
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
        });
      });
    });
  }
}
