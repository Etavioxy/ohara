import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..");

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(join(root, path), "utf8")) as T;
}

/**
 * The checks have to cover the code they claim to check.
 *
 * `desktop/` was written for three commits before anyone noticed `tsconfig.json` did not include
 * it: every `typecheck` reported zero errors, and none of them looked at the new files. That is
 * the same failure as a test that passes while the behaviour is broken, one layer down — and the
 * `desktop/package.json` also claimed a `main` and a `build` script whose inputs did not exist.
 *
 * These assertions are about scope, not behaviour: they fail when a directory is added outside the
 * compiler's view, which is a change nobody makes deliberately and therefore nobody re-checks.
 */
describe("check coverage", () => {
  it("typechecks the desktop sources", async () => {
    const config = await readJson<{ include: string[] }>("tsconfig.json");

    expect(config.include).toContain("desktop/src/**/*.ts");
  });

  it("builds the desktop sources with a config that exists", async () => {
    // `desktop/package.json` named a build config that was never written, so the `main` it
    // declared could not be produced by any command in the repository.
    const desktop = await readJson<{ main: string; scripts: Record<string, string> }>("desktop/package.json");
    const build = desktop.scripts["build"];

    expect(build).toBeDefined();
    expect(build).toContain("tsc");

    const configPath = /-p (\S+)/.exec(build ?? "")?.[1];
    expect(configPath, "the build script names no config").toBeDefined();
    const config = await readJson<{ compilerOptions: { outDir?: string; noEmit?: boolean }; include: string[] }>(
      join("desktop", configPath!),
    );

    // A config that emits nothing cannot produce the `main` the package declares.
    expect(config.compilerOptions.noEmit).not.toBe(true);
    expect(config.compilerOptions.outDir).toBeDefined();
    expect(config.include).toContain("src/**/*.ts");
  });

  it("gives the package root a script that builds the desktop", async () => {
    // A build config nobody invokes is the same blind spot with an extra file: the fix has to be
    // reachable from the repository's own commands, or it is documentation. The root command delegates to the
    // desktop package's own build, because that build is two steps now — the TypeScript emit and the preload
    // bundle — and a root command that reimplemented it would silently produce only the first.
    const root = await readJson<{ scripts: Record<string, string> }>("package.json");
    const desktop = await readJson<{ scripts: Record<string, string> }>("desktop/package.json");

    expect(Object.values(root.scripts).some((script) => script.includes("desktop run build"))).toBe(true);
    expect(desktop.scripts["build"]).toContain("tsconfig.build.json");
  });

  it("runs the desktop tests in the unit lane", async () => {
    // They live under `tests/unit/`, so the lane picks them up by directory — this asserts the
    // directory is where the lane looks, not that a command lists it.
    const root = await readJson<{ scripts: Record<string, string> }>("package.json");
    const unit = root.scripts["test:unit"] ?? "";

    expect(unit).toContain("tests/unit");
  });

  it("names a preload file the build actually produces, in the format a preload runs in", async () => {
    // This was wrong twice. `main.ts` pointed at `preload.cjs` while the build emitted `preload.js`, so the
    // window loaded no preload and the renderer received no bridge — and every unit test of the bridge object
    // still passed, because the object existed. It was then wrong in the other direction: the file it named was
    // emitted as ESM, which a sandboxed preload cannot load (`Cannot use import statement outside a module`).
    // Both failures are invisible to a test of the bridge, and both are visible here.
    const main = await readFile(join(root, "desktop", "src", "main.ts"), "utf8");
    const named = /preloadPath = join\(import\.meta\.dirname, "([^"]+)"\)/.exec(main);

    expect(named, "main.ts names no preload file").not.toBeNull();
    expect(named![1]).toBe("preload.cjs");
    const source = join(root, "desktop", "src", "preload.ts");
    await expect(readFile(source, "utf8")).resolves.toContain("contextBridge");

    // And the package's own build has to produce that file, as CommonJS and as one file: a sandboxed preload
    // cannot resolve a sibling module, which is what `module not found: ./preload-bridge.js` meant.
    const desktop = await readJson<{ scripts: Record<string, string> }>("desktop/package.json");
    const build = desktop.scripts["build"] ?? "";
    expect(build).toContain("src/preload.ts");
    expect(build).toContain("preload.cjs");
    expect(build).toContain("--format cjs");
  });

  it("keeps the desktop's dependency on electron out of the application's", async () => {
    // The shell needs Electron; the CLI and the host must not, or `build:binary` would try to
    // compile a native binary into the command-line tool.
    const root = await readJson<{ dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>(
      "package.json",
    );
    const desktop = await readJson<{ devDependencies?: Record<string, string> }>("desktop/package.json");

    expect(root.dependencies?.["electron"]).toBeUndefined();
    expect(root.devDependencies?.["electron"]).toBeUndefined();
    expect(desktop.devDependencies?.["electron"]).toBeDefined();
  });
});
