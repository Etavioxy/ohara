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
  /**
   * The process that wrote the record, and the only thing in the file that says whether it still holds.
   *
   * Required rather than optional because the document's `PublishedEndpoint` makes it required: a record
   * without one says nothing about a live host, and reading it as a publication would be the "leftover record
   * treated as a reusable host" the same section rules out.
   */
  pid: number;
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
    // The document's record has all four fields, and `pid` is the one a reader must check. A record missing it
    // cannot be checked, so it is not a publication: reading it as one is the leftover-treated-as-live mistake
    // §Runtime directory names.
    //
    // A pid is a positive integer, and the host writes `process.pid`, so anything else is a record no host
    // wrote. Accepting it is not idle slack: `kill(0, 0)` addresses the caller's own process group and
    // `kill(-1, 0)` every process the caller may signal, so a malformed record naming one would pass a
    // liveness check and authorize a bearer for an origin no host published.
    if (typeof origin !== "string" || typeof instanceId !== "string") return undefined;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined;
    // The stable `hostId` is not in the publication; the hello carries it.
    return { origin, instanceId, pid };
  } catch {
    return undefined;
  }
}

/** Whether a process with this pid exists. `EPERM` means it exists and belongs to someone else. */
export function processIsAlive(pid: number): boolean {
  // A non-positive pid is not a process. `kill` would read it as a group or as "every process", so it is
  // refused before the call rather than trusted to fail.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Whether the process that wrote this record still holds the data root.
 *
 * `docs/storage.md` §Runtime directory: "A reader must therefore check that the recorded `pid` is still
 * running." Three readers need that answer — discovery's lease check, the start path's watch, and the broker
 * that is about to hand out a credential — and a second copy beside each would be three answers to one
 * question. A record whose process is gone counts as absent; it is not a host that can be handed a bearer.
 */
export function publicationIsLive(published: PublishedEndpoint): boolean {
  return processIsAlive(published.pid);
}
