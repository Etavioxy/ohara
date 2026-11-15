import { describe, expect, it } from "vitest";
import { ReaderSelection, RunObservationInterestTracker, selectionFrames } from "../../../app/link/observation-interests.js";

describe("reader selection", () => {
  it("claims the main execution an attachment lands on, so its reports have a recipient", () => {
    // A reader that opened a run and clicked nothing is still looking at
    // something: the run's main execution. Without this claim the host addresses
    // every presentation to a recipient that never announced itself.
    const reader = new ReaderSelection();

    expect(reader.observeDefault("execution-1")).toEqual([
      { executionId: "execution-1", presentationInterest: true },
    ]);
    expect(reader.observeDefault("execution-1")).toEqual([]);
  });

  it("leaves a reader's own selection alone when an attachment lands", () => {
    const reader = new ReaderSelection();
    reader.observe("child-1");

    expect(reader.observeDefault("execution-1")).toEqual([]);
    expect(reader.selected()).toBe("child-1");
  });

  it("moves the selection without naming the execution it leaves", () => {
    // A connection holds one selection, and interest qualifies that selection.
    // Claiming the new execution therefore ends interest in the old one; naming
    // the old one to withdraw would instead declare the reader still reads it,
    // and that claim would outlive the withdrawal it was sent with.
    expect(selectionFrames("execution-1", "child-2")).toEqual([
      { executionId: "child-2", presentationInterest: true },
    ]);
  });

  it("sends nothing when the reader selects the execution it already observes", () => {
    expect(selectionFrames("child-1", "child-1")).toEqual([]);
  });

  it("withdraws only once per move, so a repeated claim is not sent again", () => {
    const reader = new ReaderSelection();

    expect(reader.observe("child-1")).toEqual([{ executionId: "child-1", presentationInterest: true }]);
    expect(reader.observe("child-1")).toEqual([]);
    expect(reader.observe("child-2")).toEqual([
      { executionId: "child-2", presentationInterest: true },
    ]);
    expect(reader.selected()).toBe("child-2");
  });
  it("withdraws interest in the selection it held without clearing it at the host", () => {
    // `docs/run-observation-attachment.md`: a connection holds one selection and
    // `presentationInterest` qualifies it. There is no frame for "nothing is
    // selected", so clearing a selection locally means saying the reader holds
    // this one and is no longer watching it — otherwise the host keeps offering
    // presentations to a reader that stopped reading.
    const reader = new ReaderSelection();
    reader.observe("child-1");

    expect(reader.withdraw()).toEqual([{ executionId: "child-1", presentationInterest: false }]);
    expect(reader.selected()).toBeUndefined();
  });

  it("sends nothing when there was no interest to withdraw", () => {
    // Naming an execution the reader never claimed would be a claim.
    const reader = new ReaderSelection();

    expect(reader.withdraw()).toEqual([]);
  });

  it("withdraws only once", () => {
    const reader = new ReaderSelection();
    reader.observe("child-1");
    reader.withdraw();

    expect(reader.withdraw()).toEqual([]);
  });
});

describe("run observation interests", () => {
  it("detaches only when the last view of a run releases its interest", () => {
    const interests = new RunObservationInterestTracker();

    expect(interests.retain("view-a", "run-1")).toEqual([{ kind: "attach", runId: "run-1" }]);
    expect(interests.retain("view-b", "run-1")).toEqual([]);
    expect(interests.release("view-a")).toEqual([]);
    expect(interests.release("view-b")).toEqual([{ kind: "detach", runId: "run-1" }]);
  });

  it("moves the one attachment when a view starts reading another run", () => {
    // One connection names one run, so a second run cannot be attached beside
    // the first: the transport would keep the earlier subscription and every
    // frame of the later one would arrive under the wrong identity. The effect
    // is a move — detach what is held, then attach what is read.
    const interests = new RunObservationInterestTracker();
    interests.retain("view-a", "run-1");

    expect(interests.retain("view-b", "run-2")).toEqual([
      { kind: "detach", runId: "run-1" },
      { kind: "attach", runId: "run-2" },
    ]);
  });

  it("restores the run a remaining view still reads when the other view closes", () => {
    // The move above is not a race between views: run-1 still has a reader, so
    // closing the view that took the connection to run-2 has to bring it back.
    const interests = new RunObservationInterestTracker();
    interests.retain("view-a", "run-1");
    interests.retain("view-b", "run-2");

    expect(interests.release("view-b")).toEqual([
      { kind: "detach", runId: "run-2" },
      { kind: "attach", runId: "run-1" },
    ]);
  });
});
