/**
 * Finding the host this application should attach to, or reporting that there is none.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "Discovery reads the private runtime
 * directory and returns the published origin; it never assumes `4511` and never starts a
 * second host while a live lease exists."
 *
 * The dependencies are arguments rather than imports so this can be read without a filesystem
 * and tested without one. That is not only a testing convenience: the rule is about what
 * discovery may *do*, and a function that reaches for the runtime directory itself can start
 * doing more without the rule being visible anywhere.
 */

export interface PublishedEndpoint {
  origin: string;
  instanceId: string;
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
  /**
   * Present only so a caller can pass one; discovery never calls it.
   *
   * It is typed here to make that explicit: `docs/desktop-app.md` keeps starting a host behind
   * an explicit action, and a discovery function that took the ability to start one would be
   * one edit away from using it.
   */
  startHost?(): Promise<void>;
}

/**
 * Returns the host to attach to, or `undefined`.
 *
 * A published endpoint whose lease is not live is not a host: the file outlives a crashed
 * process, and answering with its origin attaches the window to a port nothing serves.
 *
 * The ownership it reports is always `attached`. Discovery only ever finds a host that was
 * already running, so it is never this application's to stop — `owned` belongs to the start
 * action, not to the read that finds what start would have created.
 */
export async function discoverHost(dependencies: DiscoveryDependencies): Promise<FoundHost | undefined> {
  const published = await dependencies.readPublished();
  if (published === undefined) return undefined;
  if (!(await dependencies.leaseIsLive())) return undefined;
  return { ...published, ownership: "attached" };
}
