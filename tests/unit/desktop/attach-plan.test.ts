import { describe, expect, it } from "vitest";
import { attachPlanOf } from "../../../desktop/src/host-runtime.js";
import { discoverHost } from "../../../desktop/src/host-discovery.js";

/**
 * Starting a host when there is none, and attaching when there is.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`; a
 * host discovered already running is `attached`." The table's two rows differ in exactly one place —
 * whether the application may stop the host — and both rows say execution continues on quit.
 *
 * The rule that matters here is the one that would otherwise be silent: a shell that started a second
 * host beside a live one would have two writers on one database, which `docs/storage.md` forbids by
 * lease. So the plan is decided from the discovery result, not from whether the start button was pressed.
 */
describe("what the shell does when it has no host", () => {
  it("attaches to a host that is already running rather than starting one", async () => {
    const started: string[] = [];
    const plan = await attachPlanOf({
      discover: async () =>
        await discoverHost({
          readPublished: async () => ({ origin: "http://127.0.0.1:4511", instanceId: "instance-1", pid: 100 }),
          leaseIsLive: async () => true,
          hello: async () => ({ instanceId: "instance-1", hostId: "host-1", protocol: { major: 1, minor: 0 } }),
        }),
      start: async () => {
        started.push("started");
        return { origin: "http://127.0.0.1:4511", instanceId: "instance-1" };
      },
    });

    expect(plan.ownership).toBe("attached");
    expect(plan.origin).toBe("http://127.0.0.1:4511");
    // The point of the check: the start path was not taken. A plan that reported `attached` after
    // starting a host would satisfy the word and violate the lease.
    expect(started).toEqual([]);
  });

  it("starts one, and calls it owned, when discovery finds nothing", async () => {
    const plan = await attachPlanOf({
      discover: async () => undefined,
      start: async () => ({ origin: "http://127.0.0.1:4511", instanceId: "instance-2" }),
    });

    expect(plan.ownership).toBe("owned");
    expect(plan.origin).toBe("http://127.0.0.1:4511");
  });

  it("reports nothing when the start itself fails, rather than an origin that is not there", async () => {
    // A start that failed is a workspace with no data. Returning the intended origin would make every
    // request go to a port nothing is listening on, which reads as a broken host rather than a failed
    // launch.
    const plan = await attachPlanOf({
      discover: async () => undefined,
      start: async () => {
        throw new Error("the host binary is missing");
      },
    });

    expect(plan).toEqual({ ownership: "none" });
  });
});
