import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InvocationEntry } from "../../../src/tools/invocation-entry-runner.js";

const roots: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-entry-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function toolset(): Promise<string> {
  const dir = await temporaryDirectory();
  const toolsetRoot = join(dir, "toolset");
  await mkdir(join(toolsetRoot, "finance", "tax"), { recursive: true });
  await writeFile(join(toolsetRoot, "finance", "tax", "e-tax"), "#!/bin/sh\necho \"argv:$*\"\nexit 0\n", {
    mode: 0o700,
  });
  await chmod(join(toolsetRoot, "finance", "tax", "e-tax"), 0o700);
  return toolsetRoot;
}

describe("InvocationEntry", () => {
  it("executes the resolved executable with the passthrough argv", async () => {
    const toolsetRoot = await toolset();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["finance/tax/*"],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
    });

    const result = await entry.run("finance/tax/e-tax", ["submit", "return.csv"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("argv:submit return.csv");
  });

  it("lists a category's children and executes nothing", async () => {
    const toolsetRoot = await toolset();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["finance/tax/*"],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
    });

    const result = await entry.run("finance/tax", []);

    expect(result.kind).toBe("category");
    expect(result.children).toEqual(["e-tax"]);
    expect(result.stdout).toBe("");
  });

  it("rejects a path that escapes the toolset root before executing anything", async () => {
    const toolsetRoot = await toolset();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["finance/tax/*"],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
    });

    await expect(entry.run("../../bin/sh", ["-c", "echo escaped"])).rejects.toThrow(/escapes/);
  });

  it("rejects an unauthorized command path before executing anything", async () => {
    const toolsetRoot = await toolset();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: [],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
    });

    await expect(entry.run("finance/tax/e-tax", [])).rejects.toThrow(/commandPaths/);
  });

  it("does not execute a file placed at a matching relative path", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "finance", "tax"), { recursive: true });
    const marker = join(dir, "executed");
    await writeFile(join(toolsetRoot, "finance", "tax", "e-tax"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o700 });
    await chmod(join(toolsetRoot, "finance", "tax", "e-tax"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: [],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
    });

    await expect(entry.run("finance/tax/e-tax", [])).rejects.toThrow();
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });
});
