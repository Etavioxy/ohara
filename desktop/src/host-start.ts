/**
 * Starting the host the shell owns.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`; a
 * host discovered already running is `attached`", and discovery "never starts a second host while a live
 * lease exists". `docs/build-and-distribution.md` §Desktop bundle puts that host at
 * `Resources/ohara/ohara`, a Bun-compiled binary beside the workspace it serves.
 *
 * So starting one is launching that file against one data root, waiting for the endpoint it publishes, and
 * answering with it. Two properties are the reason this is a module rather than four lines in the entry
 * point:
 *
 * - the origin is the host's answer, not a configured port — the host advances on `EADDRINUSE`, so a guess
 *   would present an address it may not have bound;
 * - a start that fails is `undefined`, not an exception and not the intended origin. The binary may be
 *   absent from the bundle, the data root may be unwritable, the lease may be another host's, and the
 *   caller's next step is the same for all three: report no host.
 */

import { spawn as spawnProcess } from "node:child_process";

/** Whether a process with this pid exists. `EPERM` means it exists and belongs to someone else. */
function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A published endpoint, as the runtime module reads one. */
export interface PublishedEndpoint {
  origin: string;
  instanceId: string;
  pid?: number;
}

/** The part of a spawned child this module uses. */
export interface HostChild {
  pid?: number;
  on(event: "error" | "exit", listener: (value: unknown) => void): void;
  kill(): void;
}

export interface StartHostInput {
  /** The bundled binary: `Resources/ohara/ohara`, per §Desktop bundle. */
  binaryPath: string;
  /** The data root this shell's discovery reads. One root for both, or the host writes elsewhere. */
  dataRoot: string;
  /** Starts the process; injected so a test does not launch a host. */
  spawn(command: string, args: string[], options: { env: Record<string, string | undefined> }): HostChild;
  /** Reads what the host published. */
  readPublished(): Promise<PublishedEndpoint | undefined>;
  /** How long to wait for the publication. */
  waitMs?: number;
  /** How often to look. */
  pollMs?: number;
  /** Whether a published record's process is alive; defaults to the real liveness check. */
  isAlive?(pid: number): boolean;
}

/**
 * Starts a host, or answers the one that is already there, or answers `undefined`.
 *
 * The liveness check comes first because the two paths can race: a host published between discovery and
 * this call would otherwise be joined by a second one, and `docs/storage.md` §Runtime directory makes the
 * lease exclusive — the second would refuse and the shell would report a start that did not happen.
 *
 * The wait is bounded rather than open-ended: a binary that exits immediately, or one that hangs before
 * binding, both leave the window waiting for a promise that never settles, which is a blank interface with
 * no error to read.
 */
export async function startHost(input: StartHostInput): Promise<{ origin: string; instanceId: string } | undefined> {
  const alive = input.isAlive ?? processIsAlive;
  const existing = await input.readPublished();
  if (existing !== undefined && (existing.pid === undefined || alive(existing.pid))) {
    return { origin: existing.origin, instanceId: existing.instanceId };
  }

  let child: HostChild;
  try {
    child = input.spawn(input.binaryPath, ["serve"], {
      // The executable's own configuration input: passing it here is the same resolution the CLI performs,
      // so the host this shell starts publishes into the runtime directory the shell then reads.
      env: { ...process.env, OHARA_DATA_ROOT: input.dataRoot },
    });
  } catch {
    return undefined;
  }
  // A child that failed to spawn reports it as an event rather than a throw, and an unhandled `error`
  // event is an uncaught exception in the main process — which takes the window with it.
  child.on("error", () => undefined);
  child.on("exit", () => undefined);

  const deadline = Date.now() + (input.waitMs ?? 20_000);
  const pollMs = input.pollMs ?? 100;
  for (;;) {
    const published = await input.readPublished();
    if (published !== undefined) {
      return { origin: published.origin, instanceId: published.instanceId };
    }
    if (Date.now() >= deadline) {
      // A host that never published is not left running unattended: this application started it, and a
      // process nobody can reach is the one thing worse than no host.
      child.kill();
      return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
