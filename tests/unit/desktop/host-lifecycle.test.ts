import { describe, expect, it } from "vitest";
import { planQuit, planStopHost } from "../../../desktop/src/host-lifecycle.js";

/**
 * `docs/desktop-app.md` §Host discovery and ownership:
 *
 * | State | Closing the window | Quitting the application |
 * | `owned` | Execution continues | Execution continues; the host is stopped only by an explicit action |
 * | `attached` | Execution continues | Execution continues; the host is untouched |
 *
 * and: "Quitting the application and stopping the host are separate actions. The quit path never
 * stops a host implicitly, and the stop-host action names the executions it will interrupt before
 * it runs."
 *
 * The two rows differ in one cell — an owned host may be stopped, an attached one may not — and
 * that cell is where a quit path quietly gains the ability to end someone's work.
 */
describe("planQuit", () => {
  const running = [{ sessionId: "session-1", title: "Daily plan" }];

  it("never stops a host it owns, even though it could", () => {
    // The table's owned row: "the host is stopped only by an explicit action". Owning a host is
    // permission to stop it later, not during quit.
    expect(planQuit({ ownership: "owned", running }).stopHost).toBe(false);
  });

  it("never stops a host it merely attached to", () => {
    expect(planQuit({ ownership: "attached", running }).stopHost).toBe(false);
  });

  it("leaves execution running in both rows", () => {
    // Both rows say "Execution continues"; there is no ownership under which quitting ends work.
    expect(planQuit({ ownership: "owned", running }).stopExecutions).toEqual([]);
    expect(planQuit({ ownership: "attached", running }).stopExecutions).toEqual([]);
  });

  it("offers stopping an owned host as the action that would end this work", () => {
    // The user quitting while something runs should be able to see what is still running, so
    // the offer is concrete rather than a warning.
    const plan = planQuit({ ownership: "owned", running });

    expect(plan.offeredStop).toBe(true);
    expect(plan.interrupted).toEqual([{ sessionId: "session-1", title: "Daily plan" }]);
  });

  it("offers no stop for a host it does not own", () => {
    // Stopping someone else's host is not an action this application may offer: it did not start
    // it, and another client may be using it.
    const plan = planQuit({ ownership: "attached", running });

    expect(plan.offeredStop).toBe(false);
    expect(plan.interrupted).toEqual([]);
  });
});

describe("planStopHost", () => {
  const running = [
    { sessionId: "session-1", title: "Daily plan" },
    { sessionId: "session-2", title: "Weekly review" },
  ];

  it("refuses to stop a host this application does not own", () => {
    expect(() => planStopHost({ ownership: "attached", running })).toThrow();
  });

  it("names every execution it will interrupt", () => {
    // "the stop-host action names the executions it will interrupt before it runs" — every one,
    // not the first: a user accepting the cost has to see all of it.
    expect(planStopHost({ ownership: "owned", running }).interrupted).toEqual([
      { sessionId: "session-1", title: "Daily plan" },
      { sessionId: "session-2", title: "Weekly review" },
    ]);
  });

  it("proceeds on an owned host once the cost is named", () => {
    const plan = planStopHost({ ownership: "owned", running });

    expect(plan.proceed).toBe(true);
  });

  it("proceeds on an owned host with nothing running", () => {
    expect(planStopHost({ ownership: "owned", running: [] }).proceed).toBe(true);
  });
  it("neither stops nor offers to stop anything when no host exists", () => {
    // `none` is not `attached` in disguise: there is no host, so the quit path has no explanation to give and
    // the stop action has nothing to name. It is the third answer rather than a borrowed one, per
    // `docs/desktop-app.md` §Host discovery and ownership.
    const plan = planQuit({ ownership: "none", running });

    expect(plan.stopHost).toBe(false);
    expect(plan.stopExecutions).toEqual([]);
    expect(plan.offeredStop).toBe(false);
    expect(plan.interrupted).toEqual([]);
    expect(() => planStopHost({ ownership: "none", running })).toThrow(/not owned/);
  });
});
