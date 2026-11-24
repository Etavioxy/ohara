import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
      traits: new Map([["finance/tax/e-tax", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    const result = await entry.run("finance/tax/e-tax", ["submit", "return.csv"], { admitsStateChanging: true, resourceClasses: [] });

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
      traits: new Map([["finance/tax/e-tax", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    const result = await entry.run("finance/tax", [], { admitsStateChanging: true, resourceClasses: [] });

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
      traits: new Map(),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("../../bin/sh", ["-c", "echo escaped"], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow(/escapes/);
  });

  it("rejects an unauthorized command path before executing anything", async () => {
    const toolsetRoot = await toolset();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: [],
      categories: new Set(["finance", "finance/tax"]),
      executables: new Set(["finance/tax/e-tax"]),
      traits: new Map(),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("finance/tax/e-tax", [], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow(/unavailable/);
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
      traits: new Map(),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("finance/tax/e-tax", [], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow();
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });

  it("refuses a registered entry that is a symlink out of the toolset root", async () => {
    // The classification path carries no `..`; the escape is in the filesystem,
    // not the string. Checking the string alone lets a registered name run
    // whatever the link points at.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    const marker = join(dir, "escaped");
    const outside = join(dir, "outside");
    await writeFile(outside, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o700 });
    await chmod(outside, 0o700);
    await symlink(outside, join(toolsetRoot, "ops", "linked"));

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/linked"]),
      traits: new Map([["ops/linked", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("ops/linked", [], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow(/outside the toolset root/);
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });

  it("refuses an executable entry that is not a regular file", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops", "directory"), { recursive: true });

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/directory"]),
      traits: new Map([["ops/directory", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("ops/directory", [], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow(/regular file/);
  });
});

describe("InvocationEntry failure reporting", () => {
  it("reports a terminated child as a signal rather than an exit code", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    await writeFile(join(toolsetRoot, "ops", "sleeper"), "#!/bin/sh\nsleep 30\n", { mode: 0o700 });
    await chmod(join(toolsetRoot, "ops", "sleeper"), 0o700);

    const controller = new AbortController();
    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/sleeper"]),
      traits: new Map([["ops/sleeper", { effects: ["process"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      signal: controller.signal,
    });

    const running = entry.run("ops/sleeper", [], { admitsStateChanging: true, resourceClasses: [] });
    controller.abort();
    const result = await running;

    // A child killed by a signal has no exit code. Reporting one would make
    // "terminated" and "exited with that code" indistinguishable.
    expect(result.signal).toBeDefined();
    expect(result.exitCode).toBeNull();
  });

  it("rejects a command whose traits the scope does not admit, before spawning", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    const marker = join(dir, "spawned");
    await writeFile(join(toolsetRoot, "ops", "writer"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o700 });
    await chmod(join(toolsetRoot, "ops", "writer"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/writer"]),
      traits: new Map([["ops/writer", { effects: ["write"], resourceClasses: ["filesystem"] }]]),
      // The catalog's own declaration is not the authority: the scope comes from the execution, which is
      // the only thing that can hold a narrower grant than the command declares.
      declaredScope: { admitsStateChanging: true, resourceClasses: ["filesystem"] },
    });

    await expect(entry.run("ops/writer", [], { admitsStateChanging: false, resourceClasses: ["filesystem"] }))
      .rejects.toThrow(/state-changing/);
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });

  it("rejects a command whose traits cannot be resolved", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    await writeFile(join(toolsetRoot, "ops", "unknown"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    await chmod(join(toolsetRoot, "ops", "unknown"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/unknown"]),
      traits: new Map(),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    await expect(entry.run("ops/unknown", [], { admitsStateChanging: true, resourceClasses: [] })).rejects.toThrow(/unavailable/);
  });

  it("bounds the child's output and says it was cut", async () => {
    // `docs/tool-execution.md` §Capability enforcement: "Output limits,
    // truncation flags and authorized result references apply to native tool
    // results as well as application tools." A result that was cut without
    // saying so reports a complete output that is not the child's.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    await writeFile(join(toolsetRoot, "ops", "chatty"), "#!/bin/sh\nprintf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'\n", {
      mode: 0o700,
    });
    await chmod(join(toolsetRoot, "ops", "chatty"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/chatty"]),
      traits: new Map([["ops/chatty", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      outputBytes: 8,
    });

    const result = await entry.run("ops/chatty", [], { admitsStateChanging: true, resourceClasses: [] });

    expect(result.stdout).toBe("aaaaaaaa");
    expect(result.truncated).toBe(true);
  });

  it("does not split a character when the ceiling lands mid-character", async () => {
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    // `é` is two bytes, so a ceiling of 1 lands inside it.
    await writeFile(join(toolsetRoot, "ops", "accented"), "#!/bin/sh\nprintf '\\303\\251\\303\\251'\n", { mode: 0o700 });
    await chmod(join(toolsetRoot, "ops", "accented"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/accented"]),
      traits: new Map([["ops/accented", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      outputBytes: 1,
    });

    const result = await entry.run("ops/accented", [], { admitsStateChanging: true, resourceClasses: [] });

    // Cutting at the byte boundary would produce a replacement character, which
    // is not the child's output.
    expect(result.stdout).toBe("");
    expect(result.truncated).toBe(true);
  });

  it("stops retaining output once the ceiling is reached instead of buffering it all", async () => {
    // `docs/tool-execution.md` §Capability enforcement: "Output limits,
    // truncation flags and authorized result references apply to native tool
    // results as well as application tools." Concatenating first and bounding
    // afterwards lets a chatty child exhaust memory before the limit applies,
    // which is the failure the limit exists to prevent.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    // Far more than the ceiling, written in many small chunks so the limit is
    // crossed while the stream is still arriving.
    await writeFile(
      join(toolsetRoot, "ops", "flood"),
      "#!/bin/sh\ni=0\nwhile [ $i -lt 2000 ]; do printf '0123456789'; i=$((i+1)); done\n",
      { mode: 0o700 },
    );
    await chmod(join(toolsetRoot, "ops", "flood"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/flood"]),
      traits: new Map([["ops/flood", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      outputBytes: 16,
    });

    const result = await entry.run("ops/flood", [], { admitsStateChanging: true, resourceClasses: [] });

    // The child wrote 20 000 bytes; only the ceiling is retained, and the child
    // still exited rather than blocking on a full pipe.
    expect(result.stdout).toBe("0123456789012345");
    expect(result.truncated).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  it("shares one output budget across both streams", async () => {
    // `docs/tool-execution.md` §Capability enforcement: "Output limits,
    // truncation flags and authorized result references apply to native tool
    // results as well as application tools." The ceiling is the most bytes of
    // the child's output, so a result that kept it on stdout and again on stderr
    // would return twice what the caller configured.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    await writeFile(
      join(toolsetRoot, "ops", "both"),
      "#!/bin/sh\nprintf 'aaaaaaaaaa'\nprintf 'bbbbbbbbbb' >&2\n",
      { mode: 0o700 },
    );
    await chmod(join(toolsetRoot, "ops", "both"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/both"]),
      traits: new Map([["ops/both", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      outputBytes: 12,
    });

    const result = await entry.run("ops/both", [], { admitsStateChanging: true, resourceClasses: [] });

    // Twelve bytes total, not twelve per stream.
    expect(Buffer.byteLength(result.stdout, "utf8") + Buffer.byteLength(result.stderr, "utf8")).toBeLessThanOrEqual(12);
    expect(result.truncated).toBe(true);
  });

  it("keeps a complete character that ends exactly at the ceiling", async () => {
    // `é` is two bytes. A ceiling of three leaves `A` plus one complete `é`, and
    // dropping that character would silently omit output the child produced.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    await writeFile(join(toolsetRoot, "ops", "exact"), "#!/bin/sh\nprintf 'A\\303\\251\\303\\251'\n", { mode: 0o700 });
    await chmod(join(toolsetRoot, "ops", "exact"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/exact"]),
      traits: new Map([["ops/exact", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
      outputBytes: 3,
    });

    const result = await entry.run("ops/exact", [], { admitsStateChanging: true, resourceClasses: [] });

    expect(result.stdout).toBe("Aé");
    expect(result.truncated).toBe(true);
  });

  it("applies a ceiling even when the caller names none", async () => {
    // `docs/tool-execution.md` §Capability enforcement: "Output limits,
    // truncation flags and authorized result references apply to native tool
    // results as well as application tools." There is no exception for the CLI's
    // own path: an unbounded result is the same defect whether a session or a
    // shell asked for it.
    const dir = await temporaryDirectory();
    const toolsetRoot = join(dir, "toolset");
    await mkdir(join(toolsetRoot, "ops"), { recursive: true });
    // More than the default ceiling, written in chunks.
    await writeFile(
      join(toolsetRoot, "ops", "huge"),
      "#!/bin/sh\ni=0\nwhile [ $i -lt 120000 ]; do printf '0123456789'; i=$((i+1)); done\n",
      { mode: 0o700 },
    );
    await chmod(join(toolsetRoot, "ops", "huge"), 0o700);

    const entry = new InvocationEntry({
      root: toolsetRoot,
      commandPaths: ["ops/*"],
      categories: new Set(["ops"]),
      executables: new Set(["ops/huge"]),
      traits: new Map([["ops/huge", { effects: ["read"], resourceClasses: [] }]]),
      declaredScope: { admitsStateChanging: true, resourceClasses: [] },
    });

    const result = await entry.run("ops/huge", [], { admitsStateChanging: true, resourceClasses: [] });

    // The child wrote 1 200 000 bytes; the default ceiling bounds what is
    // returned rather than letting the whole output through.
    expect(Buffer.byteLength(result.stdout, "utf8")).toBeLessThan(1_200_000);
    expect(result.truncated).toBe(true);
  }, 30_000);
});
