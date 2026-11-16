/**
 * The rules a resume has to satisfy before it is submitted.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "Resume requires
 * checkpoint selection and an explanation of external-effect/current-Memory
 * implications." Both halves are rules rather than markup, so they live here and
 * the control bar renders their verdict: picking the first resumable checkpoint
 * would submit work from a frame the reader never chose, and resuming without the
 * explanation would ask the reader to accept effects they were not told about.
 */

import type { WorkspaceViewModel } from "../link/view-model.ts";

type Checkpoint = WorkspaceViewModel["checkpoints"][number];

/**
 * The checkpoints a resume could start from.
 *
 * A checkpoint belongs to the execution it was captured from, so only that
 * execution's resumable ones are offered. Offering another execution's would
 * resume this execution from a frame recorded in a different one.
 */
export function resumableCheckpoints(checkpoints: readonly Checkpoint[], executionId: string): Checkpoint[] {
  return checkpoints.filter((checkpoint) => checkpoint.resumable && checkpoint.executionId === executionId);
}

/** What a resume will do, in the words the reader confirms. */
export interface ResumeIntent {
  checkpointId: string | undefined;
  acknowledged: boolean;
}

/**
 * Whether the resume may be submitted.
 *
 * Two separate facts, both required: which frame to restart from, and that the
 * reader has read what restarting from it implies for pending external effects
 * and current Memory. An acknowledged but unchosen resume has nothing to submit;
 * a chosen but unacknowledged one has not been agreed to.
 */
export function resumeReady(intent: ResumeIntent): boolean {
  return intent.checkpointId !== undefined && intent.checkpointId !== "" && intent.acknowledged;
}
