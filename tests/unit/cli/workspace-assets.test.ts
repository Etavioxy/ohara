import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveWorkspaceAssets } from "../../../src/cli/workspace-assets.js";

const roots: string[] = [];

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ohara-workspace-assets-"));
  roots.push(dir);
  return dir;
}

/** Writes the one file the host falls back to, so a directory is a built workspace. */
async function builtWorkspace(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "index.html"), "<!doctype html><title>O'Hara</title>");
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("resolveWorkspaceAssets", () => {
  it("finds the workspace beside the installed package's compiled entries", async () => {
    const dir = await root();
    await builtWorkspace(join(dir, "package", "app", "dist"));

    const resolved = resolveWorkspaceAssets({
      moduleDirectory: join(dir, "package", "dist", "cli"),
      executablePath: join(dir, "node_modules", ".bin", "ohara"),
    });

    expect(resolved).toBe(join(dir, "package", "app", "dist"));
  });

  it("finds the workspace a compiled binary carries beside itself", async () => {
    const dir = await root();
    await builtWorkspace(join(dir, "distribution", "app", "dist"));

    const resolved = resolveWorkspaceAssets({
      // A compiled archive has no module directory on disk.
      moduleDirectory: join(dir, "bunfs", "root"),
      executablePath: join(dir, "distribution", "ohara"),
    });

    expect(resolved).toBe(join(dir, "distribution", "app", "dist"));
  });

  it("finds the workspace the build output sits beside", async () => {
    const dir = await root();
    await builtWorkspace(join(dir, "app", "dist"));

    const resolved = resolveWorkspaceAssets({
      moduleDirectory: join(dir, "bunfs", "root"),
      executablePath: join(dir, "dist", "ohara"),
    });

    expect(resolved).toBe(join(dir, "app", "dist"));
  });

  it("reports an absent workspace rather than serving a directory that is not there", async () => {
    const dir = await root();

    const resolved = resolveWorkspaceAssets({
      moduleDirectory: join(dir, "package", "dist", "cli"),
      executablePath: join(dir, "bin", "ohara"),
    });

    expect(resolved).toBeUndefined();
  });
});
