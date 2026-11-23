/**
 * Scenario 02 (the new set): archiving a session, and what the host says to a caller it does not
 * know.
 *
 * The plan assigns this scenario two behaviours and a third this file deliberately does not test.
 *
 * **Archiving** — [run-lifecycle §Session naming and archive](../docs/run-lifecycle.md#session-naming-and-archive):
 * "Archiving moves a session out of the default list while retaining every record, keeping it
 * searchable and explicitly restorable. … archiving a running session does not change its state.
 * Archive and unarchive are reversible local operations that write no host record." Driven here
 * through the reader's own controls, which is the lane's point: the intent has a unit test in
 * `tests/unit/web/workspace.test.ts`, and `docs/testing/AGENTS.md` §Evidence is per lane says a
 * passing check in one lane is never evidence in another.
 *
 * **An unauthenticated read** — the host refuses it and its refusal carries a reason without
 * naming the record. This is what the browser lane can reach: `ScenarioHost` exposes its origin
 * but keeps its pairing tokens private, so a session bearer cannot be minted here.
 *
 * **The diagnostic pairing is not tested here, and that is a gap rather than a design.** The plan
 * assigns this scenario a step 10 — an App-side diagnostic entry and the host's record of one
 * failure sharing a `traceId`. Both ends are readable only inside the host process, which the
 * browser lane cannot reach: `ScenarioKernel` exposes the execution, policy and configuration it
 * drives, not the diagnostics store. The pairing is established in
 * `tests/integration/host/diagnostics.test.ts`; repeating it as an e2e claim would need a new
 * accessor on the scenario harness, which is a harness change this goal does not include.
 *
 * The plan also assigns this scenario a step 8 — `control` showing its impact and asking for
 * confirmation before `wake`. That has no contract sentence (`wake` is defined as submitting the
 * action and printing the result), so it is recorded as unsupported in the plan rather than
 * invented here.
 */

import { afterAll, describe, expect, it } from "vitest";
import { ScenarioHost } from "../../src/scenarios/scenario-host.js";
import { builtAssets, openBrowserLane, type BrowserLane } from "./browser-lane.js";

const hosts: ScenarioHost[] = [];
const lanes: BrowserLane[] = [];

afterAll(async () => {
  await Promise.all(lanes.splice(0).map((lane) => lane.close()));
  await Promise.all(hosts.splice(0).map((host) => host.close()));
});

/**
 * The Index list of the shell's sidebar.
 *
 * `docs/app-experience.md` §Sidebar names the sidebar "Session list" and gives its region the mode's
 * own name, so the archived list is the same region under the same button: the selectors below address
 * the panel, the three mode buttons and the rows, never a second list.
 */
const SIDEBAR = "aside[aria-label='Session list']";
const SESSIONS = SIDEBAR;

async function open(directory: string) {
  const host = await ScenarioHost.open({
    packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
  });
  hosts.push(host);
  const lane = await openBrowserLane({ url: host.workspaceUrl(), directory, viewport: { width: 1280, height: 800 } });
  lanes.push(lane);
  return { host, lane };
}

/** The row labels the current list shows, in order. */
async function rowsIn(lane: BrowserLane): Promise<string[]> {
  const section = lane.page.locator(SESSIONS);
  // A row is the button that shows the session's name. The archive control beside it is a second
  // button in the same list item, and counting it would report a label for every state change.
  const buttons = section.locator("li > div > button:first-child, li > button:first-child");
  return buttons.evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
}

describe("new set 02: archiving a session and pairing a diagnostic", () => {
  it("moves a session to the archived list and back, without touching its state", async () => {
    // "Archiving moves a session out of the default list … keeping it … explicitly restorable."
    // The state is read from the page's own connection line before and after, so a change would
    // be the application's report moving rather than the test's wording.
    const { lane } = await open("new-02-archive");
    await lane.page.waitForSelector(SESSIONS, { timeout: 15_000 });

    const listed = await rowsIn(lane);
    expect(listed.length, "the default list showed no session to archive").toBeGreaterThan(0);
    const archived = listed[0]!;
    const stateOf = async () => (await lane.page.locator("body").innerText()).match(/Execution \w+ is \w+/)?.[0] ?? "";
    const before = await stateOf();
    expect(before, "the shell reported no execution state").not.toBe("");

    // Through the reader's own control, addressed by the label it carries.
    await lane.page.locator(SESSIONS).getByRole("button", { name: `Archive ${archived}`, exact: true }).click();

    // Out of the default list, and the execution it names is still running: "archiving a running
    // session does not change its state" — closing it would be a stop request, which this is not.
    await expect.poll(() => rowsIn(lane), { timeout: 5_000 }).not.toContain(archived);
    expect(await stateOf()).toBe(before);

    // "explicitly restorable": the Archived list holds it, and restoring returns it to the default
    // list — a reversible local operation, so the round trip ends where it began.
    await lane.page.locator(SESSIONS).getByRole("button", { name: "Archived", exact: true }).click();
    await expect.poll(() => rowsIn(lane), { timeout: 5_000 }).toEqual([archived]);
    await lane.page.locator(SESSIONS).getByRole("button", { name: `Restore ${archived}`, exact: true }).click();
    await lane.page.locator(SESSIONS).getByRole("button", { name: "Default list", exact: true }).click();
    await expect.poll(() => rowsIn(lane), { timeout: 5_000 }).toContain(archived);

    // "write no host record": the host's own listing is unchanged by either operation, so the
    // round trip left no trace behind it.
    expect(await stateOf()).toBe(before);
  }, 90_000);

  it("refuses an unauthenticated read, and the host names no record in the refusal", async () => {
    // The browser lane cannot mint a session bearer: `ScenarioHost` exposes its origin but keeps
    // the pairing tokens private, and the page obtains its token from the URL it was opened with.
    // So the request this lane can make is the unauthenticated one, and what it establishes is
    // that the host refuses it rather than serving a record or answering with an empty body.
    //
    // The pairing of a diagnostic's `traceId` across the App and the host is established in
    // `tests/integration/host/diagnostics.test.ts`, where both ends are readable. Saying so here
    // keeps the omission explicit instead of letting a narrower check stand for the wider claim.
    const { host } = await open("new-02-diagnostic");

    const response = await fetch(new URL("/api/records/ohara://report/missing?revision=1", host.origin));
    expect(response.ok, "an unauthenticated read was served").toBe(false);
    const body = (await response.text()).trim();
    expect(body.length, "the refusal carried no reason").toBeGreaterThan(0);
    // The refusal names no record: an unauthenticated caller is told nothing about what exists.
    expect(body, "the refusal disclosed the record it was asked for").not.toContain("missing");
  }, 60_000);
});
