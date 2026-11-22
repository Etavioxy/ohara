/**
 * Finding the host this application should attach to, or reporting that there is none.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "Discovery reads the private runtime
 * directory and returns the published origin; it never assumes `4511` and never starts a second
 * host while a live lease exists."
 *
 * `docs/host-connection-protocol.md` §Publication: "Certificate failure, origin mismatch and
 * host-identity change block connection rather than offering silent downgrade."
 *
 * Both sentences are needed. The first says what to read; the second says a published endpoint is
 * a *candidate*, not a host this application may attach to. The runtime directory records the
 * `instanceId` of the process that wrote it, and a process that reused the directory after a
 * restart answers with a different one — returning that endpoint would attach the window to a
 * host whose identity was never verified, which the protocol calls a silent downgrade.
 *
 * Dependencies are arguments rather than imports so this can be read and tested without a
 * filesystem or a socket. That is not only convenience: the rule is about what discovery may do,
 * and a function that reaches for the runtime directory itself can start doing more without the
 * rule being visible anywhere.
 */

/** What a host published into the runtime directory. */
export interface PublishedEndpoint {
  origin: string;
  /** Restart-specific: a new process reuses the directory and writes a new one. */
  instanceId: string;
  /** Stable across restarts. */
  hostId: string;
}

/** What a live host answers when asked who it is. */
export interface HostHello {
  instanceId: string;
  hostId: string;
  protocol: number;
}

/** What a found host is to this application. */
export type HostOwnership = "owned" | "attached";

export interface FoundHost extends PublishedEndpoint {
  ownership: HostOwnership;
}

export interface DiscoveryDependencies {
  /** Reads what a host published, or `undefined` when nothing has. */
  readPublished(): Promise<PublishedEndpoint | undefined>;
  /** Whether the lease behind that publication is still held by a live process. */
  leaseIsLive(): Promise<boolean>;
  /** Asks the endpoint who it is; `undefined` when it does not answer. */
  hello(origin: string): Promise<HostHello | undefined>;
  /**
   * Present only so a caller can pass one; discovery never calls it.
   *
   * `docs/desktop-app.md` keeps starting a host behind an explicit action, and a discovery
   * function that took the ability to start one would be one edit away from using it.
   */
  startHost?(): Promise<void>;
}

/**
 * Returns the host to attach to, or `undefined`.
 *
 * A candidate is rejected unless all of these hold, and each rejection is the same answer because
 * the caller's next step is the same: do not attach.
 *
 * - something was published;
 * - its lease is live — a file outlives a crashed process;
 * - the endpoint answers a hello — a live lease with an unreachable endpoint is what a lease check
 *   alone cannot see;
 * - the hello names the same `instanceId` the file does — otherwise the file is stale;
 * - the hello names the same `hostId` — a different one is a different host, and attaching would
 *   show one host's work under another's name.
 *
 * The ownership it reports is always `attached`: discovery only finds a host that was already
 * running, so it is never this application's to stop.
 */
export async function discoverHost(dependencies: DiscoveryDependencies): Promise<FoundHost | undefined> {
  const published = await dependencies.readPublished();
  if (published === undefined) return undefined;
  if (!(await dependencies.leaseIsLive())) return undefined;

  const hello = await dependencies.hello(published.origin);
  if (hello === undefined) return undefined;
  if (hello.instanceId !== published.instanceId) return undefined;
  if (hello.hostId !== published.hostId) return undefined;

  return { ...published, ownership: "attached" };
}
