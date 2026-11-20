/**
 * Locates the built workspace that the host serves.
 *
 * [build-and-distribution](../../docs/build-and-distribution.md) §Standalone binary:
 * "Assets are not embedded in the executable… The executable therefore locates its
 * assets from `process.execPath`… the directory and the executable ship together."
 * §Package contents states the same directory for the npm channel, where it sits under
 * the package root instead.
 *
 * Neither location alone covers both channels, so each layout is a candidate and the
 * first one present wins:
 *
 * - The installed package keeps `dist/cli/main.js` and `app/dist/` under one root,
 *   two levels above the module's own directory.
 * - A compiled binary has no module directory on disk: `import.meta.dirname` resolves
 *   inside the archive it was compiled into, so the executable's own directory is what
 *   holds its assets, either beside it or one level above it in the build output.
 *
 * A directory that is absent is reported as absent rather than guessed at: the host
 * answers every asset request with a 404 when it is given no directory, which is
 * distinguishable from serving an empty one.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface WorkspaceAssetLocations {
  /** The directory `import.meta.dirname` reports for the calling module. */
  moduleDirectory: string;
  /** The file `process.execPath` names, which is the binary's own path when compiled. */
  executablePath: string;
}

export function resolveWorkspaceAssets(locations: WorkspaceAssetLocations): string | undefined {
  const executableDirectory = dirname(locations.executablePath);
  const candidates = [
    // The package layout: `<package>/dist/cli/main.js` and `<package>/app/dist/`.
    join(locations.moduleDirectory, "..", "..", "app", "dist"),
    // A distribution directory that carries its assets beside the executable.
    join(executableDirectory, "app", "dist"),
    // The build output: `dist/ohara` beside the source tree's `app/dist/`.
    join(executableDirectory, "..", "app", "dist"),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}
