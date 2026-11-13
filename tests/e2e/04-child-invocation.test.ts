/**
 * Scenario 04: a child invocation returns its result to the caller.
 *
 * The scenario covers the part of the contract that is reachable today: `_`
 * refuses a path that escapes the toolset root, refuses a path outside the
 * authorized command paths, and lists a category's children without executing
 * anything.
 *
 * The child-invocation half is not covered here. `RlmRuntime` has no production
 * construction point and no `rlm` tool is registered, so a run cannot start a
 * child; the assertions for it are recorded in the plan as blocked rather than
 * written against a path that does not exist.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const directories: string[] = [];

afterAll(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `_` with a toolset root, the way a shell would. */
async function runEntry(toolsetRoot: string, args: string[]): Promise<Run> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(process.cwd(), "dist", "cli", "invocation-entry.js"), ...args], {
      env: { ...process.env, OHARA_TOOLSET_ROOT: toolsetRoot },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** A toolset with one executable filed under a category. */
async function toolset(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ohara-toolset-"));
  directories.push(root);
  await mkdir(join(root, "finance", "tax"), { recursive: true });
  await writeFile(join(root, "finance", "tax", "e-tax"), "#!/bin/sh\necho ran\n", { mode: 0o700 });
  await writeFile(
    join(root, "finance", "tax", "e-tax.traits.json"),
    JSON.stringify({ effects: ["read"], resourceClasses: [] }),
    { mode: 0o600 },
  );
  return root;
}

describe("scenario 04: `_` refuses what it must refuse", () => {
  it("refuses a path that escapes the toolset root before executing anything", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["../../etc/passwd"]);

    // The refusal happens before an executable is resolved, so nothing ran.
    expect(run.code).not.toBe(0);
    expect(run.stdout).not.toContain("ran");
  }, 15_000);

  it("lists a category's children and executes nothing", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax"]);

    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe("e-tax");
    // A category path is a discovery request: the executable under it did not run.
    expect(run.stdout).not.toContain("ran");
  }, 15_000);

  it("executes the resolved executable with the passthrough argv", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax/e-tax", "submit", "return.csv"]);

    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe("ran");
  }, 15_000);

  it("refuses a path that is not in the catalog", async () => {
    const root = await toolset();

    const run = await runEntry(root, ["finance/tax/not-registered"]);

    expect(run.code).not.toBe(0);
    expect(run.stdout).not.toContain("ran");
  }, 15_000);
});
