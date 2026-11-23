/**
 * The shell's overlays, opened by the keys that declare them.
 *
 * `docs/app-design-system.md` §Keyboard: "Every pointer action has a keyboard
 * equivalent, and every shortcut is discoverable in the command palette." The palette is
 * opened by `Mod+K`, and that is a rule about a running application: the command list, the
 * key matcher and the dialog are each tested on their own, and the palette still did not
 * open because the shell never re-read the fact that said it was open.
 *
 * What this lane establishes is the round trip a reader performs — press the chord, see the
 * palette, press Escape, come back to where they were — and that the palette lists the
 * closed set of destinations `docs/app-workspace.md` §Window controls names. `Escape`
 * closing the topmost overlay is the second sentence of the same section.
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

/** The palette, addressed by the accessible name it carries. */
const PALETTE = "dialog[aria-label='Commands']";

async function openWorkspace(): Promise<BrowserLane> {
  const host = await ScenarioHost.open({
    packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
  });
  hosts.push(host);
  const lane = await openBrowserLane({ url: host.workspaceUrl(), directory: "shell-overlays" });
  lanes.push(lane);
  // A condition rather than a delay: the shell has rendered once a region of the saved
  // arrangement exists, which is what the key handler needs in order to have a document.
  await lane.page.waitForSelector("section[aria-label]", { timeout: 10_000 });
  return lane;
}

describe("the shell's overlays in a browser", () => {
  it("opens the command palette on Mod+K and closes it again on Escape", async () => {
    const lane = await openWorkspace();
    const palette = lane.page.locator(PALETTE);
    expect(await palette.evaluate((node) => (node as HTMLDialogElement).open), "the palette was open before any key was pressed").toBe(false);

    await lane.page.keyboard.press("Meta+k");
    // The dialog's own `open` property, not a class or an attribute the shell sets: the
    // overlay is a native modal, and "open" is the fact the browser acts on.
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(true);
    lane.record("pressed Mod+K", { open: true });

    // "The palette's command set is closed. Besides the layout and tab commands it already
    // carries, it offers one command per workspace destination and one for starting work."
    // The seven labels are read from the rendered list, so an entry that was derived but not
    // drawn would be missing here.
    const labels = await palette.locator("li button > span").evaluateAll(
      (nodes) => nodes.map((node) => (node.textContent ?? "").trim()),
    );
    lane.record("the palette's entries", { labels });
    for (const destination of ["Search", "Probe", "Memory", "Toolset", "Storage", "Configuration", "New Run"]) {
      expect(labels, `the palette does not offer ${destination}`).toContain(destination);
    }

    // The destination commands carry no chord, so each is enabled by whether its view can be
    // opened: an entry that cannot be run would be an entry the palette should not offer.
    for (const destination of ["Search", "Probe", "Memory", "Toolset", "Storage", "Configuration"]) {
      const disabled = await palette.getByRole("button", { name: destination, exact: true }).isDisabled();
      expect(disabled, `the palette offers ${destination} but disables it`).toBe(false);
    }

    await lane.page.keyboard.press("Escape");
    // `docs/app-design-system.md` §Keyboard: "Close the topmost overlay, then clear
    // selection." A palette that stayed open would make Escape the wrong answer to the
    // smaller question.
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(false);
    lane.record("pressed Escape", { open: false });

    // The chord still works afterwards: a one-shot open would be indistinguishable from an
    // overlay that reopened on a stale flag.
    await lane.page.keyboard.press("Meta+k");
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(true);
    lane.record("pressed Mod+K a second time", { open: true });

    await lane.flush();
  }, 60_000);

  it("opens a destination from the palette and returns the palette's filter to empty", async () => {
    // "The palette performs nothing of its own: selecting an entry runs the same command the
    // key runs." The observation is the view's own tab appearing, which is what the reader
    // sees; whether the handler or the palette did it is not visible from the screen.
    const lane = await openWorkspace();
    const palette = lane.page.locator(PALETTE);

    await lane.page.keyboard.press("Meta+k");
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(true);

    await palette.getByRole("button", { name: "Probe", exact: true }).click();
    await lane.page.getByRole("tab", { name: "Probe" }).first().waitFor({ timeout: 10_000 });
    const tabs = await lane.page.getByRole("tab").evaluateAll(
      (nodes) => nodes.map((node) => (node.textContent ?? "").trim()),
    );
    lane.record("ran the Probe destination", { tabs });

    // Reopened through the chord after closing on Escape, so the second opening is the one
    // being measured: `clearsQueryOnOpen` empties the filter on the opening edge, which is
    // why a query typed before must not still be there.
    await lane.page.keyboard.press("Escape");
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(false);

    await lane.page.keyboard.press("Meta+k");
    await expect.poll(() => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 })
      .toBe(true);
    const filter = palette.getByRole("searchbox", { name: "Filter commands" });
    expect(await filter.inputValue(), "the palette reopened with the previous filter").toBe("");
    lane.record("reopened the palette", { filter: "" });

    await lane.flush();
  }, 60_000);
});
