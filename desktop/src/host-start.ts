/**
 * Starting the host the shell owns.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`; a
 * host discovered already running is `attached`", and discovery "never starts a second host while a live
 * lease exists". `docs/build-and-distribution.md` §Desktop bundle puts that host at
 * `Resources/ohara/ohara`, a Bun-compiled binary beside the workspace it serves.
 *
 * So starting one is launching that file against one data root and waiting for **that process's**
 * publication. The identity is the point: `owned` is what turns on the stop action, so it is established by
 * the child this call launched, never by a record that happens to be there. A record for another pid is
 * another client's host — the very case discovery refused a moment earlier, or a host that appeared in
 * between — and adopting it would report it as owned while skipping the hello, identity and protocol checks
 * that attaching requires.
 *
 * The host process is the one substitute a check replaces: `launch` and `awaitPublication` are two
 * operations of one boundary, not two boundaries. What the launch *decides* — the command, its arguments
 * and the environment — is a pure value in `hostLaunchOf`, so it is checked without any substitute at all.
 */

import type { PublishedEndpoint } from "./endpoint-file.js";

/** The part of a spawned child this module uses. */
export interface HostChild {
  pid?: number;
  on(event: "error" | "exit", listener: (value: unknown) => void): void;
  kill(): void;
}

/** What launching a host means as a value: no process, no side effects. */
export interface HostLaunch {
  command: string;
  args: readonly string[];
  environment: Record<string, string | undefined>;
}

export interface HostLaunchInput {
  /** The bundled binary: `Resources/ohara/ohara`, per §Desktop bundle. */
  binaryPath: string;
  /** The data root this shell's discovery reads. One root for both, or the host writes elsewhere. */
  dataRoot: string;
}

/**
 * The command that starts a host against one data root.
 *
 * `OHARA_DATA_ROOT` rather than a flag because it is the executable's own configuration input, so the host
 * this shell starts resolves the same root the shell's discovery reads. A literal `serve` because that is
 * the subcommand that starts a host in the foreground, per `docs/run-lifecycle.md` §Run Executable.
 */
export function hostLaunchOf(input: HostLaunchInput): HostLaunch {
  return {
    command: input.binaryPath,
    args: ["serve"],
    environment: { ...process.env, OHARA_DATA_ROOT: input.dataRoot },
  };
}

/**
 * The host process, as one boundary.
 *
 * `launch` starts it; `awaitPublication` learns what it published. Both belong to the same substitute — a
 * scripted host process — which is why they are one field rather than two independent seams: a check that
 * replaced only the launcher would have to wait for a real bind, and one that replaced only the wait would
 * have to launch a real binary.
 */
export interface HostProcess {
  launch(launch: HostLaunch): HostChild;
  /**
   * Resolves with the first publication naming the launched pid, or `undefined`.
   *
   * A watch on the runtime directory, not a poll of it: a duration spent waiting is a guess about how long a
   * bind takes, and `docs/testing/AGENTS.md` §No sleeps, no polling records what that costs a check.
   */
  awaitPublication(pid: number | undefined): Promise<PublishedEndpoint | undefined>;
}

export interface StartHostInput extends HostLaunchInput {
  process: HostProcess;
  /**
   * The authenticated handshake at an origin, answering the host's `instanceId`.
   *
   * `docs/storage.md` §Runtime directory: the publication "answers only whether a host exists on this
   * machine and where it is, not which host it is; identity comes from an authenticated handshake". So the
   * record cannot establish `owned` on its own — its `pid` can belong to a killed host whose number a new
   * child inherited, which is why the answer is confirmed against the host that is actually listening.
   */
  identify(origin: string): Promise<string | undefined>;
}

/**
 * A host this call started, and the one action its ownership permits.
 *
 * `stop` is part of the result rather than a second lookup because the child handle is the only
 * thing that can end this process, and `docs/desktop-app.md` §Host discovery and ownership gives
 * that action to the application that started it. A caller that could reach the child without
 * going through the start result could stop a host whose identity was never confirmed.
 */
export interface StartedHost {
  origin: string;
  instanceId: string;
  /**
   * Ends the child, answering `false` when there is nothing left to end.
   *
   * Answering `true` twice would let a caller report a stop that did not happen — and on a second
   * call it would signal a pid the operating system may have reused.
   */
  stop(): boolean;
}

/**
 * Starts a host, or answers `undefined`.
 *
 * Two facts establish that this host is the child's, and both are needed. The record has to name the child's
 * pid, or the shell cannot tell this host from one another client started on the same data root. And the host
 * answering at that origin has to report the `instanceId` the record names: a killed host leaves its record
 * behind, and a new child can inherit its pid, so pid equality alone would adopt a record that points at
 * nothing or at a different instance. `owned` is the answer that entitles this application to stop a host,
 * so it is not established by a file.
 *
 * A start that fails is `undefined`, not an exception and not an intended origin. The binary may be absent
 * from the bundle, the data root may be unwritable, the lease may be another host's, and the caller's next
 * step is the same for all three. The child is stopped on that path: a process nobody can reach is worse
 * than no host.
 */
export async function startHost(input: StartHostInput): Promise<StartedHost | undefined> {
  let child: HostChild;
  try {
    child = input.process.launch(hostLaunchOf(input));
  } catch {
    return undefined;
  }
  // A child that failed to spawn reports it as an event rather than a throw, and an unhandled `error` event
  // is an uncaught exception in the main process — which takes the window with it.
  child.on("error", () => undefined);
  child.on("exit", () => undefined);

  let published: PublishedEndpoint | undefined;
  try {
    published = await input.process.awaitPublication(child.pid);
  } catch {
    published = undefined;
  }

  // A child without a pid has no record that could be its own, so the start has failed even if something
  // published a moment later.
  if (published === undefined || child.pid === undefined || published.pid !== child.pid) {
    child.kill();
    return undefined;
  }

  // The record says where a host is, not which one it is. Confirming the identity is what rules out a stale
  // record whose pid a new process inherited — and an origin that answers nothing is a record pointing at a
  // host that is gone.
  let answering: string | undefined;
  try {
    answering = await input.identify(published.origin);
  } catch {
    answering = undefined;
  }
  if (answering !== published.instanceId) {
    child.kill();
    return undefined;
  }

  // Reached only after both facts held, so this is the one child in this module a caller may stop.
  let stopped = false;
  return {
    origin: published.origin,
    instanceId: published.instanceId,
    stop: () => {
      if (stopped) return false;
      stopped = true;
      child.kill();
      return true;
    },
  };
}
