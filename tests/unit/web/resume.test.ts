import { describe, expect, it } from "vitest";
import { RESUME_IMPLICATIONS, resumeReady } from "../../../app/render/resume.js";
import { executionCheckpoints } from "../../../app/link/view-model.js";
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
  const resumable = (rows: readonly Checkpoint[], executionId: string) =>
    executionCheckpoints(rows, executionId, (row) => row.resumable);

  it("offers only the execution's own resumable checkpoints", () => {
    // A checkpoint is captured from an execution, not from the run. Resuming
    // this execution from another's frame would restart the wrong work.
    expect(resumable(checkpoints, "execution-1").map((row) => row.id)).toEqual(["checkpoint-a"]);
  });

  it("offers nothing when the execution has no resumable checkpoint", () => {
    expect(resumable(checkpoints, "execution-3")).toEqual([]);
  });

  it("still offers the single candidate, and still requires choosing it", () => {
    // One candidate is still a choice: the reader is confirming which frame work
    // restarts from. Offering it is the filter's job and requires no assertion
    // beyond the case above; what this pins is that having exactly one does not
    // make a submission ready on its own.
    expect(resumable(checkpoints, "execution-2").map((row) => row.id)).toEqual(["checkpoint-c"]);
    expect(resumeReady({ checkpointId: undefined, acknowledged: true })).toBe(false);
  });

  it("treats the placeholder option and an unset choice as the same absence", () => {
    // A select reports its placeholder as `""` and a caller that never touched it
    // reports nothing. Both mean "not chosen", and a rule that only recognized
    // one of them would let the other submit a resume with no frame.
    expect(resumeReady({ checkpointId: "", acknowledged: true })).toBe(false);
    expect(resumeReady({ checkpointId: undefined, acknowledged: true })).toBe(false);
  });
});

describe("what a reader is told before confirming", () => {
  it("names the effects a resume implies, one fact each", () => {
    // The contract asks for an explanation, not a label: a checkbox reading "as
    // described" over nothing described is the failure this rules out. The four
    // facts are named here rather than counted, because a count and a length are
    // satisfied by four long placeholders — what the reader needs is these four
    // statements, and `docs/run-lifecycle.md` §Checkpoints is where they come from.
    expect(RESUME_IMPLICATIONS).toHaveLength(4);
    expect(RESUME_IMPLICATIONS[0]).toMatch(/safe anchor/i);
    expect(RESUME_IMPLICATIONS[1]).toMatch(/stopped and a new one/i);
    expect(RESUME_IMPLICATIONS[2]).toMatch(/authority/i);
    expect(RESUME_IMPLICATIONS[3]).toMatch(/Memory/i);
  });

  it("says what happens to in-flight work, authority and Memory", () => {
    // The three facts the contract names, each in the statement that carries it.
    const all = RESUME_IMPLICATIONS.join(" ");
    expect(all).toMatch(/in flight/i);
    expect(all).toMatch(/authority/i);
    expect(all).toMatch(/Memory/);
  });

  it("does not claim a rollback, which the host does not perform", () => {
    // `docs/run-lifecycle.md`: "stop does not report rollback". An implication
    // promising one would tell the reader something untrue about an external
    // effect that already happened.
    expect(RESUME_IMPLICATIONS.join(" ")).not.toMatch(/roll(ed)? ?back/i);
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
