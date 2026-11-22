import { describe, expect, it } from "vitest";
import { composeResumeInput, type ContinuationState } from "../../../src/run/resume-input.js";
/**
 * `docs/run-lifecycle.md` §Checkpoints: "The host restarts from the safe anchor and supplies
 * the context manifest and persisted child outcomes as ordinary input, without inventing
 * tool-use/result pairs."
 *
 * The word that matters is *ordinary*. A resumed generation is prompted, not replayed: the
 * manifest is text the model reads, and a child's recorded result is a paragraph, not a
 * `tool_result` entry spliced into a native history that never held one. `§Session-branch
 * construction` states the three shapes that must not appear: replayed external commands,
 * an orphaned tool result, and any description of checkpoint administration.
 */

const base: ContinuationState = {
  executionId: "run-1",
  generation: "3",
  calls: [],
  unresolved: [],
  orchestration: [],
  inbox: [],
  contextManifest: { tasks: [], findings: [], sources: [] },
};

describe("the ordinary input a resumed generation receives", () => {
  it("names the task, the findings and the sources the manifest groups", () => {
    // The manifest is partitioned by reference kind in `continuation-state.ts`; the point
    // of the partition is that the resumed model can tell what the work was, what was
    // established and what it was established from. Flattening the three lists back into
    // one would make the grouping write-only.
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
    // Each reference appears under the heading its kind belongs to, so a reader can tell
    // a recorded finding from the material it rests on: the finding sits under the finding
    // heading, and the source under the one after it.
    const findingsAt = input.indexOf("Findings recorded so far:");
    const sourcesAt = input.indexOf("Material those findings rest on:");
    expect(findingsAt).toBeGreaterThanOrEqual(0);
    expect(sourcesAt).toBeGreaterThan(findingsAt);
    expect(input.indexOf("ohara://probe/evidence?revision=2")).toBeGreaterThan(findingsAt);
    expect(input.indexOf("ohara://probe/evidence?revision=2")).toBeLessThan(sourcesAt);
    expect(input.indexOf("ohara://material/brief?revision=1")).toBeGreaterThan(sourcesAt);
  });

  it("reports a settled child result by the reference the child produced", () => {
    // "persisted child outcomes as ordinary input": the outcome is a recorded result the
    // parent can read, not a tool result replayed into a conversation it never had.
    const input = composeResumeInput({
      ...base,
      calls: [{
        invocationId: "invocation-1",
        childExecutionId: "child-1",
        depth: 1,
        state: "settled",
        parentToolCallId: "tool-call-7",
        resultRef: "ohara://report/child-finding?revision=1",
      }],
    });

    expect(input).toContain("ohara://report/child-finding?revision=1");
    expect(input).toContain("child-1");
  });

  it("leaves an unresolved child explicitly unresolved rather than inventing a result", () => {
    // `docs/run-lifecycle.md` §Checkpoints: "An incomplete child is reconstructed from its
    // own safe position or remains explicitly unresolved when no such position exists." A
    // child with no recorded result is stated as unresolved; a blank or a fabricated
    // reference would read to the model as an outcome.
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
    expect(input).not.toContain("ohara://probe/");
  });

  it("carries the goal position when the checkpoint recorded one", () => {
    // A resumed generation that cannot see how many goal rounds were already spent would
    // either restart the count or stop early; the position is recorded, so it is supplied.
    const input = composeResumeInput({ ...base, goal: { roundsConsumed: 4, roundCeiling: 12 } });

    expect(input).toContain("4");
    expect(input).toContain("12");
  });

  it("describes no tool frame and no checkpoint administration", () => {
    // The three prohibitions are one finding: the input is prose about recorded facts.
    // A resumed model that saw `tool_call` / `tool_result` structure would be told a
    // conversation happened the native file does not contain, and one told about
    // checkpoints would be exposed to machinery `concepts.md §3a` keeps invisible to it.
    const input = composeResumeInput({
      ...base,
      calls: [{
        invocationId: "invocation-1",
        childExecutionId: "child-1",
        depth: 1,
        state: "settled",
        parentToolCallId: "tool-call-7",
        resultRef: "ohara://report/child-finding?revision=1",
      }],
      contextManifest: {
        tasks: ["ohara://execution/run-1?revision=2"],
        findings: ["ohara://probe/evidence?revision=2"],
        sources: ["ohara://material/brief?revision=1"],
      },
    });

    const lowered = input.toLowerCase();
    for (const forbidden of ["tool_call", "tool_result", "tool-call", "checkpoint", "resume", "snapshotref"]) {
      expect(lowered, `the resumed input describes ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("repeats no external command the earlier generation ran", () => {
    // "It does not replay past external commands": a shell line in the input is an
    // instruction to run it again. Only the reference to what the command established
    // belongs here.
    const input = composeResumeInput({
      ...base,
      contextManifest: { tasks: [], findings: ["ohara://report/sent-email?revision=1"], sources: [] },
    });

    expect(input).not.toContain("$ ");
    expect(input).not.toContain("&&");
    expect(input).toContain("ohara://report/sent-email?revision=1");
  });

  it("says what it is when nothing was recorded", () => {
    // A checkpoint captured at an initial position carries no calls and no manifest. The
    // input then has to say so: an empty string would reach the model as no instruction at
    // all, and the resumed session would answer nothing.
    const input = composeResumeInput(base);

    expect(input.trim().length).toBeGreaterThan(0);
    expect(input.toLowerCase()).toContain("no recorded");
  });
});
