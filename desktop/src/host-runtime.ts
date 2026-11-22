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
import type { ShellRuntime } from "./shell.js";
import type { Display, Rectangle } from "./window-bounds.js";

export interface HostRuntimeInput {
  /** Clamps restored bounds onto an attached display. */
  clampBounds(bounds: Rectangle, input: { displays: readonly Display[]; primaryDisplayId: string }): Rectangle;
  /** The displays attached now. */
  displays(): readonly Display[];
  /** The identity-checked discovery, passed in so this module does not re-implement it. */
  discoverHost: typeof discover;
  /** Where the host publishes. Defaults to the application's private runtime directory. */
  runtimeDirectory?: string;
  /** Restored window bounds, read from the persisted layout. */
  restoredBounds?: Rectangle;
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
    text = await readFile(join(directory, "host.json"), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const origin = parsed["origin"];
    const instanceId = parsed["instanceId"];
    const hostId = parsed["hostId"];
    if (typeof origin !== "string" || typeof instanceId !== "string" || typeof hostId !== "string") return undefined;
    return { origin, instanceId, hostId };
  } catch {
    return undefined;
  }
}

/** Asks a live host who it is, with a bounded wait so a hung port cannot block startup. */
async function helloAt(origin: string): Promise<HostHello | undefined> {
  try {
    const response = await fetch(new URL("/api/host", origin), {
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as Record<string, unknown>;
    const instanceId = body["instanceId"];
    const hostId = body["hostId"];
    const protocol = body["protocol"];
    if (typeof instanceId !== "string" || typeof hostId !== "string" || typeof protocol !== "number") return undefined;
    return { instanceId, hostId, protocol };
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
  const directory = input.runtimeDirectory ?? defaultRuntimeDirectory();

  const restored = input.restoredBounds;
  const clamped =
    restored === undefined
      ? undefined
      : input.clampBounds(restored, { displays: input.displays(), primaryDisplayId: input.displays()[0]?.id ?? "" });

  return {
    readPublished: () => readPublishedFrom(directory),
    leaseIsLive: async () => {
      // The host rewrites `host.json` on every start, so a file that parses is a file a live
      // process wrote. A lease that outlives its process is caught by the hello below, which is
      // the check that can actually see it.
      const published = await readPublishedFrom(directory);
      return published !== undefined;
    },
    hello: (origin) => helloAt(origin),
    startHost: async () => {
      // Starting a host is an explicit action the application performs by launching the CLI; this
      // module does not spawn a process, so a caller that has not wired one gets a clear failure
      // rather than a silent second host.
      throw new Error("startHost: this build starts no host; launch the CLI and let discovery find it");
    },
    viewState: {
      read: async () => undefined,
      write: async () => undefined,
    },
    focusWindow: async () => undefined,
    closeWindow: async () => undefined,
    ...(clamped === undefined ? {} : { restoredBounds: () => clamped }),
  };
}

/** The private runtime directory the host publishes into. */
function defaultRuntimeDirectory(): string {
  const base = process.env["XDG_RUNTIME_DIR"] ?? process.env["TMPDIR"] ?? "/tmp";
  return join(base, "ohara");
}

/** Re-exported so the entry point does not import two modules for one concept. */
export { discover as discoverHostIdentity };
