import { describe, expect, it } from "vitest";
import { discoverHost } from "../../../desktop/src/host-discovery.js";

/**
 * `docs/desktop-app.md` §Host discovery and ownership: "Discovery reads the private runtime
 * directory and returns the published origin; it never assumes `4511` and never starts a
 * second host while a live lease exists."
 *
 * The second half is the one that costs a user work: starting a host next to a running one
 * gives two owners for one data root, and the executions the first one was running are no
 * longer the ones the window is watching.
 */
describe("discoverHost", () => {
  it("returns the published origin rather than a default port", async () => {
    const found = await discoverHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:39271", instanceId: "instance-a" }),
      leaseIsLive: async () => true,
    });

    expect(found).toEqual({ origin: "http://127.0.0.1:39271", instanceId: "instance-a", ownership: "attached" });
  });

  it("reports nothing when no host published an endpoint", async () => {
    // Nothing published is not a reason to invent one: the caller decides whether to start a
    // host, and the contract gives that decision to an explicit action.
    const found = await discoverHost({
      readPublished: async () => undefined,
      leaseIsLive: async () => false,
    });

    expect(found).toBeUndefined();
  });

  it("does not report a host whose lease is not live", async () => {
    // A published file outlives a crashed host. Answering with its origin attaches the window
    // to a port nothing is serving, and the first request fails for a reason the user cannot
    // act on.
    const found = await discoverHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:39271", instanceId: "instance-a" }),
      leaseIsLive: async () => false,
    });

    expect(found).toBeUndefined();
  });

  it("calls the found host attached, so closing the window leaves it running", async () => {
    // The ownership word is what the quit path reads: an `attached` host is not this
    // application's to stop, so quitting must not stop it.
    const found = await discoverHost({
      readPublished: async () => ({ origin: "http://127.0.0.1:39271", instanceId: "instance-a" }),
      leaseIsLive: async () => true,
    });

    expect(found?.ownership).toBe("attached");
  });

  it("answers once, without starting anything", async () => {
    // Discovery is a read. A version that started a host when it found none would make
    // launching the application a mutation of the data root, and the contract keeps that
    // behind an explicit action.
    const started: string[] = [];
    await discoverHost({
      readPublished: async () => undefined,
      leaseIsLive: async () => false,
      startHost: async () => void started.push("started"),
    });

    expect(started).toEqual([]);
  });
});
