import { describe, expect, it } from "vitest";
import { composeResumeInput, type ResumeFacts, type ResolvedChildResult } from "../../../src/run/resume-input.js";

/**
 * `docs/run-lifecycle.md` §Checkpoints: "The host restarts from the safe anchor and supplies
 * the context manifest and persisted child outcomes as ordinary input, without inventing
 * tool-use/result pairs."
 *
 * The word that matters is *outcomes*, not references. A reference is a locator a reader
 * could resolve; supplying it as the whole of the child's contribution would tell the model
 * that an answer exists somewhere else and leave it unable to read that answer. So this
 * module takes the resolved results, and the caller is the one that has to have resolved
 * them — which is what makes an unreadable result a failure at the call site rather than a
 * thinner prompt here.
 *
 * §Session-branch construction states the three shapes that must not appear: replayed
 * external commands, an orphaned tool result, and any description of checkpoint
 * administration.
 */

const base: ResumeFacts = {
  executionId: "run-1",
  generation: "3",
  calls: [],
  unresolved: [],
  unlaunched: [],
  orchestration: [],
  inbox: [],
  contextManifest: { tasks: [], findings: [], sources: [] },
  resolvedResults: [],
};

const settledCall = {
  invocationId: "invocation-1",
  childExecutionId: "child-1",
  depth: 1,
  state: "settled",
  parentToolCallId: "tool-call-7",
  resultRef: "ohara://invocation/invocation-1?revision=1",
};

const resolved: ResolvedChildResult = {
  invocationId: "invocation-1",
  childExecutionId: "child-1",
  outcome: "completed",
  reportRef: "ohara://report/child-finding?revision=1",
  supportedFindingRefs: [],
  unresolvedQuestions: [],
};

describe("the ordinary input a resumed generation receives", () => {
  it("names the task, the findings and the sources the manifest groups", () => {
    const input = composeResumeInput({
      ...base,
      contextManifest: {
        tasks: ["ohara://execution/run-1?revision=2"],
        findings: ["ohara://probe/evidence?revision=2"],
        sources: ["ohara://material/brief?revision=1"],
      },
    });

    expect(input).toContain("ohara://execution/run-1?revision=2");
    expect(input).toContain("ohara://probe/evidence?revision=2");
    expect(input).toContain("ohara://material/brief?revision=1");
    const findingsAt = input.indexOf("Findings recorded so far:");
    const sourcesAt = input.indexOf("Material those findings rest on:");
    expect(findingsAt).toBeGreaterThanOrEqual(0);
    expect(sourcesAt).toBeGreaterThan(findingsAt);
    expect(input.indexOf("ohara://probe/evidence?revision=2")).toBeGreaterThan(findingsAt);
    expect(input.indexOf("ohara://probe/evidence?revision=2")).toBeLessThan(sourcesAt);
    expect(input.indexOf("ohara://material/brief?revision=1")).toBeGreaterThan(sourcesAt);
  });

  it("states a settled child's outcome, not merely where its result is filed", () => {
    // "persisted child outcomes as ordinary input": `completed` is the outcome and
    // `reportRef` is the report it produced. Writing only the reference would leave the
    // model to infer whether the child finished, ran out of room or failed — three
    // different continuations, and the record already says which.
    const input = composeResumeInput({ ...base, calls: [settledCall], resolvedResults: [resolved] });

    expect(input).toContain("child-1");
    expect(input).toContain("completed");
    expect(input).toContain("ohara://report/child-finding?revision=1");
  });

  it("reports a limited child as limited, with its unresolved questions", () => {
    // `docs/rlm-runtime.md` §Invocation Interface: a terminal result at a limit "retains
    // partial reports" and reports unresolved work. A resumed parent that read `limited` as
    // `completed` would treat unfinished investigation as an answer.
    const limited: ResolvedChildResult = {
      ...resolved,
      outcome: "limited",
      unresolvedQuestions: ["whether the visa covers accompanying family"],
    };
    const input = composeResumeInput({ ...base, calls: [settledCall], resolvedResults: [limited] });

    expect(input).toContain("limited");
    expect(input).toContain("whether the visa covers accompanying family");
    expect(input).not.toContain("completed");
  });

  it("reports a failed child with the error the host recorded", () => {
    const failed: ResolvedChildResult = {
      ...resolved,
      outcome: "failed",
      error: { code: "missing_result", message: "the turn ended without a valid result" },
    };
    const input = composeResumeInput({ ...base, calls: [settledCall], resolvedResults: [failed] });

    expect(input).toContain("failed");
    expect(input).toContain("missing_result");
    expect(input).toContain("the turn ended without a valid result");
  });

  it("leaves an unresolved child explicitly unresolved rather than inventing a result", () => {
    // "An incomplete child is reconstructed from its own safe position or remains
    // explicitly unresolved when no such position exists."
    const input = composeResumeInput({
      ...base,
      calls: [{
        invocationId: "invocation-2",
        childExecutionId: "child-2",
        depth: 1,
        state: "running",
        parentToolCallId: "tool-call-8",
      }],
      unresolved: ["invocation-2"],
    });

    expect(input).toContain("child-2");
    expect(input.toLowerCase()).toContain("unresolved");
    expect(input).not.toContain("ohara://report/");
  });

  it("carries the inbox the continuation resolves", () => {
    // `docs/run-lifecycle.md:140` lists "inbox and orchestration positions" among what
    // `continuationRef` resolves. An accepted message the parent never delivered is work
    // the resumed generation still owes; a composer that dropped the list would make those
    // deliveries silently disappear at every resume.
    const input = composeResumeInput({
      ...base,
      inbox: [{
        id: "inbox-1",
        kind: "message",
        state: "accepted",
        payloadRef: "ohara://material/message-body?revision=1",
        sourceRefs: ["ohara://report/source-finding?revision=1"],
      }],
    });

    expect(input).toContain("inbox-1");
    expect(input.toLowerCase()).toContain("accepted");
  });

  it("names an invocation whose child never launched", () => {
    // A reserved call has no child execution to name, so it cannot appear among `calls`. It
    // is still work the resumed generation has to know about: reading its absence as no work
    // at all is how a reservation gets forgotten and a second child gets started.
    const input = composeResumeInput({
      ...base,
      unresolved: ["invocation-3"],
      unlaunched: [{ invocationId: "invocation-3", requestId: "request-9", state: "reserved" }],
    });

    expect(input).toContain("invocation-3");
    expect(input).toContain("never launched");
  });

  it("carries the goal position when the checkpoint recorded one", () => {
    const input = composeResumeInput({ ...base, goal: { roundsConsumed: 4, roundCeiling: 12 } });

    expect(input).toContain("4");
    expect(input).toContain("12");
  });

  it("describes no tool frame and no checkpoint administration", () => {
    const input = composeResumeInput({
      ...base,
      calls: [settledCall],
      resolvedResults: [resolved],
      contextManifest: {
        tasks: ["ohara://execution/run-1?revision=2"],
        findings: ["ohara://probe/evidence?revision=2"],
        sources: ["ohara://material/brief?revision=1"],
      },
    });

    const lowered = input.toLowerCase();
    // Frame *structure*, not a recorded identifier: the pending-call descriptor names the
    // tool call it answers (`parentToolCallId`), and that identity is exactly what
    // `docs/run-lifecycle.md:150` asks for. What must not appear is a serialized frame — a
    // `tool_call` / `tool_result` object a reader could mistake for native history this
    // session does not contain.
    for (const forbidden of ['"role":"tool"', '\"toolresult\"', "tool_result(", '{"tool', "checkpoint", "snapshotref"]) {
      expect(lowered, `the resumed input contains ${forbidden}`).not.toContain(forbidden);
    }
    // And no word from the checkpoint machinery reaches the agent: `concepts.md §3a` keeps
    // it invisible, so an input describing it would expose a mechanism the model is not a
    // party to.
    expect(lowered).not.toContain("resume");
  });

  it("repeats no external command the earlier generation ran", () => {
    const input = composeResumeInput({
      ...base,
      contextManifest: { tasks: [], findings: ["ohara://report/sent-email?revision=1"], sources: [] },
    });

    expect(input).not.toContain("$ ");
    expect(input).not.toContain("&&");
    expect(input).toContain("ohara://report/sent-email?revision=1");
  });

  it("says what it is when nothing was recorded", () => {
    const input = composeResumeInput(base);

    expect(input.trim().length).toBeGreaterThan(0);
    expect(input.toLowerCase()).toContain("no recorded");
  });

  it("delivers what the live path delivers for the same child", () => {
    // A resumed generation is a caller, and `docs/run-lifecycle.md` §Checkpoints says it is
    // supplied the persisted outcome "as ordinary input". What a caller normally receives
    // from `rlm` is the settled result: outcome, unresolved work, and the reference to what
    // the child produced (`src/pi/rlm-tool.ts` answers `result.reportRef` as its content).
    // The body is read through `context.open`, not pushed into the tool result.
    //
    // So the mechanical rule this test fixes is *equivalence with the live path*: every
    // field the live path hands a caller must appear in the resumed input. Supplying more —
    // the report body itself — would make a resume unlike every other delivery, and would
    // also push a document the model never asked for into the prompt.
    const live = {
      outcome: "completed" as const,
      invocationId: "invocation-1",
      reportRef: "ohara://report/child-finding?revision=1",
      unresolved: [] as string[],
    };
    const input = composeResumeInput({
      ...base,
      calls: [settledCall],
      resolvedResults: [{
        invocationId: live.invocationId,
        childExecutionId: "child-1",
        outcome: live.outcome,
        reportRef: live.reportRef,
        supportedFindingRefs: [],
        unresolvedQuestions: live.unresolved,
      }],
    });

    // Every field the live path carries is present.
    expect(input).toContain(live.outcome);
    expect(input).toContain(live.reportRef);
    // And nothing the live path withholds is invented.
    expect(input).not.toContain("the analysis concluded");
  });
});
