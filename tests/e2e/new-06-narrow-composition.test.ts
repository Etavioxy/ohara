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
/**
 * The two widths this lane compares, each named for where it sits relative to the
 * breakpoint.
 *
 * The number itself belongs to `docs/app-design-system.md` §Spacing, radius and
 * elevation, which names it once; these are widths to resize *to*, so they are the
 * document's number displaced to one side or the other rather than a second home
 * for it. `narrow-breakpoint.test.ts` keeps the number out of components.
 */
const WIDE = 1280;
const NARROW = 720;
const HEIGHT = 800;

/**
 * A region of the saved arrangement, holding views or not.
 *
 * Each region marks itself as one with a bare `data-region`
 * ([`WorkspaceLayout.svelte`](../../app/render/components/WorkspaceLayout.svelte)),
 * so this lane counts regions without depending on the human-readable label a
 * region happens to show. Renaming that label is a copy change and must not
 * decide whether the narrow composition holds.
 */
const REGION_SELECTOR = "[data-region]";

describe("new set 06: the narrow-window composition", () => {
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
      url: host.workspaceUrl(), directory: "new-06-narrow-composition", viewport: { width: WIDE, height: HEIGHT },
    });
    lanes.push(lane);
    // Wait for what the checks count: a region of the saved arrangement, which
    // names itself as one rather than being recognised by its text.
    await lane.page.waitForSelector(REGION_SELECTOR, { timeout: 10_000 });
    return lane;
  }

  /**
   * The tab regions on screen.
   *
   * Each region marks itself `data-region`
   * ([`WorkspaceLayout.svelte`](../../app/render/components/WorkspaceLayout.svelte)),
   * so the count is of regions and nothing else — the session surface and the
   * trajectory dialog are sections too, and a count of sections would include
   * them.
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

    const wide = await visibleRegions(lane);
    expect(wide, "the wide window did not show both columns").toBe(2);
    lane.record("wide window", { regions: wide });
    await lane.capture("wide-both-columns");

    // The width's one home is `docs/app-design-system.md` §Spacing, radius and
    // elevation: the narrow composition flips at the breakpoint named there. A viewport width
    // reaches the page as a media query, and reading visibility flushes style, so
    // the count below is of the layout the new width produced — the collapse is
    // not an application state change that could arrive later.
    await lane.resize({ width: NARROW, height: HEIGHT });
    const narrow = await visibleRegions(lane);
    expect(narrow, "the narrow window did not collapse to one column").toBe(1);
    lane.record("narrow window", { regions: narrow });
    await lane.capture("narrow-single-column");

    await lane.resize({ width: WIDE, height: HEIGHT });
    const widened = await visibleRegions(lane);
    expect(widened, "the widened window did not restore the column").toBe(2);
    lane.record("widened again", { regions: widened });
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
    const wide = await visibleRegions(lane);
    expect(wide, "the default composition was not two regions").toBe(2);

    // The control is found by what it does, not by the words it shows: this file
    // counts regions through `data-region` for the same reason, so renaming a
    // label cannot decide whether the composition rule holds.
    await lane.page.locator('[data-action="split-right"]').first().click();
    // The split is a client-side layout change, so the third region appearing is
    // the event to wait for. Waiting for that element is the gate; the count
    // below is then an assertion about what is on screen rather than a question
    // asked until the answer happens to be right.
    await lane.page.locator(REGION_SELECTOR).nth(2).waitFor({ state: "visible", timeout: 10_000 });
    const split = await visibleRegions(lane);
    expect(split, "the split did not add a region").toBe(3);
    lane.record("split a column off", { regions: split });
    await lane.capture("split-three-columns");

    await lane.resize({ width: NARROW, height: HEIGHT });
    // The reader's column is still there; what folded away is the default
    // composition's documents column, which is one region.
    const narrowed = await visibleRegions(lane);
    expect(narrowed, "narrowing took the reader's column as well").toBe(2);
    lane.record("narrow after the split", { regions: narrowed });
    await lane.capture("narrow-keeps-the-split");

    await lane.flush();
  }, 60_000);

  it("gives a region one tab stop and reaches its tabs with the arrows", async () => {
    // `docs/app-design-system.md`: "Tab order follows visual order within a region; a
    // region is one tab stop with roving focus inside it." The observation is the tab
    // order the browser reports, not the attributes the component happens to set: a
    // strip whose every tab and control were tabbable would be crossed step by step,
    // and the reader would tab through the region instead of past it.
    const lane = await arrangeNarrow();
    await lane.page.waitForSelector(REGION_SELECTOR, { timeout: 10_000 });

    // Pressed rather than read: the rule is about where Tab actually goes.
    //
    // "Inside" is the region's own element, not its tab list. A close or split control
    // belongs to the region and sits outside the strip, so classifying by the strip
    // would count that control as having left the region — the observation would be the
    // same whether the region had extra stops or not.
    const focused = (): Promise<{ role: string; text: string; region: number }> =>
      lane.page.evaluate(`(() => {
        const node = document.activeElement;
        const regions = [...document.querySelectorAll("[data-region]")];
        const listed = node?.closest("[data-region]");
        const index = listed === null || listed === undefined ? -1 : regions.indexOf(listed);
        return {
          role: node === null ? "none" : (node.getAttribute("role") ?? node.tagName.toLowerCase()),
          text: node?.textContent?.trim() ?? "",
          // Which region holds focus, by position: the region's own element decides it,
          // controls included.
          region: index,
        };
      })()`);

    /**
     * Presses Tab while focus stays on tabs of the strip.
     *
     * The count is what the contract is about: a reader should cross a tab strip in one
     * press. Listing elements that carry a `tabindex` would say what the component set;
     * pressing keys says what the browser does.
     */
    const pressTabsUntilNotTab = async (limit: number): Promise<{ role: string; text: string; region: number }[]> => {
      const visited: { role: string; text: string; region: number }[] = [];
      for (let press = 0; press < limit; press += 1) {
        await lane.page.keyboard.press("Tab");
        const at = await focused();
        if (at.role !== "tab") return visited;
        visited.push(at);
      }
      return visited;
    };
    // From the strip's own stop, which is the active tab: Tab is compared against the
    // element the sequential order actually visits.
    await lane.page.locator(REGION_SELECTOR).nth(0).locator('[role="tab"][tabindex="0"]').first().focus();
    lane.record("the region's stop begins at its active tab", { at: await focused() });

    // One Tab press moves the reader past the strip, because nothing else in the strip
    // is a stop; the arrows are what reach the other tabs. The strip is the unit the
    // contract names — "a region is one tab stop with roving focus inside it" — so the
    // observation is that focus left the tab list, not that it left the region: content
    // inside the region is that content's own stop.
    const start = await focused();
    expect(start.role).toBe("tab");
    const regionIndex = start.region;
    expect(regionIndex, "focus did not start inside a region").toBeGreaterThanOrEqual(0);
    await lane.page.keyboard.press("Tab");
    const next = await focused();
    expect(next.role, "Tab stayed on a tab of the same strip").not.toBe("tab");
    expect(next.region, "Tab left the region entirely").toBe(regionIndex);
    lane.record("Tab leaves the strip in one press", { start, next });

    // Crossing the strip by pressing keys: a strip whose every tab and control were a
    // stop would take several presses, which is the shape the contract rules out.
    await lane.page.locator(REGION_SELECTOR).nth(0).locator('[role="tab"][tabindex="0"]').first().focus();
    const crossed = await pressTabsUntilNotTab(12);
    lane.record("tabs crossed before leaving the strip", { stops: crossed.length, visited: crossed });
    expect(crossed.length, "the strip took several presses to cross").toBe(0);

    // Inside it, the arrows reach the other tabs without another stop, and wrap at both
    // ends so neither edge is a dead end. Both directions are asserted: reaching the
    // last tab from the first only shows the left edge, and one step right afterwards
    // is ordinary adjacency rather than the right edge.
    const tabs = lane.page.locator(REGION_SELECTOR).nth(0).locator('[role="tab"]');
    const count = await tabs.count();
    expect(count, "the region has no second tab to move to").toBeGreaterThan(1);
    const labelOf = async (index: number): Promise<string> =>
      ((await tabs.nth(index).textContent()) ?? "").trim();

    // First tab, ArrowLeft: the left edge wraps to the last tab.
    await tabs.first().focus();
    await lane.page.keyboard.press("ArrowLeft");
    const leftWrapped = await focused();
    expect(leftWrapped.text).toBe(await labelOf(count - 1));

    // Last tab, ArrowRight: the right edge wraps back to the first.
    await tabs.nth(count - 1).focus();
    await lane.page.keyboard.press("ArrowRight");
    const rightWrapped = await focused();
    expect(rightWrapped.text).toBe(await labelOf(0));
    lane.record("arrows wrap at both edges", { leftWrapped, rightWrapped });

    // The strip handles the arrows, so they do not scroll the page out from under the
    // reader. Observing that needs a page that can scroll: the application lays itself
    // out to the viewport, so on this window there is nothing to move and an unchanged
    // `scrollY` means nothing either way. The capability is reported as unsupported
    // rather than asserted over a zero, and no unconditional comparison follows — a
    // check that cannot exercise the behaviour must not pass on a weaker substitute.
    const scrollable = await lane.page.evaluate<boolean>(
      "document.documentElement.scrollHeight > window.innerHeight",
    );
    const beforeArrow = scrollable
      ? await (async () => {
          await tabs.first().focus();
          await lane.page.evaluate("window.scrollTo(0, 40)");
          return lane.page.evaluate<number>("window.scrollY");
        })()
      : 0;
    lane.record("arrow scroll while focused in the strip", {
      status: scrollable && beforeArrow > 0 ? "checked" : "unsupported",
      reason: scrollable ? "the page could not be scrolled" : "the page has no overflow",
      beforeArrow,
    });
    if (scrollable && beforeArrow > 0) {
      await lane.page.keyboard.press("ArrowRight");
      const afterArrow = await lane.page.evaluate<number>("window.scrollY");
      // The handler called `preventDefault`, so the position is unchanged: without it an
      // arrow on a scrolled page moves the viewport.
      expect(afterArrow).toBe(beforeArrow);
    }

    await lane.flush();
  }, 60_000);
});
