import { describe, expect, it } from "vitest";
import { canSubmit, isUnsettled, submitNewRun, type NewRunJournal, type NewRunSubmission, type NewRunTransport } from "../../../app/link/new-run-submission.js";

/**
 * What **Start Run** does with one submission.
 *
 * `docs/app-experience.md` §New Run owns the five rules the module implements; the cases below name the
 * one each exercises rather than restating them.
 */
const readiness = {
  kind: "ready" as const,
  host: "http://127.0.0.1:4511",
  // `docs/pi-integration.md` §Which profile a launch resolves: a launch names the profile it runs, so a
  // ready start carries the declared profiles and the reader's choice travels with the request.
  profiles: [{ id: "default", provider: "anthropic", model: "claude-sonnet-4", credentialRef: "ohara://credential/anthropic" }],
  aboutMe: "ohara://input/about-me",
  whither: "ohara://input/whither",
};

function journal(): NewRunJournal & { written: { requestId: string; hostId: string }[]; dropped: { requestId: string; hostId: string }[]; refuseSaving(): void } {
  const written: { requestId: string; hostId: string }[] = [];
  const dropped: { requestId: string; hostId: string }[] = [];
  let saves = true;
  return {
    written,
    dropped,
    refuseSaving() { saves = false; },
    record(key: { requestId: string; hostId: string }): Promise<boolean> {
      written.push(key);
      return Promise.resolve(saves);
    },
    settle(key: { requestId: string; hostId: string }): Promise<void> {
      dropped.push(key);
      return Promise.resolve();
    },
  };
}

function transport(answers: { start?: () => Promise<{ status: number; body: unknown }>; lookup?: () => Promise<{ status: number; body: unknown }> }) {
  const started: { hostId: string; requestId: string; action: unknown }[] = [];
  const looked: { hostId: string; requestId: string }[] = [];
  return {
    started,
    looked,
    start(hostId: string, input: { requestId: string; action: unknown }) {
      started.push({ hostId, requestId: input.requestId, action: input.action });
      return answers.start?.() ?? Promise.resolve({ status: 202, body: { executionId: "run-1", state: "running" } });
    },
    lookup(hostId: string, requestId: string) {
      looked.push({ hostId, requestId });
      return answers.lookup?.() ?? Promise.resolve({ status: 404, body: { code: "unknown_request" } });
    },
  };
}

const hostId = "http://127.0.0.1:4511";
const idle: NewRunSubmission = { kind: "idle" };

describe("submitting a New Run", () => {
  it("writes the reference before the request leaves", async () => {
    const order: string[] = [];
    const store = journal();
    const wire = transport({ start: () => { order.push("sent"); return Promise.resolve({ status: 202, body: { executionId: "run-1" } }); } });
    store.record = (key) => { order.push("recorded"); return Promise.resolve(true); };

    await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    // A crash between the two leaves a submission this client can name.
    expect(order).toEqual(["recorded", "sent"]);
  });

  it("sends nothing when the reference could not be saved", async () => {
    const store = journal();
    store.refuseSaving();
    const wire = transport({});

    const outcome = await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    expect(wire.started).toEqual([]);
    expect(outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining("could not be saved") as unknown as string });
  });

  it("opens the identity the host named, and settles the reference", async () => {
    const store = journal();
    const wire = transport({ start: () => Promise.resolve({ status: 202, body: { executionId: "run-from-host" } }) });

    const outcome = await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    expect(outcome).toEqual({ kind: "started", requestId: "r1", hostId, executionId: "run-from-host" });
    expect(store.dropped).toEqual([{ requestId: "r1", hostId }]);
  });

  it("refuses a second press while the first is unsettled", async () => {
    // "prevents duplicate submission while unsettled". A second minted identity would be a second Run:
    // the host dedupes by identity, not by dialog.
    for (const state of [
      { kind: "sending", requestId: "r1", hostId },
      { kind: "started", requestId: "r1", hostId, executionId: "run-1" },
      { kind: "unknown", requestId: "r1", hostId },
    ] as const) {
      const wire = transport({});
      const outcome = await submitNewRun({ state, readiness, requestId: "r2", hostId, journal: journal(), transport: wire });

      expect(outcome).toBe(state);
      expect(wire.started, `${state.kind} sent a second request`).toEqual([]);
    }
  });

  it("keeps the prompt through a refusal, which is an answer", async () => {
    const store = journal();
    const wire = transport({ start: () => Promise.resolve({ status: 409, body: { code: "unreadable_input", message: "input is not readable: ohara://input/whither" } }) });

    const outcome = await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    // The reason is the host's own words, and the reference is settled: a refusal will not happen later.
    expect(outcome).toMatchObject({ kind: "refused", reason: "input is not readable: ohara://input/whither" });
    expect(store.dropped).toEqual([{ requestId: "r1", hostId }]);
  });

  it("looks the request up on the original host when the reply is lost", async () => {
    // "regardless of later preference changes": the lookup is addressed to the host the request went to,
    // not to whichever host is configured now.
    const store = journal();
    const wire = transport({
      start: () => Promise.reject(new Error("socket closed")),
      lookup: () => Promise.resolve({ status: 200, body: { requestId: "r1", state: "running", executionId: "run-found" } }),
    });

    const outcome = await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    expect(wire.looked).toEqual([{ hostId, requestId: "r1" }]);
    expect(outcome).toEqual({ kind: "started", requestId: "r1", hostId, executionId: "run-found" });
  });

  it("reports an unknown outcome and keeps the reference when the lookup does not settle it", async () => {
    const store = journal();
    const wire = transport({
      start: () => Promise.reject(new Error("socket closed")),
      lookup: () => Promise.reject(new Error("still down")),
    });

    const outcome = await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, journal: store, transport: wire });

    // Neither a refusal nor a success: the request may have started, so the reference stays for the next
    // sweep and the dialog says it does not know.
    expect(outcome).toEqual({ kind: "unknown", requestId: "r1", hostId });
    expect(store.dropped).toEqual([]);
  });

  it("sends no prompt for a blank one, and the typed one otherwise", async () => {
    const withText = transport({});
    await submitNewRun({ state: idle, readiness, requestId: "r1", hostId, prompt: "name the parser", journal: journal(), transport: withText });
    expect(withText.started[0]?.action).toMatchObject({ prompt: "name the parser" });

    const without = transport({});
    await submitNewRun({ state: idle, readiness, requestId: "r2", hostId, journal: journal(), transport: without });
    expect(without.started[0]?.action).not.toHaveProperty("prompt");
  });

  it("offers no submission when the dialog cannot start one", async () => {
    const unavailable = { kind: "unavailable" as const, reason: "no host", next: "connect one" };

    expect(canSubmit(idle, unavailable)).toBe(false);
    expect(canSubmit(idle, readiness)).toBe(true);
    // A settled refusal may submit again: the prompt is still there and the cause may be fixed.
    expect(canSubmit({ kind: "refused", requestId: "r1", hostId, reason: "no" }, readiness)).toBe(true);
  });
});

describe("whether a submission is unsettled", () => {
  it("counts only a submission that has been sent as unsettled", () => {
    // `docs/app-experience.md` §New Run: "**Start Run** journals the request before sending and
    // prevents duplicate submission while unsettled." Unsettled is a property of a submission that
    // was made. A dialog that cannot submit at all — no host, an unresolved profile, an unreadable
    // input — has nothing in flight, and saying it does shows "Starting…" over work nobody started
    // and hides the button the reader is looking for behind a state they cannot wait out.
    expect(isUnsettled({ kind: "idle" })).toBe(false);
    expect(isUnsettled({ kind: "sending", requestId: "r", hostId: "h" })).toBe(true);
    expect(isUnsettled({ kind: "started", requestId: "r", hostId: "h", executionId: "e" })).toBe(true);
    expect(isUnsettled({ kind: "unknown", requestId: "r", hostId: "h" })).toBe(true);
    // A refusal is an answer, so the prompt is the reader's to resend.
    expect(isUnsettled({ kind: "refused", requestId: "r", hostId: "h", reason: "no" })).toBe(false);
  });

  it("is separate from whether a press would submit", () => {
    // The two questions decide different things: `canSubmit` is the disabled attribute's guard, and
    // this one is what the button says. Reading them as one makes a dialog that cannot start a run
    // report itself as already starting one.
    const refused: NewRunSubmission = { kind: "refused", requestId: "r", hostId: "h", reason: "no" };
    expect(canSubmit(refused, readiness)).toBe(true);
    expect(isUnsettled(refused)).toBe(false);

    const unavailable = { kind: "unavailable" as const, reason: "no profile", next: "add one" };
    expect(canSubmit({ kind: "idle" }, unavailable)).toBe(false);
    expect(isUnsettled({ kind: "idle" })).toBe(false);
  });
});
