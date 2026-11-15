import { describe, expect, it } from "vitest";
import { RunObservationInterestTracker } from "../../../app/link/observation-interests.js";

describe("run observation interests", () => {
  it("detaches only when the last view of a run releases its interest", () => {
    const interests = new RunObservationInterestTracker();

    expect(interests.retain("view-a", "run-1")).toEqual([{ kind: "attach", runId: "run-1" }]);
    expect(interests.retain("view-b", "run-1")).toEqual([]);
    expect(interests.release("view-a")).toEqual([]);
    expect(interests.release("view-b")).toEqual([{ kind: "detach", runId: "run-1" }]);
  });
});
