/**
 * The guidance capability.
 *
 * `docs/user-guide.md` §Guidance capability: "A guide is a declared path, not a
 * component. The capability owns the path model, step completion and progress
 * retention; a caller supplies the path and the facts that complete each step."
 * And: "Completion is evaluated against the declared fact, not against interaction
 * with the guide."
 *
 * So this module holds no page and no interaction. It answers one question — which
 * steps of this path are complete under these facts — and it answers it the same way
 * wherever a caller chooses to present the path. A version advance keeps what was
 * completed under the previous version and re-evaluates the rest; it never marks a
 * new step complete because the guide moved.
 */

/** The four facts a step's completion may rest on. */
export type StepCompletion =
  | { kind: "durable_write"; subjectRef: string }
  | { kind: "resource_selected"; subjectRef: string }
  | { kind: "record_exists"; subjectRef: string }
  | { kind: "acknowledged"; by: "user" };

export interface GuideStep {
  stepId: string;
  title: string;
  body: string;
  completion: StepCompletion;
  optional?: boolean;
}

export interface GuidePath {
  guideId: string;
  version: number;
  steps: GuideStep[];
}

/**
 * What this device remembers about one guide.
 *
 * Progress is device-local and versioned: the version it was recorded under travels
 * with it, so a path that advanced can keep the steps it had completed without
 * claiming anything about the steps it added.
 */
export interface GuideProgress {
  guideId: string;
  version: number;
  completedStepIds: string[];
  skippedStepIds: string[];
  updatedAt: string;
}

/**
 * The facts a step's completion can be decided from.
 *
 * Each set names the subjects that have the fact. An absent subject is a fact that
 * has not been established, which is why these are sets of references rather than
 * booleans: "which record exists" is what a step named, and a boolean could only say
 * that some record does.
 */
export interface GuideFacts {
  /** Subjects whose write an owning store acknowledged. */
  durableWrites: ReadonlySet<string>;
  /** Subjects whose selection was committed. */
  selectedResources: ReadonlySet<string>;
  /** Subjects that are readable. */
  existingRecords: ReadonlySet<string>;
  /** Whether the reader gave an explicit acknowledgment. */
  acknowledged: boolean;
}

export const EMPTY_GUIDE_FACTS: GuideFacts = {
  durableWrites: new Set(),
  selectedResources: new Set(),
  existingRecords: new Set(),
  acknowledged: false,
};

/** Whether one step's declared fact holds. */
export function stepComplete(step: GuideStep, facts: GuideFacts): boolean {
  const completion = step.completion;
  switch (completion.kind) {
    case "durable_write":
      return facts.durableWrites.has(completion.subjectRef);
    case "resource_selected":
      return facts.selectedResources.has(completion.subjectRef);
    case "record_exists":
      return facts.existingRecords.has(completion.subjectRef);
    case "acknowledged":
      // The only completion a reader can supply by saying so, and the only one that
      // does not cite a subject: an acknowledgment is about the step itself.
      return facts.acknowledged;
  }
}

/** One step with what the panel needs to render it. */
export interface GuideStepView {
  stepId: string;
  title: string;
  body: string;
  optional: boolean;
  complete: boolean;
  skipped: boolean;
  /** Whether this is the step a reader continues from. */
  current: boolean;
  /**
   * The fact the step completes on.
   *
   * Carried so the presentation can offer the one action a reader may take: only an
   * `acknowledged` step is completed by the reader saying so, and showing that
   * control beside a step whose fact is a durable write would offer a button that
   * cannot complete it.
   */
  completion: StepCompletion["kind"];
}

/** A path and the state of its steps under the current facts. */
export interface GuideView {
  guideId: string;
  version: number;
  steps: GuideStepView[];
  /** The first step that is neither complete nor skipped, when there is one. */
  currentStepId?: string;
  /** Completed steps that count toward the path; optional ones do not block it. */
  complete: boolean;
}

/**
 * The path's state under these facts and this recorded progress.
 *
 * A step is complete when its declared fact holds *or* the recorded progress already
 * completed it under a version this path continues — `docs/user-guide.md` §Guidance
 * capability: "A guide whose version advances keeps the steps already completed under
 * the previous version and re-evaluates the rest." A step is skipped only when it was
 * explicitly skipped and its fact still does not hold: skipping is not completing, so
 * a fact that later becomes true supersedes the skip.
 */
export function reviewGuide(path: GuidePath, progress: GuideProgress | undefined, facts: GuideFacts): GuideView {
  const carried = carriedCompletion(path, progress);
  const skipped = new Set(progress?.skippedStepIds ?? []);
  const steps = path.steps.map((step): GuideStepView => {
    const byFact = stepComplete(step, facts);
    const complete = byFact || carried.has(step.stepId);
    return {
      stepId: step.stepId,
      title: step.title,
      body: step.body,
      optional: step.optional === true,
      complete,
      // A step whose fact now holds is not skipped, whatever was recorded earlier.
      skipped: !complete && skipped.has(step.stepId),
      current: false,
      completion: step.completion.kind,
    };
  });
  const currentIndex = steps.findIndex((step) => !step.complete && !step.skipped);
  const current = currentIndex < 0 ? undefined : steps[currentIndex]!;
  if (current !== undefined) current.current = true;
  return {
    guideId: path.guideId,
    version: path.version,
    steps,
    ...(current === undefined ? {} : { currentStepId: current.stepId }),
    // Complete when every required step is complete. A skipped required step does
    // not complete the path: skipping is a reader's decision about this sitting, not
    // a statement that the fact it wanted now exists.
    complete: steps.every((step) => step.optional || step.complete),
  };
}

/**
 * The steps a recorded progress still counts for this path.
 *
 * Progress recorded under the same guide continues to count; progress under an older
 * version counts for the steps whose identifiers survive. A newer version's progress
 * is not applied to an older path: the reader has moved past this declaration, and
 * reading it backward would resurrect a path they already finished.
 */
function carriedCompletion(path: GuidePath, progress: GuideProgress | undefined): Set<string> {
  if (progress === undefined || progress.guideId !== path.guideId) return new Set();
  if (progress.version > path.version) return new Set();
  const declared = new Set(path.steps.map((step) => step.stepId));
  return new Set(progress.completedStepIds.filter((stepId) => declared.has(stepId)));
}

/**
 * Records that this device skipped one step.
 *
 * Skipping is its own list, not a completion: the two are different facts about a
 * step, and collapsing them is what `docs/user-guide.md` forbids — "Skipping a step
 * records it as skipped, never as completed."
 */
export function skipStep(progress: GuideProgress, path: GuidePath, stepId: string, at: string): GuideProgress {
  if (!path.steps.some((step) => step.stepId === stepId) || progress.completedStepIds.includes(stepId)) return progress;
  if (progress.skippedStepIds.includes(stepId)) return progress;
  return { ...progress, version: path.version, skippedStepIds: [...progress.skippedStepIds, stepId], updatedAt: at };
}

/**
 * Records the steps whose facts now hold.
 *
 * Completion is recorded from the fact, so a reader who completes a step by doing the
 * work does not also have to tell the guide. A step that was skipped and whose fact
 * now holds leaves the skipped list: the skip described a state that has ended.
 */
export function recordCompletion(
  progress: GuideProgress,
  path: GuidePath,
  facts: GuideFacts,
  at: string,
): GuideProgress {
  const completed = new Set(progress.completedStepIds);
  const skipped = new Set(progress.skippedStepIds);
  for (const step of path.steps) {
    if (!stepComplete(step, facts)) continue;
    completed.add(step.stepId);
    skipped.delete(step.stepId);
  }
  const completedStepIds = path.steps.map((step) => step.stepId).filter((stepId) => completed.has(stepId));
  const skippedStepIds = path.steps
    .map((step) => step.stepId)
    .filter((stepId) => skipped.has(stepId) && !completed.has(stepId));
  const unchanged = completedStepIds.length === progress.completedStepIds.length
    && skippedStepIds.length === progress.skippedStepIds.length;
  if (unchanged && progress.version === path.version) return progress;
  return { guideId: path.guideId, version: path.version, completedStepIds, skippedStepIds, updatedAt: at };
}

/** A fresh progress for a guide this device has never seen. */
export function emptyGuideProgress(path: GuidePath, at: string): GuideProgress {
  return { guideId: path.guideId, version: path.version, completedStepIds: [], skippedStepIds: [], updatedAt: at };
}
