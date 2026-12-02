/**
 * Scenario 01 of the three-reading sidebar: one list, three readings, and the places it leads.
 *
 * The plan's eighteen steps are exercised in the order a reader meets them, over a real scenario
 * host seeded with a session history. What the lane drives is the application a reader runs: the
 * three mode buttons, the filter, the archive action, the chord and a restart. The two places it
 * reaches past the page are the ones the plan itself calls fixtures — the unresolved profile,
 * written through the host's own revision-checked route, and the extra sessions, written through
 * the store and policy store a host writes them with.
 *
 * Two steps are recorded rather than run as written, because the contract does not say what they
 * assume:
 *
 * - **Step 2 expects two `child` executions under their Run.** `docs/run-lifecycle.md` §Run
 *   Orchestration makes a child an invocation of a Run rather than a session of its own, and
 *   `docs/app-experience.md` §Sidebar nests "Forks and Chats under their actual source Run" and
 *   nothing else. The lane therefore asserts the contract — the Fork nests, the child does not
 *   appear — and the fixture still creates the child, so the absence is a decision rather than an
 *   omission.
 * - **Step 17 opens a second window.** The shell derives its sidebar from `windows[0]` and
 *   `app/link/workspace.ts` handles no `window_open` intent, so this build has one window per
 *   device. A second browser profile would be a second device, and asserting on it would answer a
 *   different question. The step is recorded as unsupported in the plan.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ScenarioHost } from "../../src/scenarios/scenario-host.js";
import { ensureExecutionPolicy } from "../../src/host/execution-policy.js";
import { artifactsRoot, builtAssets, openBrowserLane, type BrowserLane } from "./browser-lane.js";

const hosts: ScenarioHost[] = [];
const lanes: BrowserLane[] = [];
const roots: string[] = [];

afterAll(async () => {
  await Promise.all(lanes.splice(0).map((lane) => lane.close()));
  await Promise.all(hosts.splice(0).map((host) => host.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SIDEBAR = "aside[aria-label='Session list']";
const PALETTE = "dialog[aria-label='Commands']";
const NEW_RUN = "dialog[aria-label='New Run']";

/** A title whose first grapheme is two UTF-16 units: `e` followed by a combining acute. */
const MIXED = "计划复盘 cafe\u0301";
const ARCHIVED = "归档前的索引草稿";

interface Fixture {
  host: ScenarioHost;
  groupLabel: string;
  forkLabel: string;
  childLabel: string;
  mixedLabel: string;
  archivedLabel: string;
}

/**
 * Seeds the history the plan asks for.
 *
 * A Run with a released Fork, a child invocation of that Run, a mixed-grapheme title, an archived
 * session, two sessions with neither a start time nor an opening summary, and enough filler that
 * the first page is partial and **Show earlier** has rows to append.
 */
async function seed(host: ScenarioHost): Promise<Fixture> {
  const kernel = host.kernel;
  const store = kernel.store;
  const policies = kernel.policies;
  const add = (
    id: string,
    role: "main" | "child" | "fork",
    extra: { startedAt?: string; firstTaskSummary?: string; direction?: "retain_task" | "release_task"; parentId?: string } = {},
  ): void => {
    store.recordExecution({ id, rootRunId: kernel.runId, role, activeGeneration: "1", state: "completed", revision: 1, ...extra });
    ensureExecutionPolicy(policies, id);
  };

  const sourceId = "a0000000-0000-4000-8000-000000000001";
  const sourceStart = "2026-02-10T09:00:00.000Z";
  const sourceTask = "Survey the index formats";
  add(sourceId, "main", { startedAt: sourceStart, firstTaskSummary: sourceTask });
  const forkStart = "2026-02-10T09:30:00.000Z";
  const forkTask = "A smaller plan for the same day";
  add("a0000000-0000-4000-8000-000000000002", "fork", {
    parentId: sourceId, startedAt: forkStart, direction: "release_task", firstTaskSummary: forkTask,
  });
  const childStart = "2026-02-10T09:05:00.000Z";
  const childTask = "Read the first source";
  add("a0000000-0000-4000-8000-000000000003", "child", {
    parentId: sourceId, startedAt: childStart, firstTaskSummary: childTask,
  });

  const mixedStart = "2026-02-09T08:00:00.000Z";
  add("b0000000-0000-4000-8000-000000000001", "main", { startedAt: mixedStart, firstTaskSummary: MIXED });
  const archivedStart = "2026-02-08T08:00:00.000Z";
  add("c0000000-0000-4000-8000-000000000001", "main", { startedAt: archivedStart, firstTaskSummary: ARCHIVED });

  // Neither fact: the two the contract calls unnamed, which the label must not invent for.
  add("d0000000-0000-4000-8000-000000000001", "main");
  add("d0000000-0000-4000-8000-000000000002", "main");

  for (let index = 1; index <= 22; index += 1) {
    const day = String(index).padStart(2, "0");
    add(`e0000000-0000-4000-8000-0000000000${day}`, "main", {
      startedAt: `2026-01-${day}T07:00:00.000Z`,
      firstTaskSummary: `Filler session ${index}`,
    });
  }

  return {
    host,
    groupLabel: `${sourceStart} · ${sourceTask}`,
    forkLabel: `${forkStart} · ${forkTask}`,
    childLabel: `${childStart} · ${childTask}`,
    mixedLabel: `${mixedStart} · ${MIXED}`,
    archivedLabel: `${archivedStart} · ${ARCHIVED}`,
  };
}

async function open(directory: string): Promise<{ fixture: Fixture; lane: BrowserLane }> {
  const root = await mkdtemp(join(tmpdir(), "ohara-sidebar-01-"));
  roots.push(root);
  const host = await ScenarioHost.open({
    packId: "recursive-work", seed: "fixed", port: 0, root, assetsDirectory: builtAssets(),
  });
  hosts.push(host);
  const fixture = await seed(host);
  const lane = await openBrowserLane({ url: host.workspaceUrl(), directory, viewport: { width: 1440, height: 900 } });
  lanes.push(lane);
  await lane.page.waitForSelector(SIDEBAR, { timeout: 20_000 });
  return { fixture, lane };
}

/**
 * One palette entry, by the label it carries.
 *
 * The button also holds its chord, so its text ends with a space: the pattern allows the trailing
 * whitespace rather than matching the label plus a character the row may or may not show.
 */
function commandIn(palette: ReturnType<BrowserLane["page"]["locator"]>, label: string) {
  return palette.locator("ul li button").filter({ hasText: new RegExp(`^${label}\\s*$`) });
}

/**
 * Runs one palette command and waits for the palette to be out of the way.
 *
 * A modal palette keeps its dialog open over the view it just opened, which is what it is for — the
 * reader can pick another command. But the dialog also intercepts pointer events over the whole
 * page, so a lane that then drives the sidebar is clicking through a modal. Closing it is what a
 * reader does, and the wait is on the dialog being closed rather than on the click being dispatched.
 */
async function runCommand(page: BrowserLane["page"], label: string): Promise<void> {
  const palette = await openPalette(page);
  await commandIn(palette, label).click();
  if (await palette.evaluate((node) => (node as HTMLDialogElement).open)) {
    await page.keyboard.press("Escape");
    await expect.poll(async () => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 }).toBe(false);
  }
}

/**
 * Waits until the device's own snapshot records the sidebar facts the reader just set.
 *
 * A click updates the page; the write to IndexedDB is a separate promise, and closing the page
 * between the two loses it — which would make the restart below test the interruption rather than
 * the restore. The snapshot is the fact the next page reads, so it is the fact to wait on.
 */
async function persisted(page: BrowserLane["page"]): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(`new Promise((resolve) => {
    const open = indexedDB.open("ohara-workspace");
    open.onerror = () => resolve(undefined);
    open.onsuccess = () => {
      const database = open.result;
      let request;
      try { request = database.transaction("snapshots", "readonly").objectStore("snapshots").getAll(); }
      catch { resolve(undefined); return; }
      request.onerror = () => resolve(undefined);
      request.onsuccess = () => {
        const rows = request.result ?? [];
        const newest = rows.sort((left, right) => (left.revision ?? 0) - (right.revision ?? 0)).at(-1);
        resolve(newest === undefined ? undefined : {
          sidebarVisible: newest.windows?.[0]?.sidebarVisible,
          sidebarMode: newest.windows?.[0]?.sidebarMode,
          sessionFilter: newest.windows?.[0]?.sessionFilter,
          expandedSessionGroups: newest.windows?.[0]?.expandedSessionGroups,
        });
      };
    };
  })`) as Promise<Record<string, unknown> | undefined>;
}

/** The rows the current reading shows, in order: the button that names the session. */
async function rowsIn(page: BrowserLane["page"]): Promise<string[]> {
  return page.locator(SIDEBAR).locator("li > div > button:first-child, li > button:first-child")
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
}

function modeButton(page: BrowserLane["page"], name: "Index" | "Find a session" | "Recent") {
  return page.locator(SIDEBAR).getByRole("button", { name, exact: true });
}

/** The one region the three modes share, named by the reading it currently shows. */
async function regionName(page: BrowserLane["page"]): Promise<string | null> {
  return page.locator(`${SIDEBAR} section`).getAttribute("aria-label");
}

async function settled(page: BrowserLane["page"]): Promise<void> {
  await expect.poll(async () => (await rowsIn(page)).length, { timeout: 15_000 }).toBeGreaterThan(0);
}

/**
 * Opens the palette and waits for the dialog the document considers open.
 *
 * `Escape` and the chord are separate states: closing is a DOM event the shell observes, and a chord
 * that arrives before the shell has observed it is a toggle against the overlay it still thinks is
 * open. So the close is awaited before the open is asked for, and a chord that lands in that window
 * is retried rather than read as "the palette does not open".
 */
async function openPalette(page: BrowserLane["page"]) {
  const palette = page.locator(PALETTE);
  const isOpen = async (): Promise<boolean> => palette.evaluate((node) => (node as HTMLDialogElement).open);
  if (await isOpen()) {
    await page.keyboard.press("Escape");
    await expect.poll(isOpen, { timeout: 5_000 }).toBe(false);
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.keyboard.press("Meta+k");
    try {
      await expect.poll(isOpen, { timeout: 3_000 }).toBe(true);
      return palette;
    } catch {
      // The chord toggled an overlay the shell had not yet closed; the loop asks again.
    }
  }
  throw new Error("the command palette did not open");
}

describe("sidebar 01: one list, three readings, and the places it leads", () => {
  it("reads one region three ways, keeps each reading's own state, and survives a restart", async () => {
    const { fixture, lane } = await open("new-sidebar-01");
    const { page } = lane;
    await settled(page);

    // 1. One row of three mutually exclusive buttons, Index selected, one region under them.
    const modes = await page.locator(`${SIDEBAR} [role='group'][aria-label='Session list mode'] button`)
      .evaluateAll((nodes) => nodes.map((node) => ({
        name: node.getAttribute("aria-label"),
        pressed: node.getAttribute("aria-pressed"),
      })));
    expect(modes.map((mode) => mode.name)).toEqual(["Index", "Find a session", "Recent"]);
    expect(modes.map((mode) => mode.pressed)).toEqual(["true", "false", "false"]);
    expect(await regionName(page)).toBe("Index");
    const regionBox = await page.locator(`${SIDEBAR} section`).boundingBox();
    expect(regionBox, "the shared region has no box to hold its place").not.toBeNull();
    const indexRows = await rowsIn(page);
    lane.record("index", { modes, rows: indexRows.length });
    expect(indexRows.length).toBeGreaterThan(0);

    // 2. The group nests its Fork; the child invocation is not a session and does not appear.
    await expect.poll(async () => (await rowsIn(page)).includes(fixture.childLabel), { timeout: 5_000 }).toBe(false);
    const groupRow = page.locator(SIDEBAR).getByRole("button", { name: fixture.groupLabel, exact: true });
    // A window that has recorded no expansion has "nothing expanded" (`docs/app-workspace.md`
    // §Window controls), so the page arrives folded and the reader opens it.
    expect(await groupRow.getAttribute("aria-expanded"), "the group arrived expanded").toBe("false");
    expect(await rowsIn(page), "a collapsed group listed its Fork").not.toContain(fixture.forkLabel);
    await groupRow.click();
    await expect.poll(async () => groupRow.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("true");
    expect(await rowsIn(page)).toContain(fixture.forkLabel);
    // Collapsing hides the Fork and opens nothing: the row is a disclosure, not a link.
    await groupRow.click();
    await expect.poll(async () => groupRow.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("false");
    expect(await rowsIn(page)).not.toContain(fixture.forkLabel);
    expect(page.url(), "expanding a group opened something").not.toContain("execution");
    await groupRow.click();
    await expect.poll(async () => groupRow.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("true");
    lane.record("expand the group", { fork: fixture.forkLabel, child: "absent" });

    // 3. Find a session: the same region, flat, with the matched grapheme marked whole.
    await modeButton(page, "Find a session").click();
    await expect.poll(() => regionName(page), { timeout: 5_000 }).toBe("Find a session");
    const switchedBox = await page.locator(`${SIDEBAR} section`).boundingBox();
    expect(switchedBox?.x, "the region moved when the reading changed").toBe(regionBox?.x);
    expect(switchedBox?.width, "the region resized when the reading changed").toBe(regionBox?.width);

    const filter = page.locator(SIDEBAR).getByRole("searchbox", { name: "Filter sessions" });
    await filter.fill("计划");
    await expect.poll(async () => (await rowsIn(page)).length, { timeout: 5_000 }).toBe(1);
    expect(await page.locator(`${SIDEBAR} mark`).allTextContents()).toEqual(["计划"]);

    await filter.fill("é");
    await expect.poll(async () => (await rowsIn(page)).length, { timeout: 5_000 }).toBe(1);
    const grapheme = (await page.locator(`${SIDEBAR} mark`).allTextContents())[0] ?? "";
    // The mark covers the matched grapheme and reports its offset in UTF-16 units, so the
    // combining accent travels with its base letter. A slicer measuring code points would cut the
    // span to the `e` alone and leave the accent behind outside the mark.
    expect(grapheme, "the mark split the grapheme").toBe("e\u0301");
    // Two code units over one grapheme: the accent stayed inside the span rather than being
    // reported as a second, unmarked run.
    expect(grapheme.length, "the mark measured code points rather than UTF-16 units").toBe(2);
    lane.record("find with marks", { cjk: "计划", grapheme });

    // 4. Text, type and date intersect; clearing the text keeps the other two.
    await filter.fill("Filler");
    await page.locator(SIDEBAR).getByRole("combobox", { name: "Session type" }).selectOption("run");
    await page.locator(SIDEBAR).getByLabel("First day").fill("2026-01-05");
    await page.locator(SIDEBAR).getByLabel("Last day").fill("2026-01-07");
    // The range is the fact to wait on, not "some row appeared": the first day alone is a one-day
    // range, so a poll that stopped at the first in-range row would read the list before the last
    // day had been applied and call a one-day answer a three-day one.
    const inRange = async (): Promise<string[]> => {
      const rows = await rowsIn(page);
      return rows.length === 3 && rows.every((row) => /2026-01-0[5-7]T/.test(row)) ? rows : [];
    };
    await expect.poll(async () => (await inRange()).length, { timeout: 10_000 }).toBe(3);
    const narrowed = await inRange();
    expect(narrowed.length, "the date range did not narrow the list").toBe(3);
    await filter.fill("");
    // Clearing the text leaves the type and the dates chosen, so the list must not widen back to
    // every session: that would be a list the reader did not ask for.
    await expect.poll(async () => (await inRange()).length, { timeout: 10_000 }).toBe(3);
    const kept = await inRange();
    expect(kept.length, "clearing the text fell back to every session").toBe(narrowed.length);
    lane.record("intersect the three filters", { before: narrowed.length, afterTextCleared: kept.length });

    // 5. Recent is flat, unmarked, and offers no archive action. It answers what was opened, so the
    //    lane opens one session first — the same explicit open a reader makes. The row is a leaf
    //    (a Run with no Forks), because a group's own row is a disclosure and opens nothing.
    await page.locator(SIDEBAR).getByRole("button", { name: "Index", exact: true }).click();
    await expect.poll(() => regionName(page), { timeout: 5_000 }).toBe("Index");
    await page.locator(SIDEBAR).getByRole("button", { name: fixture.mixedLabel, exact: true }).click();
    await expect.poll(async () => (await page.getByRole("tab").count()), { timeout: 10_000 }).toBeGreaterThan(1);
    await modeButton(page, "Recent").click();
    await expect.poll(() => regionName(page), { timeout: 5_000 }).toBe("Recent");
    const recent = await rowsIn(page);
    expect(recent.length, "opening a session recorded nothing in Recent").toBeGreaterThan(0);
    expect(await page.locator(`${SIDEBAR} mark`).count(), "Recent marked a match").toBe(0);
    expect(await page.locator(SIDEBAR).getByRole("button", { name: /^(Archive|Restore) / }).count(),
      "Recent offered an archive action").toBe(0);
    lane.record("recent", { rows: recent.length });

    // 6. Three round trips: the region holds its place, the Index keeps its expansion, and the
    //    filter's text is still there when its reading comes back.
    for (let round = 0; round < 3; round += 1) {
      await modeButton(page, "Find a session").click();
      await expect.poll(() => regionName(page), { timeout: 5_000 }).toBe("Find a session");
      const box = await page.locator(`${SIDEBAR} section`).boundingBox();
      expect(box?.x).toBe(regionBox?.x);
      expect(box?.width).toBe(regionBox?.width);
      // The control belongs to this reading, so it is read while this reading is showing.
      expect(await filter.inputValue(), `the search text was lost on round ${round + 1}`).toBe("");
      await modeButton(page, "Index").click();
      await expect.poll(() => regionName(page), { timeout: 5_000 }).toBe("Index");
      expect(await groupRow.getAttribute("aria-expanded"), "the Index lost its expansion").toBe("true");
    }
    lane.record("three round trips", { region: await regionName(page) });

    // 7. Show earlier appends a page in Index without touching Find a session's page.
    const beforeEarlier = (await rowsIn(page)).length;
    const earlier = page.locator(SIDEBAR).getByRole("button", { name: "Show earlier", exact: true });
    await expect.poll(async () => earlier.count(), { timeout: 5_000 }).toBe(1);
    await earlier.click();
    await expect.poll(async () => (await rowsIn(page)).length, { timeout: 10_000 }).toBeGreaterThan(beforeEarlier);
    await modeButton(page, "Find a session").click();
    await expect.poll(async () => (await rowsIn(page)).length, { timeout: 10_000 }).toBe(narrowed.length);
    await modeButton(page, "Index").click();
    lane.record("show earlier", { before: beforeEarlier, after: (await rowsIn(page)).length });

    // 8. Archiving removes the session from every reading.
    await page.locator(SIDEBAR).getByRole("button", { name: `Archive ${fixture.archivedLabel}`, exact: true }).click();
    await expect.poll(async () => (await rowsIn(page)).includes(fixture.archivedLabel), { timeout: 5_000 }).toBe(false);
    await modeButton(page, "Find a session").click();
    await filter.fill("归档前");
    await expect.poll(async () => (await rowsIn(page)).length, { timeout: 5_000 }).toBe(0);
    await filter.fill("");
    await modeButton(page, "Recent").click();
    expect(await rowsIn(page)).not.toContain(fixture.archivedLabel);
    await modeButton(page, "Index").click();
    lane.record("archive", { label: fixture.archivedLabel });

    // 9. The chord opens the palette, whose command set is the closed one the contract names.
    const palette = await openPalette(page);
    const commands = await page.locator(`${PALETTE} ul li button`).evaluateAll((nodes) =>
      nodes.map((node) => ({
        label: (node.querySelector("span")?.textContent ?? "").trim(),
        disabled: (node as HTMLButtonElement).disabled,
      })));
    lane.record("palette", { commands });
    for (const label of ["Search", "Probe", "Memory", "Toolset", "Storage", "Configuration", "New Run"]) {
      expect(commands.map((command) => command.label), `${label} is not in the closed set`).toContain(label);
    }
    // `Escape` closes it, and the same chord reopens it.
    await page.keyboard.press("Escape");
    await expect.poll(async () => palette.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 5_000 }).toBe(false);
    await openPalette(page);

    // 10. Probe, Memory and Toolset each open a view of their own, not an unavailable page.
    const destinations: [string, RegExp][] = [
      ["Probe", /Probes/],
      ["Memory", /Memory/],
      ["Toolset", /Toolset/],
    ];
    for (const [label, heading] of destinations) {
      await runCommand(page, label);
      await expect.poll(() => page.getByRole("heading", { name: heading }).count(), { timeout: 10_000 }).toBeGreaterThan(0);
    }

    // 11. Storage and Configuration open too — the two the plan records as having no opening
    //     function before this change.
    for (const [label, heading] of [["Storage", /^Storage$/], ["Configuration", /^Configuration$/]] as const) {
      await runCommand(page, label);
      await expect.poll(() => page.getByRole("heading", { name: heading }).count(), { timeout: 10_000 }).toBeGreaterThan(0);
    }

    // 12. Search opens the global search, which is a different surface from the sidebar's own
    //     reading: the sidebar's stays in the sidebar.
    await runCommand(page, "Search");
    await expect.poll(() => page.locator("section[aria-label='Unified search']").count(), { timeout: 10_000 }).toBeGreaterThan(0);
    lane.record("destinations", { probe: true, memory: true, toolset: true, storage: true, configuration: true, search: true });

    // 13. With every tab closed, New Run is still offered, and it states what a start would do.
    for (let guard = 0; guard < 12; guard += 1) {
      if (await page.getByRole("tab").count() === 0) break;
      await page.keyboard.press("Meta+w");
      await page.waitForTimeout(50);
    }
    expect(await page.getByRole("tab").count(), "closing a tab opened another").toBe(0);
    const newRunPalette = await openPalette(page);
    const newRunCommand = commandIn(newRunPalette, "New Run");
    expect(await newRunCommand.isDisabled(), "New Run was disabled with no tab open").toBe(false);
    await newRunCommand.click();
    if (await newRunPalette.evaluate((node) => (node as HTMLDialogElement).open)) await page.keyboard.press("Escape");
    const dialog = page.locator(NEW_RUN);
    await expect.poll(async () => dialog.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => (await dialog.innerText()).includes("Profile"), { timeout: 10_000 }).toBe(true);
    const ready = await dialog.innerText();
    lane.record("new run, resolved", { text: ready });
    for (const field of ["Host", "Profile", "About Me", "Whither"]) expect(ready).toContain(field);
    // The profile the scenario harness declares and selects, so this is what a data root whose
    // document resolves actually starts from rather than one the fixture invented.
    expect(ready, "the dialog resolved no model profile").toMatch(/anthropic\s*·\s*anthropic\s*·\s*claude-sonnet-4/);
    expect(await dialog.getByRole("button", { name: "Start Run" }).isDisabled()).toBe(false);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // 14. The unselected document is the fixture: the document is rewritten to declare no selection,
    //     through the same revision-checked route the panel uses. `docs/views/app-configuration.md`
    //     §Configuration file makes that legal, so the dialog gives that state its own reason and next
    //     step, refuses the start, and does not pick another host.
    await rewriteConfiguration(fixture.host, page, "[connection]\nport = 4599\n", "sidebar-01-unselected");
    const unresolvedPalette = await openPalette(page);
    await commandIn(unresolvedPalette, "New Run").click();
    if (await unresolvedPalette.evaluate((node) => (node as HTMLDialogElement).open)) await page.keyboard.press("Escape");
    await expect.poll(async () => dialog.evaluate((node) => (node as HTMLDialogElement).open), { timeout: 10_000 }).toBe(true);
    // The dialog opens on the readiness the page last resolved and re-reads it, so the state to
    // wait on is the text — the same fact the contract names, not the dialog having opened.
    await expect.poll(async () => (await dialog.innerText()).includes("No profile is selected"),
      { timeout: 10_000 }).toBe(true);
    const unresolved = await dialog.innerText();
    lane.record("new run, unresolved", { text: unresolved });
    expect(unresolved, "the dialog requested a provider secret").not.toMatch(/api key|secret/i);
    expect(await dialog.getByRole("button", { name: "Start Run" }).isDisabled(),
      "Start Run was offered with no resolved profile").toBe(true);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await restoreConfiguration(fixture.host, page);

    // 15. Mode, text, expansion and visibility are set, and the toggle reports the state.
    await modeButton(page, "Find a session").click();
    await filter.fill("Filler");
    await modeButton(page, "Index").click();
    const groupAgain = page.locator(SIDEBAR).getByRole("button", { name: fixture.groupLabel, exact: true });
    if ((await groupAgain.getAttribute("aria-expanded")) === "false") await groupAgain.click();
    await expect.poll(async () => groupAgain.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("true");
    const toggle = page.getByRole("button", { name: /^Sidebar$/ });
    await toggle.click();
    await expect.poll(async () => toggle.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("false");
    expect(await page.locator(SIDEBAR).isVisible(), "the panel stayed visible while closed").toBe(false);
    // The write is a separate promise from the click, so the restart waits for the snapshot rather
    // than for the panel: closing the page in between would test the interruption, not the restore.
    await expect.poll(async () => (await persisted(page))?.sidebarVisible, { timeout: 10_000 }).toBe(false);
    const recorded = await persisted(page);
    lane.record("set the four facts", recorded ?? {});

    // 16. A restart on the same device: the page is closed and reopened against the same host,
    //     which issues a fresh pairing token. The workspace snapshot this browser already holds is
    //     what has to come back, so the context — where it lives — is kept.
    const context = page.context();
    await page.close();
    const restarted = await context.newPage();
    await restarted.goto(fixture.host.workspaceUrl());
    // The sidebar starts hidden, so the shell is waited on rather than the panel: a hidden panel has
    // no rows to read, and waiting for rows would be waiting for the thing the previous page closed.
    await restarted.waitForSelector("section[aria-label]", { timeout: 20_000 });

    const restartedToggle = restarted.getByRole("button", { name: /^Sidebar$/ });
    await expect.poll(async () => restartedToggle.getAttribute("aria-expanded"), { timeout: 10_000 }).toBe("false");
    await restartedToggle.click();
    await expect.poll(async () => restartedToggle.getAttribute("aria-expanded"), { timeout: 5_000 }).toBe("true");
    await settled(restarted);
    expect(await regionName(restarted), "the restarted window changed reading").toBe("Index");
    const restoredGroup = restarted.locator(SIDEBAR).getByRole("button", { name: fixture.groupLabel, exact: true });
    expect(await restoredGroup.getAttribute("aria-expanded"), "the expansion was lost").toBe("true");
    await modeButton(restarted, "Find a session").click();
    await expect.poll(() => regionName(restarted), { timeout: 5_000 }).toBe("Find a session");
    await expect.poll(
      async () => restarted.locator(SIDEBAR).getByRole("searchbox", { name: "Filter sessions" }).inputValue(),
      { timeout: 5_000 },
    ).toBe("Filler");
    expect(await rowsIn(restarted), "the restored filter did not narrow the list").not.toContain(fixture.groupLabel);
    lane.record("after the restart", {
      visible: true, mode: await regionName(restarted), text: "Filler",
    });

    // 18. Put the device back: clear the filter, and restore the archived session.
    await restarted.locator(SIDEBAR).getByRole("searchbox", { name: "Filter sessions" }).fill("");
    await modeButton(restarted, "Index").click();
    await restarted.locator(SIDEBAR).getByRole("button", { name: "Archived", exact: true }).click();
    await expect.poll(async () => (await rowsIn(restarted)).length, { timeout: 5_000 }).toBe(1);
    await restarted.locator(SIDEBAR).getByRole("button", { name: `Restore ${fixture.archivedLabel}`, exact: true }).click();
    await restarted.locator(SIDEBAR).getByRole("button", { name: "Default list", exact: true }).click();
    await expect.poll(async () => (await rowsIn(restarted)).includes(fixture.archivedLabel), { timeout: 5_000 }).toBe(true);

    // Captured from the page this run ended on, not the one it started with: the first page was
    // closed by the restart, so a capture through its lane would be a picture of nothing.
    await restarted.screenshot({ path: join(artifactsRoot(), "new-sidebar-01", "after-the-round-trip.png") });
    expect(await lane.flush()).toContain("trace.json");
  }, 300_000);
});

/** Writes a configuration document through the host's revision-checked route. */
async function rewriteConfiguration(
  host: ScenarioHost,
  page: BrowserLane["page"],
  text: string,
  requestId: string,
): Promise<void> {
  const credential = await page.evaluate<string | null>('sessionStorage.getItem("ohara.session")');
  expect(credential, "the page holds no session token to write with").not.toBeNull();
  const headers = { authorization: `Bearer ${credential!}`, origin: host.origin, "content-type": "application/json" };
  const view = await (await fetch(`${host.origin}/api/configuration`, { headers })).json() as { revision: string };
  const saved = await fetch(`${host.origin}/api/configuration`, {
    method: "PUT", headers,
    body: JSON.stringify({ expectedRevision: view.revision, text, requestId }),
  });
  expect(saved.status, `the configuration write was refused: ${String(saved.status)}`).toBe(200);
}

/** Puts back a document that selects a profile the catalog serves. */
async function restoreConfiguration(host: ScenarioHost, page: BrowserLane["page"]): Promise<void> {
  await rewriteConfiguration(host, page, [
    'selected_profile = "default"',
    "",
    "[connection]",
    "port = 4599",
    "",
    "[profiles.default]",
    'provider = "anthropic"',
    'model = "claude-sonnet-4-5"',
    'credential_ref = "ohara://credential/anthropic"',
    "",
  ].join("\n"), "sidebar-01-restored");
}
