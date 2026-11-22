import { describe, expect, it } from "vitest";
import { discoverHost } from "../../../desktop/src/host-discovery.js";

/**
 * `docs/desktop-app.md` §Host discovery and ownership: "Discovery reads the private runtime
 * directory and returns the published origin; it never assumes `4511` and never starts a second
 * host while a live lease exists."
 *
 * and `docs/host-connection-protocol.md` §Publication: "Certificate failure, origin mismatch and
 * host-identity change block connection rather than offering silent downgrade."
 *
 * The second sentence is the one that was missing. A published endpoint with a live lease is a
 * *candidate*, not a host this application may attach to: the runtime directory records the
 * `instanceId` the last process wrote, and a process that reused the directory after a restart
 * has a different one. Returning it would attach the window to a host whose identity the shell
 * never verified — the silent downgrade the protocol forbids.
 */
describe("discoverHost", () => {
  const endpoint = {
    origin: "http://127.0.0.1:39271",
    instanceId: "instance-a",
    hostId: "host-1",
  };

  const deps = {
    readPublished: async () => ({ ...endpoint }),
    leaseIsLive: async () => true,
    /** The hello a live host answers, which is what makes the endpoint a host. */
    hello: async () => ({ instanceId: "instance-a", hostId: "host-1", protocol: 1 }),
  };

  it("returns the published origin rather than a default port", async () => {
    const found = await discoverHost(deps);

    expect(found).toEqual({
      origin: "http://127.0.0.1:39271",
      instanceId: "instance-a",
      hostId: "host-1",
      ownership: "attached",
    });
  });

  it("reports nothing when no host published an endpoint", async () => {
    expect(await discoverHost({ ...deps, readPublished: async () => undefined })).toBeUndefined();
  });

  it("reports nothing when the lease is not live", async () => {
    // A published file outlives a crashed process, and its origin attaches the window to a port
    // nothing serves.
    expect(await discoverHost({ ...deps, leaseIsLive: async () => false })).toBeUndefined();
  });

  it("reports nothing when the host answers with a different instance", async () => {
    // "host-identity change block connection rather than offering silent downgrade": the file
    // names an instance, the live host reports another, so the file is stale and the endpoint is
    // not the host the directory described.
    const found = await discoverHost({
      ...deps,
      hello: async () => ({ instanceId: "instance-b", hostId: "host-1", protocol: 1 }),
    });

    expect(found).toBeUndefined();
  });

  it("reports nothing when the host answers with a different identity", async () => {
    // The `hostId` is stable across restarts; a different one is a different host, and attaching
    // would show one host's work under another's name.
    const found = await discoverHost({
      ...deps,
      hello: async () => ({ instanceId: "instance-a", hostId: "host-2", protocol: 1 }),
    });

    expect(found).toBeUndefined();
  });

  it("reports nothing when the host does not answer at all", async () => {
    // A live lease with an unreachable endpoint is the case a lease check alone cannot see.
    const found = await discoverHost({
      ...deps,
      hello: async () => undefined,
    });

    expect(found).toBeUndefined();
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
