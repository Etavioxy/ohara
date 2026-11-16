/**
 * The rules a resume has to satisfy before it is submitted.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "Resume requires
 * checkpoint selection and an explanation of external-effect/current-Memory
 * implications." Both halves are rules rather than markup, so they live here and
 * the control bar renders their verdict: picking the first resumable checkpoint
 * would submit work from a frame the reader never chose, and resuming behind a
 * bare checkbox would ask the reader to accept effects nobody described.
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
  return executionCheckpoints(checkpoints, executionId, (checkpoint) => checkpoint.resumable);
}

/**
 * One execution's checkpoints that satisfy `usable`.
 *
 * The filter is stated once because three callers ask it — this module's two
 * controls and the composition root choosing where a Fork branches — and a third
 * copy is how one of them starts offering another execution's frame.
 */
export function executionCheckpoints(
  checkpoints: readonly Checkpoint[],
  executionId: string,
  usable: (checkpoint: Checkpoint) => boolean,
): Checkpoint[] {
  return checkpoints.filter((checkpoint) => checkpoint.executionId === executionId && usable(checkpoint));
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

/**
 * What restarting from a checkpoint implies, one fact per line.
 *
 * The acknowledgement is a confirmation of these statements, so the statements
 * have to be present and say what actually happens. They are taken from
 * [run-lifecycle](../../docs/run-lifecycle.md) §Resume, which owns them: work
 * restarts from the checkpoint's safe anchor rather than from a partial stream,
 * the generation that was running is stopped and replaced, the old one and its
 * later history are kept, authority is revalidated as it stands now, and shared
 * Memory is read as it stands now.
 *
 * Named here rather than written into the component so that "the reader was told
 * something" is a property a check can hold: a component that renders a checkbox
 * labelled "as described" with nothing described would satisfy the type of the
 * control bar and fail its contract.
 */
export const RESUME_IMPLICATIONS: readonly string[] = [
  "Work restarts from the checkpoint's safe anchor; a request that was in flight restarts logically, not from its partial stream.",
  "The running generation is stopped and a new one continues the work; the old generation and its later history are kept.",
  "Authority is checked again as it stands now, so access revoked since the checkpoint is not regained.",
  "Shared Memory is read as it stands now, and changes made since the checkpoint are supplied to the model.",
];
