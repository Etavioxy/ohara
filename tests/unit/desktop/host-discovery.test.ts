import { describe, expect, it } from "vitest";
import { discoverHost } from "../../../desktop/src/host-discovery.js";

/**
 * `docs/desktop-app.md` §Host discovery and ownership: "Discovery reads the private runtime
 * directory and returns the published origin; it never assumes `4511` and never starts a second
 * host while a live lease exists."
 *
 * `docs/host-connection-protocol.md` §Discovery: "An unavailable endpoint requires lease/liveness
 * reconciliation before another host is started." §Negotiation: a host reports a protocol version
 * and capabilities, and a major mismatch blocks.
 *
 * The fixtures below are the host's **real** shapes, taken from `src/host/endpoint.ts` and
 * `src/host/server.ts` `#handleHostHello`. Earlier versions of this file used a `host.json` with a
 * `hostId` in it and a numeric `protocol`, which matched the parser and no host: every unit test
 * passed while discovery could not have found anything.
 */
describe("discoverHost", () => {
  /** `src/host/endpoint.ts` writes this, under the name `endpoint.json`. */
  const published = { origin: "http://127.0.0.1:39271", instanceId: "instance-a", pid: 4242 };
  /** `src/host/server.ts` `#handleHostHello` answers this. */
  const hello = {
    instanceId: "instance-a",
    hostId: "host-1",
    protocol: { major: 1, minor: 0 },
    capabilities: ["run_control", "observe"],
  };

  const deps = {
    readPublished: async () => ({ ...published }),
    leaseIsLive: async () => true,
    hello: async () => ({ ...hello }),
  };

  it("returns the published origin and the identity the hello reports", async () => {
    // `hostId` comes from the hello: the publication does not carry one.
    expect(await discoverHost(deps)).toEqual({
      origin: "http://127.0.0.1:39271",
      instanceId: "instance-a",
      pid: 4242,
      hostId: "host-1",
      ownership: "attached",
    });
  });

  it("reports nothing when no host published an endpoint", async () => {
    expect(await discoverHost({ ...deps, readPublished: async () => undefined })).toBeUndefined();
  });

  it("reports nothing when the lease is not live", async () => {
    // A publication outlives a crashed process, and its origin attaches the window to a port
    // nothing serves.
    expect(await discoverHost({ ...deps, leaseIsLive: async () => false })).toBeUndefined();
  });

  it("reports nothing when the host answers with a different instance", async () => {
    // The file names an instance, the live host reports another: the file is stale.
    const found = await discoverHost({
      ...deps,
      hello: async () => ({ ...hello, instanceId: "instance-b" }),
    });

    expect(found).toBeUndefined();
  });

  it("reports nothing when the host does not answer at all", async () => {
    // A live lease with an unreachable endpoint is what a lease check alone cannot see.
    expect(await discoverHost({ ...deps, hello: async () => undefined })).toBeUndefined();
  });

  it("reports nothing when the host speaks a different protocol major", async () => {
    // §Negotiation: a different major version is a different conversation, not a subset. A minor
    // difference is added behaviour and does not block.
    const found = await discoverHost({
      ...deps,
      hello: async () => ({ ...hello, protocol: { major: 2, minor: 0 } }),
    });

    expect(found).toBeUndefined();
  });

  it("accepts a higher minor version of the same major", async () => {
    const found = await discoverHost({
      ...deps,
      hello: async () => ({ ...hello, protocol: { major: 1, minor: 7 } }),
    });

    expect(found?.ownership).toBe("attached");
  });

  it("calls the found host attached, so closing the window leaves it running", async () => {
    expect((await discoverHost(deps))?.ownership).toBe("attached");
  });

  it("answers once, without starting anything", async () => {
    const started: string[] = [];
    await discoverHost({ ...deps, readPublished: async () => undefined, startHost: async () => void started.push("x") });

    expect(started).toEqual([]);
  });
});
