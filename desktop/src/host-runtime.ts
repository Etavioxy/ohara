/**
 * The runtime the shell needs, built from the data root and the network.
 *
 * `docs/desktop-app.md` §Host discovery and ownership requires discovery to read the private
 * runtime directory and never assume a port; §Credentials requires a credential to go through the
 * keychain or `safeStorage`. This module is where those become real I/O.
 *
 * It is separate from `shell.ts` on purpose. The assembly takes a `ShellRuntime` and does not care
 * how it is built, so the assembly is testable with a stub and this module is the only part that
 * touches the filesystem and the network. The parts that can be reasoned about without either —
 * validating a published file, clamping bounds, refusing a mismatched identity — stay in modules
 * that take their inputs as arguments.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { discoverHost as discover, type HostHello, type PublishedEndpoint } from "./host-discovery.js";
import { startHost, type HostChild } from "./host-start.js";
import type { ShellRuntime } from "./shell.js";
import type { Display, Rectangle } from "./window-bounds.js";

export interface HostRuntimeInput {
  /**
   * Reads the bearer a hello must carry, for the origin being asked.
   *
   * A function of the origin rather than a value: the token is issued per origin, and reading it
   * once at startup would present a credential to whichever host discovery happened to find.
   */
  sessionToken?(origin: string): Promise<string | undefined>;
  /** Clamps restored bounds onto an attached display. */
  clampBounds(bounds: Rectangle, input: { displays: readonly Display[]; primaryDisplayId: string }): Rectangle;
  /** The displays attached now. */
  displays(): readonly Display[];
  /** The identity-checked discovery, passed in so this module does not re-implement it. */
  discoverHost: typeof discover;
  /**
   * Where the host publishes its endpoint and credential.
   *
   * Required, and passed in by the caller that knows the data root: this module used to derive its own
   * (`$XDG_RUNTIME_DIR` or `/tmp`), which is not a directory the host ever writes, so discovery read
   * nothing while every stub agreed. `desktop/src/data-root.ts` is the one derivation.
   */
  runtimeDirectory: string;
  /** Restored window bounds, read from the persisted layout. */
  restoredBounds?: Rectangle;
  /** The bundled host binary, `Resources/ohara/ohara` per §Desktop bundle. */
  hostBinaryPath: string;
  /** The data root this shell's discovery reads, so the host it starts publishes into it. */
  dataRoot: string;
  /** Starts a process; injected so a test does not launch a host. */
  spawnHost(command: string, args: string[], options: { env: Record<string, string | undefined> }): HostChild;
  /** How long a start may take to publish, for a test that cannot wait for a real one. */
  startHostWaitMs?: number;
  /** The layout store behind `viewState.read` and `viewState.write`. */
  viewStateStore?: { read(scope: string): Promise<unknown>; write(scope: string, value: unknown): Promise<void> };
  /** Brings a window forward, for a notification activation. */
  focusWindow?(windowId: string): Promise<void>;
}

/**
 * Reads and validates a published endpoint.
 *
 * A malformed file is treated as nothing published rather than as an error: the host rewrites it
 * on every start, so a truncated file is a host that was interrupted, and failing startup over it
 * would leave the user unable to open the application.
 */
async function readPublishedFrom(directory: string): Promise<PublishedEndpoint | undefined> {
  let text: string;
  try {
    // `src/host/endpoint.ts` writes `endpoint.json`. Reading `host.json` — a name this module
    // invented — meant discovery found nothing on any real host while every stub agreed.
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
function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Asks a live host who it is, with a bounded wait so a hung port cannot block startup. */
async function helloAt(origin: string, token: string | undefined): Promise<HostHello | undefined> {
  try {
    const response = await fetch(new URL("/api/host", origin), {
      // `src/host/server.ts` answers 401 to every `/api/*` request without a bearer, and
      // `/api/host` is under `/api/*`. Calling it anonymously made discovery fail on every real
      // host while the unit stubs, which took no token, passed.
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as Record<string, unknown>;
    const instanceId = body["instanceId"];
    const hostId = body["hostId"];
    // §Negotiation: `protocol` is `{ major, minor }`. The host serves that shape
    // (`src/host/server.ts` `#handleHostHello`), and this parser used to require a number — so
    // every real host was rejected while the unit tests, whose stubs agreed with the parser,
    // passed.
    const protocol = body["protocol"] as Record<string, unknown> | undefined;
    const major = protocol?.["major"];
    const minor = protocol?.["minor"];
    if (typeof instanceId !== "string" || typeof hostId !== "string") return undefined;
    if (typeof major !== "number" || typeof minor !== "number") return undefined;
    const capabilities = Array.isArray(body["capabilities"])
      ? body["capabilities"].filter((entry): entry is string => typeof entry === "string")
      : undefined;
    return {
      instanceId,
      hostId,
      protocol: { major, minor },
      ...(capabilities === undefined ? {} : { capabilities }),
    };
  } catch {
    return undefined;
  }
}

/**
 * Builds the shell's runtime.
 *
 * `viewState`, `focusWindow` and `closeWindow` are supplied by the caller that owns persistence and
 * the window registry; this function deliberately does not invent them, because a version that did
 * would be a second layout store beside the renderer's — the thing §Preload capabilities forbids
 * when it says the bridge does not define a second view model.
 */
export async function createHostRuntime(input: HostRuntimeInput): Promise<ShellRuntime> {
  const directory = input.runtimeDirectory;
  const sessionToken = input.sessionToken;

  const restored = input.restoredBounds;
  const clamped =
    restored === undefined
      ? undefined
      : input.clampBounds(restored, { displays: input.displays(), primaryDisplayId: input.displays()[0]?.id ?? "" });

  return {
    readPublished: () => readPublishedFrom(directory),
    leaseIsLive: async () => {
      // A publication outlives the process that wrote it, so "the file parses" is not liveness —
      // `docs/desktop-app.md` says discovery "never starts a second host while a live lease
      // exists", and a stale file would have made that sentence mean "never start one at all".
      // The record carries the pid, so the check is whether that process is still there.
      const published = await readPublishedFrom(directory);
      if (published?.pid === undefined) return published !== undefined;
      return processIsAlive(published.pid);
    },
    hello: async (origin) => helloAt(origin, await sessionToken?.(origin)),
    startHost: async () => {
      // `docs/desktop-app.md` §Host discovery and ownership's `owned` path: launch the bundled binary and
      // wait for what it publishes. `desktop/src/host-start.ts` owns it, because the facts to get right
      // (which data root, the liveness check before starting, a bounded wait, a failed start answering
      // nothing) are more than this assembly should be re-deriving.
      const started = await startHost({
        binaryPath: input.hostBinaryPath,
        dataRoot: input.dataRoot,
        spawn: input.spawnHost,
        readPublished: () => readPublishedFrom(directory),
        ...(input.startHostWaitMs === undefined ? {} : { waitMs: input.startHostWaitMs }),
      });
      // A start that failed is a workspace with no data. Throwing here is what `attachPlanOf` reads as
      // `none`; an origin nothing listens on would read as a broken host instead.
      if (started === undefined) throw new Error("startHost: the host did not publish an endpoint");
      return started;
    },
    // §Windows and layout: a restored window brings back "its own tab groups, view state and
    // sidebar visibility". These were no-ops, so every layout was lost on the next launch while
    // the sentence read as satisfied.
    viewState: {
      read: async (scope) => (await input.viewStateStore?.read(scope)) ?? undefined,
      write: async (scope, value) => input.viewStateStore?.write(scope, value),
    },
    focusWindow: async (windowId) => input.focusWindow?.(windowId),
    closeWindow: async () => undefined,
    ...(clamped === undefined ? {} : { restoredBounds: () => clamped }),
  };
}

/** What the shell does about a host at startup. */
export interface AttachPlan {
  ownership: "owned" | "attached" | "none";
  origin?: string;
  instanceId?: string;
}

/**
 * Attaching to a running host, or starting one, decided from what discovery found.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`; a
 * host discovered already running is `attached`." The order is discovery first, start only on nothing —
 * a shell that started a host beside a live one would have two writers on one database, which
 * `docs/storage.md` forbids by lease, and the second would refuse. Deciding from the discovery result
 * rather than from which button was pressed is what makes the two rows of that table the same rule.
 *
 * A start that fails reports `none`: the workspace then has no data, which is the truth, and an origin
 * that nothing listens on would read as a broken host instead.
 */
export async function attachPlanOf(input: {
  discover(): Promise<{ origin: string; instanceId: string } | undefined>;
  start(): Promise<{ origin: string; instanceId: string }>;
}): Promise<AttachPlan> {
  const found = await input.discover();
  if (found !== undefined) {
    return { ownership: "attached", origin: found.origin, instanceId: found.instanceId };
  }
  try {
    const started = await input.start();
    return { ownership: "owned", origin: started.origin, instanceId: started.instanceId };
  } catch {
    return { ownership: "none" };
  }
}



/** Re-exported so the entry point does not import two modules for one concept. */
export { discover as discoverHostIdentity };
