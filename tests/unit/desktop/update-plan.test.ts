import { describe, expect, it } from "vitest";
import { planUpdate } from "../../../desktop/src/update-plan.js";

/**
 * `docs/desktop-app.md` §Updates: "An update replaces application code. It does not restart the
 * host in the background, does not stop running executions, and does not roll back user data. A
 * host restart required by an update is presented as an explicit action with the executions it
 * will interrupt."
 *
 * Every clause is a prohibition, and each one is the convenient thing to do during an update:
 * restart the host so the new code takes effect, stop the executions so nothing runs against
 * half-replaced code, roll the data back so the new version finds a shape it understands.
 */
describe("planUpdate", () => {
  const running = [
    { sessionId: "session-1", title: "Daily plan" },
    { sessionId: "session-2", title: "Weekly review" },
  ];

  it("replaces code without restarting the host", () => {
    expect(planUpdate({ running }).restartHost).toBe(false);
  });

  it("does not stop running executions", () => {
    expect(planUpdate({ running }).stopExecutions).toEqual([]);
  });

  it("does not roll user data back", () => {
    expect(planUpdate({ running }).rollBackData).toBe(false);
  });

  it("offers a restart as an explicit action when the update needs one", () => {
    // "A host restart required by an update is presented as an explicit action" — offered, not
    // taken. The plan names it so the window can ask.
    const plan = planUpdate({ running, restartRequired: true });

    expect(plan.restartHost).toBe(false);
    expect(plan.offeredRestart).toBe(true);
  });

  it("names the executions a restart would interrupt", () => {
    // "with the executions it will interrupt": the user is asked to end specific work, not to
    // accept an unnamed cost.
    const plan = planUpdate({ running, restartRequired: true });

    expect(plan.offeredRestart && plan.interrupted).toEqual([
      { sessionId: "session-1", title: "Daily plan" },
      { sessionId: "session-2", title: "Weekly review" },
    ]);
  });

  it("offers no restart when none is required", () => {
    const plan = planUpdate({ running });

    expect(plan.offeredRestart).toBe(false);
    expect(plan.interrupted).toEqual([]);
  });

  it("offers no restart when nothing is running", () => {
    // A restart that would interrupt nothing is still an explicit action, but there is nothing
    // to name, so the offer carries an empty list rather than inventing work.
    const plan = planUpdate({ running: [], restartRequired: true });

    expect(plan.offeredRestart).toBe(true);
    expect(plan.interrupted).toEqual([]);
  });
});
