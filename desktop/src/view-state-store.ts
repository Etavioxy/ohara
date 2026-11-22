/**
 * The `viewState` store behind the bridge's two operations.
 *
 * `docs/desktop-app.md` §Preload capabilities gives the bridge `viewState.read` and
 * `viewState.write`; §Windows and layout says a restored window brings back "its own tab groups,
 * view state and sidebar visibility". The shell supplied no-ops for both, so every layout was lost
 * on the next launch while the contract's sentence read as satisfied.
 *
 * One file per scope rather than one document: two windows write concurrently, and a single
 * document would have them overwrite each other's scopes. It also bounds a corrupt scope to itself.
 *
 * The scope name comes from the renderer, so it is validated here. A name with a path separator
 * would reach outside the store — the filesystem access the preload's narrow bridge exists to deny
 * — and validating at this seam is the only place that sees every write.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ViewStateStore {
  read(scope: string): Promise<unknown>;
  write(scope: string, value: unknown): Promise<void>;
}

/**
 * A scope is a file stem: letters, digits, `-` and `_`.
 *
 * Not a sanitisation — a rejection. A name that needs rewriting is a name the renderer should not
 * have sent, and rewriting it would make two distinct scopes collide on one file.
 */
const SAFE_SCOPE = /^[A-Za-z0-9_-]{1,64}$/;

function assertScope(scope: string): void {
  if (!SAFE_SCOPE.test(scope)) {
    throw new Error(`viewState: invalid scope ${JSON.stringify(scope)}`);
  }
}

/**
 * Opens the store rooted at `directory`.
 *
 * `read` answers `undefined` for an absent scope and for one that does not parse: a first launch
 * has no file, and a truncated file is a crash during a previous write. Neither is a reason to
 * refuse to open the application — the window falls back to its default layout, which is what the
 * user would get from a fresh profile.
 */
export async function openViewStateStore(directory: string): Promise<ViewStateStore> {
  await mkdir(directory, { recursive: true });
  return {
    async read(scope) {
      assertScope(scope);
      try {
        return JSON.parse(await readFile(join(directory, `${scope}.json`), "utf8")) as unknown;
      } catch {
        return undefined;
      }
    },
    async write(scope, value) {
      assertScope(scope);
      // The snapshot replaces the previous one: layout state is a value, and keeping a history of
      // values would be a second source of truth the renderer never asked for.
      await writeFile(join(directory, `${scope}.json`), JSON.stringify(value), "utf8");
    },
  };
}
