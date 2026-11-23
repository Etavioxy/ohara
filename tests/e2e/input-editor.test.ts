import { afterAll, describe, expect, it } from "vitest";
import { ScenarioHost } from "../../src/scenarios/scenario-host.js";
import { builtAssets, openBrowserLane, type BrowserLane } from "./browser-lane.js";

/**
 * The input editor, driven in a browser.
 *
 * This is not one of the plan's scripted scenarios. It is the browser-lane check for
 * `docs/views/workspace-editor.md` §Target routing, and it exists because the unit and
 * integration tests cannot reach the part that failed: the component, the shell's derivation and
 * the host route are each tested on their own, and the panel still rendered `unavailable` for
 * months because nothing exercised the three together.
 *
 * What it establishes is the round trip a reader performs — open About Me, type, save — and that
 * the words reached the file. `docs/testing/AGENTS.md` §Evidence is per lane: the unit tests prove
 * the derivation, `inputs-route.test.ts` proves the route, and only this proves a reader can.
 */

const hosts: ScenarioHost[] = [];
const lanes: BrowserLane[] = [];

afterAll(async () => {
  await Promise.all(lanes.splice(0).map((lane) => lane.close()));
  await Promise.all(hosts.splice(0).map((host) => host.close()));
});

const EDITOR = "section[aria-label$='editor']";

async function openAboutMe(): Promise<BrowserLane> {
  const host = await ScenarioHost.open({
    packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
  });
  hosts.push(host);
  const lane = await openBrowserLane({ url: host.workspaceUrl(), directory: "input-editor", viewport: { width: 1280, height: 800 } });
  lanes.push(lane);
  // Home is where the entry points are, and a condition rather than a delay: the tab exists once
  // the shell has rendered the workspace.
  await lane.page.getByRole("tab", { name: "Home" }).first().click();
  await lane.page.getByRole("button", { name: "Open About Me", exact: true }).first().click();
  await lane.page.waitForSelector(EDITOR, { timeout: 15_000 });
  return lane;
}

describe("the input editor in a browser", () => {
  it("opens on the reader's own text and offers no save until something changes", async () => {
    // §Save and conflict describes a save as submitting the text against a revision. Before the
    // reader types there is nothing to submit, and a Save that is enabled on an unedited document
    // invites a write that changes nothing.
    const lane = await openAboutMe();
    const editor = lane.page.locator(EDITOR);

    await expect.poll(() => editor.innerText(), { timeout: 10_000 }).toContain("No local changes.");
    await expect.poll(() => editor.getByRole("button", { name: "Save to host" }).isDisabled()).toBe(true);
    // The published revision is shown, which is what a later save is checked against.
    await expect.poll(() => editor.innerText()).toContain("Published revision");
  }, 120_000);

  it("writes the reader's words to the host, and reads them back after a reload", async () => {
    // "A successful save clears the draft and shows the new revision." The reload is the part that
    // matters: re-deriving the panel from an in-memory answer would look identical to a real save,
    // and only reading the file again tells them apart.
    const lane = await openAboutMe();
    const editor = lane.page.locator(EDITOR);
    const marker = "PERSISTED MARKER";

    await editor.locator(".cm-content").first().click();
    await lane.page.keyboard.type(marker);
    // Typing makes the document dirty, which is what enables the save.
    await expect.poll(() => editor.getByRole("button", { name: "Save to host" }).isDisabled(), { timeout: 5_000 }).toBe(false);
    await editor.getByRole("button", { name: "Save to host" }).click();
    await expect.poll(() => editor.innerText(), { timeout: 10_000 }).toContain("No local changes.");

    await lane.page.reload();
    await lane.page.getByRole("tab", { name: "Home" }).first().click();
    await lane.page.getByRole("button", { name: "Open About Me", exact: true }).first().click();
    await lane.page.waitForSelector(EDITOR, { timeout: 15_000 });

    // The text is in the document the host serves, not in a draft the page kept.
    await expect.poll(() => lane.page.locator(EDITOR).innerText(), { timeout: 15_000 }).toContain(marker);
  }, 180_000);
});
