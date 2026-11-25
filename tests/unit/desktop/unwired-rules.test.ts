import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..", "desktop", "src");

/**
 * `docs/testing/AGENTS.md` §Failure is a result, and the failure this records is specific: a rule
 * can be written, tested, and never consulted.
 *
 * This phase produced three of those — a notification vocabulary with no caller while the shell
 * raised notifications from renderer-supplied text, a `clampBounds` fed an empty display list, and
 * tray entries that nothing consumed. Every unit test passed throughout, because each module did
 * what it said; nothing checked whether anything asked it to.
 *
 * The list below is the set of modules still in that position. It is a debt register, not an
 * exemption: an entry is a rule whose test proves the rule holds and whose absence of a caller
 * means the running application does not apply it. Removing an entry is the fix; adding one is a
 * decision to ship a rule that is not in force, and it should be as hard to make quietly as
 * possible.
 */
const RULES_WITHOUT_A_RUNNING_CALLER = new Map<string, string>([
  ["credential-store", "no credential entry surface exists; §Credentials is stored-and-tested only"],
  ["host-lifecycle", "no quit menu and no stop-host action; §Host discovery and ownership is planned only"],
  ["page-handoff", "the shell creates one window; §Windows and layout's handoff has no second window to move to"],
  ["update-plan", "no updater is wired; §Updates is a plan that nothing consults"],
]);

describe("rules without a running caller", () => {
  it("are exactly the ones this file names", async () => {
    // The assertion is equality, not "no more than": a module that loses its last caller has to be
    // added deliberately, with a sentence saying what surface is missing. A silent addition is how
    // the three earlier ones happened.
    const actual: string[] = [];
    for (const module of RULES_WITHOUT_A_RUNNING_CALLER.keys()) {
      const importers = await importersOf(module);
      if (importers.length === 0) actual.push(module);
    }

    expect(actual.sort()).toEqual([...RULES_WITHOUT_A_RUNNING_CALLER.keys()].sort());
  });

  it("finds no orphan this file does not name", async () => {
    // The reverse direction, and the one that matters: the first version of this test only walked
    // the modules it already knew about, so a *new* orphan passed it. Removing the tray wiring
    // turned `tray-surface` into an orphan and nothing failed.
    //
    // Modules are skipped when they are entry points (nothing imports them by design) or when they
    // only export types.
    const orphans: string[] = [];
    for (const module of await allModules()) {
      if (ENTRY_POINTS.has(module) || CHECKS.has(module)) continue;
      if ((await importersOf(module)).length > 0) continue;
      orphans.push(module);
    }

    expect(orphans.sort()).toEqual([...RULES_WITHOUT_A_RUNNING_CALLER.keys()].sort());
  });

  it("names a reason for each, not a placeholder", async () => {
    for (const [module, reason] of RULES_WITHOUT_A_RUNNING_CALLER) {
      expect(reason.length, `${module} has no reason`).toBeGreaterThan(20);
    }
  });
});

/**
 * Modules nothing imports by design.
 *
 * `main` is what Electron launches and `preload` is loaded by path; both are arrived at from
 * outside the module graph, so an absence of importers says nothing about them.
 */
const ENTRY_POINTS: ReadonlySet<string> = new Set(["main", "preload", "electron.d"]);

/**
 * Modules that are checkers rather than rules.
 *
 * `bridge-surface` does not implement a contract sentence; it compares an object against one, and
 * it is consulted by tests. Giving it a runtime caller would mean the shipped application checks a
 * surface it just built itself, which is not a check.
 */
const CHECKS: ReadonlySet<string> = new Set(["bridge-surface"]);

/** Every module under `desktop/src`. */
async function allModules(): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  return (await readdir(root))
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => entry.replace(/\.ts$/, ""));
}

/**
 * Every file that imports `module`, across the shell and the renderer.
 *
 * The renderer counts: `app/main.ts` is the other half of the desktop wiring — it addresses the host
 * the shell names — so a module only it imports has a running caller and is not an orphan. Scanning
 * `desktop/src` alone reported `host-target` as unused while the renderer asked it where to send every
 * request.
 */
async function importersOf(module: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const importers: string[] = [];
  for (const entry of await readdir(root)) {
    if (!entry.endsWith(".ts") || entry === `${module}.ts`) continue;
    const text = await readFile(join(root, entry), "utf8");
    if (text.includes(`from "./${module}.js"`)) importers.push(entry);
  }
  // The renderer reaches the shell's modules by path, so the specifier is `../desktop/src/<module>.ts`.
  const renderer = join(root, "..", "..", "app");
  const appImports = `desktop/src/${module}.ts`;
  for (const entry of await readdir(renderer)) {
    if (!entry.endsWith(".ts")) continue;
    const text = await readFile(join(renderer, entry), "utf8");
    if (text.includes(appImports)) importers.push(`app/${entry}`);
  }
  return importers;
}

describe("the entry point's own unassigned seams", () => {
  /**
   * `main.ts` is an entry point, so the module scan above skips it: nothing imports it and it
   * cannot be executed without a real Electron. That exemption is why a seam inside it can be
   * declared, optional-called and never assigned while every check stays green — which is what
   * happened to `onActivateNotification`. A notification click focused the window and reported
   * that it had opened the session, because the assembly answered `true` without checking.
   *
   * The check is narrow and syntactic on purpose: it reads the one call site whose answer decides
   * whether the shell claims to have opened something. A general "unassigned variable" scan would
   * flag deliberate seams, and an unreadable rule is one that gets deleted.
   */
  it("never reports an open when nothing is wired to open it", async () => {
    const source = await readFile(join(root, "main.ts"), "utf8");
    const call = /openSession:\s*\(sessionId\)\s*=>\s*\{([\s\S]*?)\n\s*\},/.exec(source)?.[1] ?? "";

    expect(call, "main.ts declares no openSession callback for a notification activation").not.toBe("");
    // The callback must be able to answer "no". Answering `true` unconditionally is exactly how
    // an unwired shell reports success, and `activationOf` trusts whatever it is told.
    expect(call, "openSession answers true even when no handler is assigned").toMatch(
      /if \(onActivateNotification === undefined\) return false;/,
    );
  });
});
