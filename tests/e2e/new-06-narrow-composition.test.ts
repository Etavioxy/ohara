import { afterAll, describe, expect, it } from "vitest";
import { ScenarioHost } from "../../src/scenarios/scenario-host.js";
import { builtAssets, openBrowserLane, type BrowserLane } from "./browser-lane.js";

/**
 * The narrow-window composition, observed in a resized window.
 *
 * `docs/app-experience.md` §Default composition: "The right region collapses as
 * the window narrows and the workspace becomes a single column, with the current
 * view taking the available width." The saved arrangement keeps both regions, so
 * the collapse is a rendering rule and the only way to see it is to resize a real
 * window and read what is on screen.
 *
 * The rule is the *default composition's* documents column: the second branch of
 * the window's own split. A column the reader creates by splitting is nested
 * inside a region, so narrowing the window must leave it alone — an arrangement
 * the reader asked for is not one the shell may take away.
 */
/** A saved arrangement's region, whether or not it holds a view. */
const REGION_SELECTOR = 'section[aria-label^="Region with"], section[aria-label="Empty region"]';

describe("scenario 06: the narrow-window composition", () => {
  const hosts: ScenarioHost[] = [];
  const lanes: BrowserLane[] = [];

  afterAll(async () => {
    for (const lane of lanes) await lane.close();
    for (const host of hosts) await host.close();
  });

  async function arrangeNarrow(): Promise<BrowserLane> {
    const host = await ScenarioHost.open({
      packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
    });
    hosts.push(host);
    const lane = await openBrowserLane({
      url: host.workspaceUrl(), directory: "new-06-narrow-composition", viewport: { width: 1280, height: 800 },
    });
    lanes.push(lane);
    // Wait for what the checks count, not for any labelled section: the session
    // surface and the trajectory dialog carry labels too, and they are not
    // regions of the saved arrangement.
    await lane.page.waitForSelector(REGION_SELECTOR, { timeout: 10_000 });
    return lane;
  }

  /**
   * The tab regions on screen.
   *
   * A region names itself "Region with N views" or "Empty region"
   * ([`WorkspaceLayout.svelte`](../../../app/render/components/WorkspaceLayout.svelte)),
   * so the count is of those and nothing else — a bare `section[aria-label]`
   * would also count the session surface and the trajectory dialog.
   */
  function visibleRegions(lane: BrowserLane): Promise<number> {
    return lane.page.locator(REGION_SELECTOR).evaluateAll(
      (sections) => sections.filter((section) => section.checkVisibility()).length,
    );
  }

  it("shows one column when narrow and both when wide again, without a reload", async () => {
    // The saved arrangement keeps both regions, so restoring them must not need
    // the reader to restore anything: the same page goes narrow and wide again
    // and the second column comes back on its own. The observation is the region
    // count on screen, not a stored snapshot — this build keeps the workspace in
    // memory, and asserting over a store it does not have would be an assertion
    // about nothing.
    const lane = await arrangeNarrow();

    expect(await visibleRegions(lane), "the wide window did not show both columns").toBe(2);
    lane.record("wide window", { regions: 2 });
    await lane.capture("wide-both-columns");

    // Chromium's `lg` breakpoint is 64rem, so 720px is below it. A viewport width
    // reaches the page as a media query, and reading visibility flushes style, so
    // the count below is of the layout the new width produced — the collapse is
    // not an application state change that could arrive later.
    await lane.resize({ width: 720, height: 800 });
    expect(await visibleRegions(lane), "the narrow window did not collapse to one column").toBe(1);
    lane.record("narrow window", { regions: 1 });
    await lane.capture("narrow-single-column");

    await lane.resize({ width: 1280, height: 800 });
    expect(await visibleRegions(lane), "the widened window did not restore the column").toBe(2);
    lane.record("widened again", { regions: 2 });
    await lane.capture("widened-restored");

    await lane.flush();
  }, 60_000);

  it("keeps a column the reader split off, however narrow the window is", async () => {
    // `docs/app-experience.md` §Default composition makes the collapse the right
    // region's, not every right-hand branch's. The reader's own split is not that
    // region, so widening or narrowing must not take it away.
    const lane = await arrangeNarrow();

    // The default composition is two regions wide, so a split makes three and a
    // narrowing takes one away. Both numbers are stated rather than read from the
    // page first: an expectation computed from the page under test is satisfied by
    // a page that never rendered anything.
    expect(await visibleRegions(lane), "the default composition was not two regions").toBe(2);

    await lane.page.getByLabel("Split region to the right").first().click();
    // The split is a client-side layout change, so the third region appearing is
    // the event to wait for. Waiting for that element is the gate; the count
    // below is then an assertion about what is on screen rather than a question
    // asked until the answer happens to be right.
    await lane.page.locator(REGION_SELECTOR).nth(2).waitFor({ state: "visible", timeout: 10_000 });
    expect(await visibleRegions(lane), "the split did not add a region").toBe(3);
    lane.record("split a column off", { regions: 3 });
    await lane.capture("split-three-columns");

    await lane.resize({ width: 720, height: 800 });
    // The reader's column is still there; what folded away is the default
    // composition's documents column, which is one region.
    expect(await visibleRegions(lane), "narrowing took the reader's column as well").toBe(2);
    lane.record("narrow after the split", { regions: 2 });
    await lane.capture("narrow-keeps-the-split");

    await lane.flush();
  }, 60_000);
});
