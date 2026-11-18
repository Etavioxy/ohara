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
import { recordingBaselines } from "./record-baseline.js";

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

describe("new set 01: explore a scripted agent without a provider key", () => {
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

    // `docs/testing/agent-scenario-generator.md` requires a golden screenshot. It is
    // taken at the workspace before the program runs, because a picture of a run that
    // is still streaming is not the same picture twice: a scenario's own sample frames
    // show it, and a baseline recorded over moving content compares nothing.
    const opening = await lane.capture("at-the-workspace");
    lane.record("capture at-the-workspace", { screenshot: opening });
    // A baseline is an agreement made deliberately, not a side effect of a failing
    // run: `OHARA_RECORD_BASELINE=1` records it, and every other run compares against
    // it. Comparing on one path and recording on another would let a check pass by
    // rewriting its own expectation.
    const golden = recordingBaselines()
      ? await lane.recordBaseline("at-the-workspace")
      : await lane.compareToBaseline("at-the-workspace");
    lane.record("golden comparison", golden);
    expect(golden, JSON.stringify(golden)).toMatchObject({ status: "matches" });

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

    // The latch is recorded, not compared: the child executions are still streaming
    // there, so the picture is evidence of the state, and the golden baseline above
    // is the comparison the contract asks for.
    const screenshot = await lane.capture("at-the-waiting-latch");
    lane.record("run to the waiting latch", { position: described.position, screenshot });

    // The same program and seed at the same position produces the same trace and the
    // same projected state: the generator's own replay rule, read from the surface a
    // browser has.
    const first = await describeScenario();
    // Read before the reset, so the two readings describe two runs rather than one.
    await lane.page.getByText("Executions", { exact: true }).waitFor({ timeout: 5_000 });
    const projectedBefore = await projectedState(lane);
    lane.record("projected state before the replay", { projected: projectedBefore });
    // Driven through the operator's controls rather than by posting to the host:
    // a posted command replaces the dataset behind the application's back, so the
    // screen would keep the previous run's projection and the comparison would be
    // reading two states that do not belong to the runs it names.
    await lane.page.getByRole("button", { name: "Reset", exact: true }).click();
    await lane.page.locator("select[aria-label='Barrier']").selectOption("inspect-waiting");
    // Scoped to the scenario controls: the workspace also has a tab named Run.
    await lane.page.getByLabel("Simulated source").getByRole("button", { name: "Run", exact: true }).click();
    // The projection is read only once the screen has caught up with the run that
    // was just driven: reading immediately would compare the previous picture with
    // the previous picture.
    await lane.page.getByText("waiting", { exact: true }).first().waitFor({ timeout: 10_000 });
    const replayed = await describeScenario();

    // The whole trace entry is compared, not a chosen subset: the generator's
    // contract says a replay gives "the same normalized trace", and the entry
    // already carries the fact that matters — position, logical time, kind, actor,
    // status and code. Transport and process identities are not members of this
    // type, so nothing nondeterministic is being compared by comparing it.
    const summarized = (trace: unknown[]): unknown[] => structuredClone(trace);
    lane.record("replay to the same position", {
      firstPosition: first.position, replayedPosition: replayed.position,
    });
    expect(replayed.position).toBe(first.position);
    expect(summarized(replayed.trace)).toEqual(summarized(first.trace));

    // `docs/testing/agent-scenario-generator.md` requires the same normalized trace
    // *and projected state*: a trace that matches while the screen shows something else
    // means the projection is not a function of the trace.
    const projectedAfter = await projectedState(lane);
    lane.record("projected state after the replay", { projected: projectedAfter });
    expect(projectedAfter).toEqual(projectedBefore);

    await lane.capture("after-the-replay");
    const tracePath = await lane.flush();
    expect(tracePath).toContain("trace.json");
  }, 60_000);
});

/**
 * Reads the projected state the renderer actually drew.
 *
 * `docs/testing/agent-scenario-generator.md` requires a replay to give the same
 * "projected state" as well as the same trace, and the projection is what the screen
 * shows, not a value the test hands itself: reading the rendered rows and the state word
 * beside each one keeps the comparison on the surface a reader uses.
 */
async function projectedState(lane: BrowserLane): Promise<{
  executions: { label: string; state: string }[];
  session: string[];
  mainDisplay: string;
}> {
  return lane.page.evaluate<{ executions: { label: string; state: string }[]; session: string[]; mainDisplay: string; sourceLine: string }>(`(() => {
    const section = [...document.querySelectorAll("nav section")]
      .find((node) => node.querySelector("h2")?.textContent?.trim() === "Executions");
    const session = [...document.querySelectorAll("section[aria-label='Session'] ol li")];
    return {
      executions: section === undefined ? [] : [...section.querySelectorAll("li button")].map((row) => ({
        label: row.querySelector("span.truncate")?.textContent?.trim() ?? "",
        state: [...row.querySelectorAll("span")].at(-1)?.textContent?.trim() ?? "",
      })),
      // The conversation the renderer drew, which moves as the program runs.
      session: session.map((row) =>
        [...row.querySelectorAll("span, p")].map((node) => node.textContent?.trim() ?? "").filter(Boolean).join("|"),
      ),
      mainDisplay: document.querySelector("section h2")?.textContent?.trim() ?? "",
      // The source line states the position the screen is showing, so the comparison
      // covers where the run is as well as what it drew.
      sourceLine: document.querySelector("[aria-label='Simulated source']")?.textContent?.trim() ?? "",
    };
  })()`);
}
