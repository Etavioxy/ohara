/**
 * Scenario 01 (the new set): explore a scripted agent's features without a key.
 *
 * The scenario drives the real application in a browser against a real scenario
 * host: the same HTTP, WebSocket, SQLite and renderer an ordinary reader runs,
 * with only the agent's decisions scripted. What it establishes is what
 * `docs/testing/agent-scenario-generator.md` asks the generator for — a
 * credential-free exploration that steps, latches and replays through the normal
 * data link — and it records screenshots and an action trace rather than
 * claiming an approval nobody gave.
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

/** Runs until the page renders its regions. */
async function waitForWorkspace(lane: BrowserLane): Promise<string[]> {
  // A condition, not a delay: the shell renders its regions once the projection
  // has a snapshot, so the regions existing is what "ready" means here.
  await lane.page.waitForSelector("section[aria-label]", { timeout: 10_000 });
  return lane.page.locator("section[aria-label]").evaluateAll(
    (sections) => sections.map((section) => section.getAttribute("aria-label") ?? ""),
  );
}

/**
 * Exchanges the pairing token for a session token, the way the browser does.
 *
 * The development surface takes the same authentication as every other endpoint.
 * The lane does not get a back door: it presents the token from the enrollment
 * URL and the host answers with a session, exactly as the page does.
 */
async function sessionFor(host: ScenarioHost): Promise<{ token: string; origin: string }> {
  const enrolled = new URL(host.workspaceUrl());
  const pairing = new URLSearchParams(enrolled.hash.replace(/^#/, "")).get("pair");
  if (pairing === null) throw new Error("the enrollment URL carries no pairing token");
  const exchanged = await fetch(new URL("/auth/exchange", enrolled.origin), {
    method: "POST",
    headers: { "content-type": "application/json", origin: enrolled.origin },
    body: JSON.stringify({ token: pairing }),
  });
  if (!exchanged.ok) throw new Error(`the pairing token was refused: ${String(exchanged.status)}`);
  const body = (await exchanged.json()) as { token?: string };
  if (typeof body.token !== "string") throw new Error("the exchange returned no session token");
  return { token: body.token, origin: enrolled.origin };
}

describe("scenario 01: explore a scripted agent without a provider key", () => {
  it("shows the simulated source, steps through the script and replays", async () => {
    const host = await ScenarioHost.open({
      packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
    });
    hosts.push(host);
    // The browser consumes the enrollment token, so the lane asks for its own.
    const session = await sessionFor(host);

    const lane = await openBrowserLane({ url: host.workspaceUrl(), directory: "new-01-explorer" });
    lanes.push(lane);

    // The indicator is the contract's answer to "is this real?" — a reader must
    // be able to tell a designed sample from a run against their own data, and
    // the seed is what makes the sample reproducible.
    const indicator = lane.page.getByLabel("Simulated source");
    await indicator.waitFor({ timeout: 10_000 });
    const stated = (await indicator.textContent()) ?? "";
    const regions = await waitForWorkspace(lane);
    lane.record("open the enrolled workspace", { regions, indicator: stated });

    expect(regions.length).toBeGreaterThanOrEqual(2);
    expect(stated).toContain("Simulated");
    expect(stated).toContain("recursive-work");
    expect(stated).toContain("seed fixed");

    const development = async (init: { method?: string; body?: unknown } = {}): Promise<Response> =>
      fetch(new URL("/api/development/scenario", session.origin), {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${session.token}`,
          origin: session.origin,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    const describeScenario = async (): Promise<{ trace: unknown[]; position: number }> =>
      await development().then((response) => response.json()) as { trace: unknown[]; position: number };

    // The barrier is reached by asking for it, not by waiting for it.
    const stepped = await development({ method: "POST", body: { kind: "run_until", gate: "inspect-waiting" } });
    expect(stepped.status).toBe(200);
    const described = (await stepped.json()) as {
      position: number;
      blockedOn?: string;
      verdicts: { feature: string; status: string; detail?: string }[];
    };
    expect(described.blockedOn).toBe("inspect-waiting");

    // A claim the program has now passed is evaluated rather than left unknown,
    // and one it cannot establish stays unsupported with the contract it needs.
    // Reporting all three answers the same way would let an unimplemented
    // capability pass as a design that simply has not run yet.
    const verdictOf = (feature: string): string | undefined =>
      described.verdicts.find((verdict) => verdict.feature === feature)?.status;
    expect(verdictOf("parallel-invocations")).toBe("holds");
    expect(verdictOf("inspect-waiting-parent")).toBe("unsupported");

    const afterRun = (await indicator.textContent()) ?? "";
    lane.record("verdicts after the run", { verdicts: described.verdicts, indicator: afterRun });

    const screenshot = await lane.capture("at-the-waiting-latch");
    lane.record("run to the waiting latch", { position: described.position, screenshot });

    // The same program and seed at the same position produces the same trace:
    // the generator's own replay rule, read from the surface a browser has.
    const first = await describeScenario();
    expect((await development({ method: "POST", body: { kind: "reset" } })).status).toBe(200);
    expect((await development({ method: "POST", body: { kind: "run_until", gate: "inspect-waiting" } })).status).toBe(200);
    const replayed = await describeScenario();

    // Compared on what is replayable: positions, kinds and statuses. Process
    // identities are excluded by the generator's contract.
    const summarized = (trace: unknown[]): unknown[] =>
      trace.map((entry) => {
        const row = entry as { position?: number; kind?: string; status?: string };
        return { position: row.position, kind: row.kind, status: row.status };
      });
    lane.record("replay to the same position", {
      firstPosition: first.position, replayedPosition: replayed.position,
    });
    expect(replayed.position).toBe(first.position);
    expect(summarized(replayed.trace)).toEqual(summarized(first.trace));

    await lane.capture("after-the-replay");
    const tracePath = await lane.flush();
    expect(tracePath).toContain("trace.json");
  }, 60_000);

  it("collapses the right column when the window narrows, and brings it back", async () => {
    // `docs/app-experience.md` §Default composition: "The right region collapses
    // as the window narrows and the workspace becomes a single column, with the
    // current view taking the available width." A saved arrangement keeps both
    // regions, so the collapse is only observable by resizing a real window —
    // which is what this does, on the same page, so the projection and selection
    // survive the resize rather than being re-established by a reload.
    const host = await ScenarioHost.open({
      packId: "recursive-work", seed: "fixed", port: 0, assetsDirectory: builtAssets(),
    });
    hosts.push(host);
    const lane = await openBrowserLane({
      url: host.workspaceUrl(), directory: "new-01-narrow", viewport: { width: 1280, height: 800 },
    });
    lanes.push(lane);

    await lane.page.waitForSelector("section[aria-label]", { timeout: 10_000 });
    // The secondary column is the one the contract makes "expanded on demand".
    const secondary = lane.page.locator('[data-region="secondary"]');
    await secondary.waitFor({ state: "visible", timeout: 10_000 });
    lane.record("wide window", { secondaryVisible: await secondary.isVisible() });
    await lane.capture("wide-both-columns");

    // Below the `lg` breakpoint the shell shows one column.
    await lane.resize({ width: 720, height: 800 });
    await secondary.waitFor({ state: "hidden", timeout: 10_000 });
    const shownWhileNarrow = await lane.page.locator("section[aria-label]").count();
    lane.record("narrow window", { secondaryVisible: await secondary.isVisible(), shownWhileNarrow });
    await lane.capture("narrow-single-column");
    expect(shownWhileNarrow).toBeGreaterThan(0);

    // Widening restores the column without the reader restoring anything.
    await lane.resize({ width: 1280, height: 800 });
    await secondary.waitFor({ state: "visible", timeout: 10_000 });
    lane.record("widened again", { secondaryVisible: await secondary.isVisible() });
    await lane.capture("widened-restored");

    await lane.flush();
  }, 60_000);
});
