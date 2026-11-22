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
    /**
     * Waits until the player reports the state a completed reset leaves.
     *
     * A click only says the browser dispatched it. The controller is the surface that knows
     * whether the operation ran, and it refuses a second operation while one is in flight —
     * so the replay's own commands can be rejected entirely, which surfaces later as a trace
     * that is missing entries rather than as a rejection.
     */
    const waitForSettledReset = async (): Promise<void> => {
      const deadline = Date.now() + 15_000;
      let seen = "unknown";
      while (Date.now() < deadline) {
        const described = (await development().then((response) => response.json())) as {
          trace: unknown[];
          position: number;
        };
        seen = `position ${described.position}, ${described.trace.length} entries`;
        if (described.position === 0 && described.trace.length === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`the reset never settled; the player was at ${seen}`);
    };
    const describeScenario = async (): Promise<{ trace: unknown[]; position: number }> =>
      await development().then((response) => response.json()) as { trace: unknown[]; position: number };
    /**
     * Waits until the controller reports the position this replay should reach.
     *
     * The controller is the surface the assertions read, so this waits on the same fact they
     * do — unlike a screen gate, which a picture left over from the previous run can satisfy.
     * The timeout is a failure bound and it names what it saw.
     */
    const waitForPosition = async (
      expected: number,
      expectedEntries: number,
    ): Promise<{ trace: unknown[]; position: number }> => {
      const deadline = Date.now() + 15_000;
      let seen = "unknown";
      while (Date.now() < deadline) {
        const described = (await development().then((response) => response.json())) as {
          trace: unknown[];
          position: number;
        };
        seen = `position ${described.position}, ${described.trace.length} entries`;
        if (described.position === expected && described.trace.length === expectedEntries) return described;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`the replay never reached position ${expected} with ${expectedEntries} entries; it was at ${seen}`);
    };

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
    const projectedBefore = await projectedState(lane);
    lane.record("projected state before the replay", { projected: projectedBefore });
    // Driven through the operator's controls rather than by posting to the host:
    // a posted command replaces the dataset behind the application's back, so the
    // screen would keep the previous run's projection and the comparison would be
    // reading two states that do not belong to the runs it names.
    await lane.page.getByRole("button", { name: "Reset", exact: true }).click();
    // The reset has to have landed before the replay is driven. `ScenarioPlayer` refuses a
    // second control operation while one is in flight (`scenario_control_busy`), and a click
    // is fire-and-forget: without this the barrier selection and the Run click can race the
    // reset, so the replay sometimes starts from a half-cleared player and its trace is one
    // entry short. Waiting on the controller — position back to zero, trace emptied — is
    // waiting on the fact rather than on the click having been dispatched.
    await waitForSettledReset();
    await lane.page.locator("select[aria-label='Barrier']").selectOption("inspect-waiting");
    // Scoped to the scenario controls: the workspace also has a tab named Run.
    await lane.page.getByLabel("Simulated source").getByRole("button", { name: "Run", exact: true }).click();
    // The replay is read from the controller once the *controller* has caught up, not once
    // the screen has. Waiting for the word "waiting" to appear was an indirect gate that the
    // previous run's text could satisfy: `Reset` and the replayed run both pass through the
    // same barrier, so the two runs look alike on screen for as long as the old projection is
    // still mounted. The trace below is compared against the first run's, and a gate the first
    // run's residue can satisfy compares a run with itself — intermittently, which is how it
    // reads as flakiness rather than as the wrong gate.
    // Both the position and the trace length have to match, not just the position: the
    // player advances its position and appends the entry that records the step, and reading
    // between the two sees a position the trace has not caught up with. The trace is what is
    // compared, so the trace is what the gate waits for.
    const replayed = await waitForPosition(first.position, first.trace.length);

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
    //
    // The simulated-source bar is not part of the projection. It states the control channel's
    // position, and the two runs here were driven through different channels — the first by
    // posting `run_until` to the host, the replay by clicking the operator's controls — so the
    // bar records how far each channel got, not what the run drew. Comparing it measured the
    // driving path and reported the difference as a projection that is not a function of the
    // trace.
    const projectedAfter = await projectedState(lane);
    lane.record("projected state after the replay", { projected: projectedAfter });
    // Compared by what each execution reports, not by the name the renderer gave it. A child's
    // label is "its position among its siblings" (`view-model.ts`), and siblings of parallel
    // calls arrive in whichever order the host records them — so the same program can label a
    // row `child 1` on one run and `child 2` on the next while nothing about the run differs.
    // Comparing labels asserted a naming the contract does not make stable, and it failed for
    // a reason that has nothing to do with replay.
    //
    // What the replay rule pins is the set of states the projection reports: the same
    // executions, each in the same state, and the same conversation.
    const stateSet = (state: Awaited<ReturnType<typeof projectedState>>) => ({
      session: state.session,
      mainDisplay: state.mainDisplay,
      states: [...state.executions.map((row) => row.state)].sort(),
    });
    expect(stateSet(projectedAfter)).toEqual(stateSet(projectedBefore));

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
  return lane.page.evaluate<{ executions: { label: string; state: string }[]; session: string[]; mainDisplay: string }>(`(() => {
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
    };
  })()`);
}
