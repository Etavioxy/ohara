/**
 * Resolves the private data root.
 *
 * The root is host-only: it is not exposed as a raw filesystem resource to
 * Agent tools or untrusted computation.
 */

import { isAbsolute, join } from "node:path";

export interface DataRootLayout {
  root: string;
  database: string;
  sessions: string;
  objects: string;
  memory: string;
  archives: string;
  backups: string;
  runtime: string;
}

/**
 * `$XDG_DATA_HOME/ohara`, falling back to `~/.local/share/ohara`. A configured
 * absolute root overrides both.
 */
export function resolveDataRoot(
  environment: Record<string, string | undefined>,
  homeDirectory: string,
  configuredRoot?: string,
): string {
  if (configuredRoot !== undefined) {
    if (!isAbsolute(configuredRoot)) {
      throw new Error(`configured data root must be an absolute path: ${configuredRoot}`);
    }
    return configuredRoot;
  }
  const xdg = environment["XDG_DATA_HOME"];
  if (xdg !== undefined && xdg.length > 0) {
    return join(xdg, "ohara");
  }
  return join(homeDirectory, ".local", "share", "ohara");
}

export function layoutOf(root: string): DataRootLayout {
  return {
    root,
    database: join(root, "state.sqlite"),
    sessions: join(root, "sessions"),
    objects: join(root, "objects"),
    memory: join(root, "memory"),
    archives: join(root, "archives"),
    backups: join(root, "backups"),
    runtime: join(root, "runtime"),
  };
}
