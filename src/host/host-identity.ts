/**
 * The durable identity of one data root's host.
 *
 * `docs/host-connection-protocol.md` §Negotiation reports `hostId` and `instanceId`
 * as two fields: "Host restart requires session reauthentication; durable host
 * identity alone is not an active session." That sentence is the reason this exists
 * as a file — the identity has to survive the process, or a reconnect after a restart
 * would look like a different host and every cursor and pairing token would be
 * re-judged against it.
 *
 * It is written once and read afterwards. A second writer would be a different host
 * claiming the same identity, which the contract forbids for enrollment; so an
 * existing file is never replaced.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const IDENTITY_FILENAME = "host-id";

/**
 * Reads the host identity, creating it on the first run.
 *
 * The file lives in `runtime/`, beside the lease and the published endpoint: it is
 * process bookkeeping for this data root, not application content, and it must not be
 * carried into a backup bundle as if it were something the user owns.
 */
export function hostIdentity(dataRoot: string): string {
  const directory = join(dataRoot, "runtime");
  const path = join(directory, IDENTITY_FILENAME);
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (existing.length > 0) return existing;
  } catch {
    // Nothing written yet, or unreadable: either way this run is the one that
    // establishes the identity.
  }
  const issued = randomUUID();
  mkdirSync(directory, { recursive: true });
  if (!existsSync(path)) {
    writeFileSync(path, `${issued}\n`, { encoding: "utf8", mode: 0o600 });
  }
  return issued;
}
