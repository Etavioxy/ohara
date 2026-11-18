/**
 * Reads the host endpoint and its local credential.
 *
 * The executable never assumes port `4511`: it reads the private runtime record
 * the host published after binding, and authenticates with the host-only local
 * credential stored beside it.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface HostEndpointRecord {
  origin: string;
  port: number;
  pid: number;
  instanceId: string;
}

export interface HostConnection {
  endpoint: HostEndpointRecord;
  credential: string;
}

export class HostUnavailableError extends Error {
  readonly code = "host_unavailable";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HostUnavailableError";
  }
}

/** Reads the published endpoint and credential from `runtimeDirectory`. */
export async function discoverHost(runtimeDirectory: string): Promise<HostConnection> {
  let raw: string;
  try {
    raw = await readFile(join(runtimeDirectory, "endpoint.json"), "utf8");
  } catch (error) {
    throw new HostUnavailableError(`no host endpoint is published in ${runtimeDirectory}`, { cause: error });
  }

  let endpoint: HostEndpointRecord;
  try {
    endpoint = JSON.parse(raw) as HostEndpointRecord;
  } catch (error) {
    throw new HostUnavailableError(`the published endpoint record is not valid JSON`, { cause: error });
  }
  if (typeof endpoint.origin !== "string" || typeof endpoint.port !== "number") {
    throw new HostUnavailableError("the published endpoint record is incomplete");
  }
  // A record outlives the process that wrote it. A host killed without a chance to
  // clean up leaves this file behind, and treating it as a live host makes that data
  // root unrestartable — the restart `docs/storage.md` §Restart requires. The recorded
  // pid is what tells the two apart.
  if (typeof endpoint.pid === "number" && !processExists(endpoint.pid)) {
    throw new HostUnavailableError(
      `the published endpoint names a host that is no longer running (pid ${String(endpoint.pid)})`,
    );
  }

  let credential: string;
  try {
    credential = (await readFile(join(runtimeDirectory, "credential"), "utf8")).trim();
  } catch (error) {
    throw new HostUnavailableError(`no local credential is published in ${runtimeDirectory}`, { cause: error });
  }
  if (credential.length === 0) {
    throw new HostUnavailableError("the published local credential is empty");
  }

  return { endpoint, credential };
}

/**
 * Whether a process is still running.
 *
 * `process.kill(pid, 0)` runs the permission check without sending a signal, so a host
 * this user may not signal still reads as present and one that is gone does not. A
 * recorded pid means something only while something answers to it.
 */
function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // `EPERM` means the process exists but belongs to another user: still a live host
    // for this question. Only a missing process is absent.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
