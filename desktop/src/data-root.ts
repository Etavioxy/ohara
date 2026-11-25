/**
 * The data root the shell reads, derived the way the host derives it.
 *
 * `docs/storage.md` §Runtime directory: "`runtime/` is the only place a host publishes its own state to
 * other processes on the machine", and §Runtime directory lists `endpoint.json` and `credential` in it.
 * `docs/desktop-app.md` §Credentials on ordinary requests has the shell read that credential. So the
 * shell has to know the data root, and it has to know *the same one*.
 *
 * `src/storage/layout.ts` owns the rule. This is a second implementation, which is a real cost: two
 * answers to one question is how a shell comes to look in a directory nothing writes and report no host
 * on a machine that is running one. It is copied rather than imported because `desktop/tsconfig.build.json`
 * roots its build at `desktop/src`, and because the alternative — the shell importing the host's storage
 * layout — would put a data-root rule in the shell's package.
 *
 * The duplicate is held to the original by a conformance test, not by a comment
 * (`tests/unit/desktop/data-root.test.ts`).
 */

import { isAbsolute, join } from "node:path";

/**
 * `$OHARA_DATA_ROOT`, else `$XDG_DATA_HOME/ohara`, else `<home>/.local/share/ohara`.
 *
 * A configured root must be absolute, as it must be for the host: a relative one resolves against
 * whichever process's working directory reads it, so the shell and the host would disagree while both
 * called the answer a data root.
 */
export function dataRootOf(
  environment: Record<string, string | undefined>,
  homeDirectory: string,
): string {
  const configured = environment["OHARA_DATA_ROOT"];
  if (configured !== undefined && configured !== "") {
    if (!isAbsolute(configured)) {
      throw new Error(`configured data root must be an absolute path: ${configured}`);
    }
    return configured;
  }
  const xdg = environment["XDG_DATA_HOME"];
  if (xdg !== undefined && xdg.length > 0) return join(xdg, "ohara");
  return join(homeDirectory, ".local", "share", "ohara");
}

/**
 * `<data root>/runtime`, where the host publishes.
 *
 * One function for both files because `docs/storage.md` §Runtime directory has a discoverer "read the
 * endpoint record and this file together and treat a missing either one as no host": a second
 * derivation is how the credential and the record come to be looked for in different places.
 */
export function runtimeDirectoryOf(dataRoot: string): string {
  return join(dataRoot, "runtime");
}
