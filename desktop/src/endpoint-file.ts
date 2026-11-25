/**
 * Reading the endpoint a host publishes into its runtime directory.
 *
 * `docs/storage.md` §Runtime directory puts `endpoint.json` there and says a discoverer reads it, checks
 * the recorded `pid` and treats a stale record as absent. Two callers need that answer — discovery, and the
 * start path which has to recognise the publication of the process it launched — so the reader lives here
 * once instead of being re-derived beside each caller.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** What a host published, per `docs/storage.md` §Runtime directory. */
export interface PublishedEndpoint {
  origin: string;
  instanceId: string;
  pid?: number;
}

/**
 * Reads and validates the published endpoint.
 *
 * A malformed file is treated as nothing published rather than as an error: the host rewrites it on every
 * start, so a truncated file is a host that was interrupted, and failing startup over it would leave the
 * user unable to open the application.
 */
export async function readPublishedFrom(directory: string): Promise<PublishedEndpoint | undefined> {
  let text: string;
  try {
    // `src/host/endpoint.ts` writes `endpoint.json`. Reading `host.json` — a name one caller invented —
    // meant discovery found nothing on any real host while every stub agreed.
    text = await readFile(join(directory, "endpoint.json"), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const origin = parsed["origin"];
    const instanceId = parsed["instanceId"];
    const pid = parsed["pid"];
    if (typeof origin !== "string" || typeof instanceId !== "string") return undefined;
    // The stable `hostId` is not in the publication; the hello carries it.
    return { origin, instanceId, ...(typeof pid === "number" ? { pid } : {}) };
  } catch {
    return undefined;
  }
}

/** Whether a process with this pid exists. `EPERM` means it exists and belongs to someone else. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
