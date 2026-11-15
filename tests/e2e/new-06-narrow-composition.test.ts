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
    await lane.page.waitForSelector("section[aria-label]", { timeout: 10_000 });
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
    return lane.page.locator('section[aria-label^="Region with"], section[aria-label="Empty region"]:visible').evaluateAll(
      (sections) => sections.filter((section) => section.checkVisibility()).length,
    );
  }

  it("shows one column when narrow and both when wide, without touching the saved arrangement", async () => {
    const lane = await arrangeNarrow();
    const saved = await lane.page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.includes("workspace"));
      return key === undefined ? null : localStorage.getItem(key);
    });

    expect(await visibleRegions(lane), "the wide window did not show both columns").toBe(2);
    lane.record("wide window", { regions: 2 });
    await lane.capture("wide-both-columns");

    // Chromium's `lg` breakpoint is 64rem, so 720px is below it.
    await lane.resize({ width: 720, height: 800 });
    await expect.poll(() => visibleRegions(lane), { timeout: 10_000 })
      .toBe(1);
    lane.record("narrow window", { regions: 1 });
    await lane.capture("narrow-single-column");

    await lane.resize({ width: 1280, height: 800 });
    await expect.poll(() => visibleRegions(lane), { timeout: 10_000 })
      .toBe(2);
    lane.record("widened again", { regions: 2 });
    await lane.capture("widened-restored");

    const savedAfter = await lane.page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.includes("workspace"));
      return key === undefined ? null : localStorage.getItem(key);
    });
    expect(savedAfter, "resizing the window rewrote the saved arrangement").toBe(saved);

    await lane.flush();
  }, 60_000);

  it("keeps a column the reader split off, however narrow the window is", async () => {
    // `docs/app-experience.md` §Default composition makes the collapse the right
    // region's, not every right-hand branch's. The reader's own split is not that
    // region, so widening or narrowing must not take it away.
    const lane = await arrangeNarrow();
    const before = await visibleRegions(lane);

    await lane.page.getByLabel("Split region to the right").first().click();
    await expect.poll(() => visibleRegions(lane), { timeout: 10_000 }).toBe(before + 1);
    lane.record("split a column off", { regions: before + 1 });
    await lane.capture("split-three-columns");

    await lane.resize({ width: 720, height: 800 });
    // The reader's column is still there; what folded away is the default
    // composition's documents column.
    await expect.poll(() => visibleRegions(lane), { timeout: 10_000 }).toBe(before);
    lane.record("narrow after the split", { regions: before });
    await lane.capture("narrow-keeps-the-split");

    await lane.flush();
  }, 60_000);
});
