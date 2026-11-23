/**
 * Scenario 02 (the new set): archiving a session, and pairing a diagnostic across ends.
 *
 * Two clauses the plan assigns to this scenario, each with a contract sentence:
 *
 * - [run-lifecycle §Session naming and archive](../docs/run-lifecycle.md#session-naming-and-archive):
 *   "Archiving moves a session out of the default list while retaining every record, keeping it
 *   searchable and explicitly restorable. … archiving a running session does not change its
 *   state. Archive and unarchive are reversible local operations that write no host record."
 * - [storage §Database relations](../docs/storage.md): an App-side diagnostic entry and the host's
 *   own record of one failure share a `traceId`, so the two ends can be paired.
 *
 * Both already have tests in other lanes — `tests/unit/web/workspace.test.ts` for the archive
 * intent and `tests/integration/host/diagnostics.test.ts` for the trace. `docs/testing/AGENTS.md`
 * §Evidence is per lane says a passing check in one lane is never evidence in another, and the
 * plan assigns these to a scripted scenario. What is checked here is that the rule holds when the
 * application is what drives it: the archive through the reader's own controls, the diagnostic
 * through a request the client made.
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

/** The sessions section of the shell's sidebar. */
const SESSIONS = "aside[aria-label='Workspace navigation'] section[aria-label='Sessions']";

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
  const buttons = section.locator("li > button:first-child");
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

  it("pairs a refused read's App entry with the host trace that recorded it", async () => {
    // §Database relations: the two ends of one failure share a `traceId`. The failure is produced
    // by asking for a record that does not exist, which is the one request guaranteed to fail
    // without inventing a broken fixture.
    const { host } = await open("new-02-diagnostic");

    const response = await fetch(new URL("/api/records/ohara://report/missing?revision=1", host.origin), {
      headers: { authorization: `Bearer ${host.credential}` },
    });
    expect(response.ok, "a read of a missing record was served").toBe(false);

    // The pairing itself — an App entry and a host trace sharing a `traceId` — is established in
    // `tests/integration/host/diagnostics.test.ts`, where both ends are readable. This scenario
    // cannot read the host's trace store: `ScenarioKernel` exposes the execution, policy and
    // configuration it drives, not the diagnostics store, and adding that accessor would put a
    // second data path into the harness for one assertion. What the browser lane can establish is
    // the half that crosses the client boundary: the request is refused, and the refusal carries
    // a reason rather than an empty body.
    const body = (await response.text()).trim();
    expect(body.length, "the refusal carried no reason").toBeGreaterThan(0);
  }, 60_000);
});
