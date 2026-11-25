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

import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { discoverHost as discover, type HostHello } from "./host-discovery.js";
import { publicationIsLive, readPublishedFrom } from "./endpoint-file.js";
import { startHost, type HostChild } from "./host-start.js";
import { waitForPublicationOf } from "./publication-watch.js";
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
   * The authenticated handshake at an origin.
   *
   * Injected for the same reason as `discoverHost`: the shell asks the same question of a host it started and
   * of one it found, and a check has to be able to answer it without a port.
   */
  hello?(origin: string): Promise<HostHello | undefined>;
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
  /** How long a start may take to publish before it counts as failed. */
  startHostTimeoutMs?: number;
  /** The layout store behind `viewState.read` and `viewState.write`. */
  viewStateStore?: { read(scope: string): Promise<unknown>; write(scope: string, value: unknown): Promise<void> };
  /** Brings a window forward, for a notification activation. */
  focusWindow?(windowId: string): Promise<void>;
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
  // `docs/storage.md` §Runtime directory: `runtime/` "with mode `0700`" is where a host publishes. The shell
  // reads it by the same path, and on a first launch nothing has created it yet — `fs.watch` on a missing
  // directory throws `ENOENT`, so the watch meant to learn about the new host would be the thing that failed.
  // Creating it here rather than in the watcher keeps the data root with the module that owns it.
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const sessionToken = input.sessionToken;
  /**
   * One handshake, used by discovery and by the start path.
   *
   * `docs/desktop-app.md` §Credentials on ordinary requests has the shell obtain "the authenticated identity"
   * on the handshake; §Host discovery and ownership then relies on that identity to tell a found host from a
   * started one. Two copies of the call would be two ways to be authenticated, and the second would be
   * whichever one forgot the bearer.
   */
  const askHello = async (origin: string): Promise<HostHello | undefined> => {
    if (input.hello !== undefined) return await input.hello(origin);
    return await helloAt(origin, await sessionToken?.(origin));
  };

  const restored = input.restoredBounds;
  const clamped =
    restored === undefined
      ? undefined
      : input.clampBounds(restored, { displays: input.displays(), primaryDisplayId: input.displays()[0]?.id ?? "" });

  /**
   * Ends the host this shell started, when it started one.
   *
   * Held here rather than looked up again: the child handle from a successful start is the only thing
   * that can end that process, and `docs/desktop-app.md` §Host discovery and ownership gives the action
   * to the application that started it. A host this shell attached to was never started by this call, so
   * `stop` is absent and `stopHost` answers `false` — a stop that did not happen must not be reported as
   * one.
   */
  let ownedStop: (() => boolean) | undefined;

  return {
    readPublished: () => readPublishedFrom(directory),
    leaseIsLive: async () => {
      // A publication outlives the process that wrote it, so "the file parses" is not liveness —
      // `docs/desktop-app.md` says discovery "never starts a second host while a live lease
      // exists", and a stale file would have made that sentence mean "never start one at all".
      // One predicate answers it, so this and the broker cannot disagree about a record being live.
      const published = await readPublishedFrom(directory);
      return published !== undefined && publicationIsLive(published);
    },
    hello: (origin) => askHello(origin),
    startHost: async () => {
      // `docs/desktop-app.md` §Host discovery and ownership's `owned` path: launch the bundled binary and
      // wait for **that process's** publication. `desktop/src/host-start.ts` owns the decision; this supplies
      // the process boundary — a real child, and a watch on the runtime directory.
      const started = await startHost({
        binaryPath: input.hostBinaryPath,
        dataRoot: input.dataRoot,
        process: {
          launch: (launch) => input.spawnHost(launch.command, [...launch.args], { env: launch.environment }),
          awaitPublication: (pid) =>
            waitForPublicationOf(
              {
                directory,
                readPublished: () => readPublishedFrom(directory),
                ...(input.startHostTimeoutMs === undefined ? {} : { timeoutMs: input.startHostTimeoutMs }),
              },
              pid,
            ),
        },
        // The same handshake discovery performs, so a stale record whose pid a new child inherited is not
        // reported as `owned`: §Runtime directory keeps identity in the handshake, not in the publication.
        identify: async (origin) => (await askHello(origin))?.instanceId,
      });
      // A start that failed is a workspace with no data. Throwing here is what `attachPlanOf` reads as
      // `none`; an origin nothing listens on would read as a broken host instead.
      if (started === undefined) throw new Error("startHost: the host did not publish an endpoint");
      ownedStop = started.stop;
      return { origin: started.origin, instanceId: started.instanceId };
    },
    stopHost: async () => {
      // Only the child this shell started has a handle. An attached host belongs to another client, and
      // a shell that "stopped" it would be ending work it never began.
      const stop = ownedStop;
      if (stop === undefined) return false;
      const stopped = stop();
      if (stopped) ownedStop = undefined;
      return stopped;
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
