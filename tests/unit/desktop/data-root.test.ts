import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDataRoot } from "../../../src/storage/layout.js";
import { dataRootOf, runtimeDirectoryOf } from "../../../desktop/src/data-root.js";

/**
 * Where the host publishes, derived the way the host derives it.
 *
 * `docs/storage.md` §Runtime directory puts `endpoint.json`, `credential` and `host-id` in
 * `<data root>/runtime`, and `docs/desktop-app.md` §Credentials on ordinary requests has the shell read
 * the credential from there. The data root belongs to `src/storage/layout.ts`: this module must agree
 * with it, or the shell reads a directory nothing writes and reports no host on a machine running one.
 *
 * The conformance test below compares the two implementations rather than trusting a copied literal. It
 * is the reason the desktop has a second copy at all: `desktop/tsconfig.build.json` roots the build at
 * `desktop/src`, so importing the owning module would either break that build or move a storage rule into
 * the shell's package.
 */
describe("the data root the shell derives", () => {
  const environments: Record<string, string | undefined>[] = [
    {},
    { XDG_DATA_HOME: "/xdg/data" },
    { XDG_DATA_HOME: "" },
    { XDG_DATA_HOME: "/xdg/data", OHARA_DATA_ROOT: "/configured/root" },
    { OHARA_DATA_ROOT: "/configured/root" },
  ];

  it("agrees with the module that owns the rule, for every environment shape", () => {
    for (const environment of environments) {
      const label = JSON.stringify(environment);
      expect(dataRootOf(environment, "/home/reader"), label).toBe(
        resolveDataRoot(environment, "/home/reader", environment["OHARA_DATA_ROOT"]),
      );
    }
  });

  it("falls back to the home directory rather than the process's own", () => {
    // The shell is an application with a home, and `homedir()` is the only answer Electron has too. A
    // hard-coded `/tmp` would put the credential somewhere another account can read it.
    expect(dataRootOf({}, "/home/reader")).toBe("/home/reader/.local/share/ohara");
    expect(dataRootOf({}, homedir())).toBe(join(homedir(), ".local", "share", "ohara"));
  });

  it("refuses a relative configured root instead of resolving it against the working directory", () => {
    // `src/storage/layout.ts` refuses one, and a shell that silently resolved it would read a different
    // directory from the host it started.
    expect(() => dataRootOf({ OHARA_DATA_ROOT: "relative/root" }, "/home/reader")).toThrow(/absolute/);
  });

  it("puts the runtime directory inside the data root", () => {
    // One answer for `endpoint.json` and `credential`: `docs/storage.md` §Runtime directory has the
    // discoverer "read the endpoint record and this file together", so a second derivation for the
    // credential is how the two drift apart.
    expect(runtimeDirectoryOf("/data/ohara")).toBe("/data/ohara/runtime");
  });
});
