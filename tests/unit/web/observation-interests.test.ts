import { describe, expect, it } from "vitest";
import { ReaderSelection, RunObservationInterestTracker, selectionFrames } from "../../../app/link/observation-interests.js";

describe("reader selection", () => {
  it("withdraws interest from the execution it is leaving before claiming the next", () => {
    expect(selectionFrames("execution-1", "child-2")).toEqual([
      { executionId: "execution-1", presentationInterest: false },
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
      { executionId: "child-1", presentationInterest: false },
      { executionId: "child-2", presentationInterest: true },
    ]);
    expect(reader.selected()).toBe("child-2");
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
});
