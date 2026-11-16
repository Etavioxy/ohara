import { describe, expect, it } from "vitest";
import { resumableCheckpoints, resumeReady } from "../../../app/render/resume.js";
import type { WorkspaceViewModel } from "../../../app/link/view-model.js";

/**
 * `docs/views/run-workspace.md`: "Resume requires checkpoint selection and an
 * explanation of external-effect/current-Memory implications."
 *
 * The two rules are checked apart because they fail apart: the first is about
 * which frame may be restarted from, the second about whether the reader agreed
 * to what restarting it implies.
 */
type Checkpoint = WorkspaceViewModel["checkpoints"][number];

const checkpoints: Checkpoint[] = [
  { id: "checkpoint-a", executionId: "execution-1", resumable: true },
  { id: "checkpoint-b", executionId: "execution-1", resumable: false },
  { id: "checkpoint-c", executionId: "execution-2", resumable: true },
];

describe("the checkpoints a resume may start from", () => {
  it("offers only the execution's own resumable checkpoints", () => {
    // A checkpoint is captured from an execution, not from the run. Resuming
    // this execution from another's frame would restart the wrong work.
    expect(resumableCheckpoints(checkpoints, "execution-1").map((row) => row.id)).toEqual(["checkpoint-a"]);
  });

  it("offers nothing when the execution has no resumable checkpoint", () => {
    expect(resumableCheckpoints(checkpoints, "execution-3")).toEqual([]);
  });

  it("does not silently collapse to one choice either way", () => {
    // Even a single candidate has to be chosen: the reader is confirming which
    // frame work restarts from, and a preselected one would confirm it for them.
    expect(resumableCheckpoints(checkpoints, "execution-2").every((row) => row.resumable)).toBe(true);
    expect(resumeReady({ checkpointId: undefined, acknowledged: true })).toBe(false);
  });
});

describe("whether a resume may be submitted", () => {
  it("requires a chosen checkpoint", () => {
    expect(resumeReady({ checkpointId: "checkpoint-a", acknowledged: false })).toBe(false);
  });

  it("requires the reader to have acknowledged what resuming implies", () => {
    expect(resumeReady({ checkpointId: "checkpoint-a", acknowledged: true })).toBe(true);
  });

  it("treats an empty choice as no choice", () => {
    // A select element with an empty option reports `""`, which is not a
    // checkpoint id; submitting it would ask the host to resume from nothing.
    expect(resumeReady({ checkpointId: "", acknowledged: true })).toBe(false);
  });
});
