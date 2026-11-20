import { describe, expect, it } from "vitest";
import {
  emptyGuideProgress, recordCompletion, reviewGuide, skipStep,
  type GuideFacts, type GuidePath,
} from "../../../app/link/guide-progress.js";

/**
 * `docs/user-guide.md` §Guidance capability: "A guide whose version advances keeps
 * the steps already completed under the previous version and re-evaluates the rest;
 * it does not silently mark new steps complete. Skipping a step records it as
 * skipped, never as completed, and the path can be resumed from the first incomplete
 * step." Those are the rules a reader can see going wrong, so they are the ones
 * checked here rather than per component.
 */
const facts = (overrides: Partial<GuideFacts> = {}): GuideFacts => ({
  durableWrites: new Set<string>(),
  selectedResources: new Set<string>(),
  existingRecords: new Set<string>(),
  acknowledged: false,
  ...overrides,
});

function path(version: number, steps: GuidePath["steps"] = [
  { stepId: "configure", title: "Configure a model", body: "Pick a profile.", completion: { kind: "durable_write", subjectRef: "ohara://configuration" } },
  { stepId: "acknowledge", title: "Acknowledge the limits", body: "Read them.", completion: { kind: "acknowledged", by: "user" } },
  { stepId: "inspect", title: "Inspect a record", body: "Open one.", completion: { kind: "record_exists", subjectRef: "ohara://record/1" } },
]): GuidePath {
  return { guideId: "first-use", version, steps };
}

describe("guide progress", () => {
  it("completes a step from its declared fact, not from being looked at", () => {
    const guide = reviewGuide(path(1), undefined, facts({ durableWrites: new Set(["ohara://configuration"]) }));

    expect(guide.steps[0]).toMatchObject({ stepId: "configure", complete: true });
    expect(guide.steps[1]).toMatchObject({ stepId: "acknowledge", complete: false });
    // The first step neither complete nor skipped is the one a reader continues from.
    expect(guide.currentStepId).toBe("acknowledge");
    expect(guide.complete).toBe(false);
  });

  it("keeps completed steps across a version advance and leaves the new ones unevaluated", () => {
    const first = path(1);
    const progress = recordCompletion(emptyGuideProgress(first, "2026-01-01T00:00:00Z"), first,
      facts({ durableWrites: new Set(["ohara://configuration"]), acknowledged: true }), "2026-01-01T00:00:00Z");
    const advanced = path(2, [
      ...first.steps,
      { stepId: "publish", title: "Publish a report", body: "Present at least once.", completion: { kind: "resource_selected", subjectRef: "ohara://report/1" } },
    ]);

    const guide = reviewGuide(advanced, progress, facts());

    expect(guide.steps.filter((step) => step.complete).map((step) => step.stepId)).toEqual(["configure", "acknowledge"]);
    // The step the version added is not complete just because the guide moved.
    expect(guide.steps.find((step) => step.stepId === "publish")?.complete).toBe(false);
    expect(guide.complete).toBe(false);
  });

  it("records a skipped step as skipped and resumes from the first incomplete one", () => {
    const first = path(1);
    const skipped = skipStep(emptyGuideProgress(first, "2026-01-01T00:00:00Z"), first, "configure", "2026-01-01T00:00:01Z");

    expect(skipped.skippedStepIds).toEqual(["configure"]);
    expect(skipped.completedStepIds).toEqual([]);
    const guide = reviewGuide(first, skipped, facts());
    expect(guide.steps[0]).toMatchObject({ stepId: "configure", complete: false, skipped: true });
    expect(guide.currentStepId).toBe("acknowledge");
    // A skipped required step does not complete the path.
    expect(guide.complete).toBe(false);
  });

  it("drops a skip once the step's fact becomes true", () => {
    const first = path(1);
    const skipped = skipStep(emptyGuideProgress(first, "2026-01-01T00:00:00Z"), first, "configure", "2026-01-01T00:00:01Z");
    const completed = recordCompletion(skipped, first, facts({ durableWrites: new Set(["ohara://configuration"]) }), "2026-01-01T00:00:02Z");

    expect(completed.completedStepIds).toEqual(["configure"]);
    expect(completed.skippedStepIds).toEqual([]);
  });

  it("completes the path when every required step is complete and ignores optional ones", () => {
    const withOptional: GuidePath = {
      guideId: "first-use", version: 1,
      steps: [
        { stepId: "configure", title: "Configure", body: "", completion: { kind: "durable_write", subjectRef: "ohara://configuration" } },
        { stepId: "tour", title: "Optional tour", body: "", completion: { kind: "acknowledged", by: "user" }, optional: true },
      ],
    };
    const guide = reviewGuide(withOptional, undefined, facts({ durableWrites: new Set(["ohara://configuration"]) }));

    expect(guide.complete).toBe(true);
    expect(guide.steps[1]).toMatchObject({ optional: true, complete: false });
  });
});
