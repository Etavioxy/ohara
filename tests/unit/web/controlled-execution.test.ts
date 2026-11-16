import { describe, expect, it } from "vitest";
import { ReaderSelection } from "../../../app/link/observation-interests.js";
import { controlledExecutionId } from "../../../app/link/view-model.js";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";

/**
 * `docs/run-observation-attachment.md`: "A reader that stops observing keeps the
 * selection it holds and states it again with `presentationInterest: false`."
 *
 * The selection therefore has two readers with two questions. What is being
 * *read* answers the display, so a withdrawn reader reads nothing and the run's
 * main execution shows. What is being *held* answers control: pressing Escape is
 * not a request to stop a different execution.
 */
function store(): InMemoryProjectionStore {
  const projection = new InMemoryProjectionStore();
  projection.apply({
    type: "snapshot", runId: "run-1", cursor: "c1",
    state: {
      executions: [
        { id: "main-1", role: "main", generation: "1", state: "running", revision: 5 },
        { id: "child-1", role: "child", parentId: "main-1", generation: "1", state: "running", revision: 2 },
      ],
      checkpoints: [],
      activeEntryRefs: [],
    },
  });
  return projection;
}

describe("the execution a control acts on", () => {
  it("is the one the reader selected", () => {
    const reader = new ReaderSelection();
    reader.observe("child-1");

    expect(controlledExecutionId(store().state(), reader)).toBe("child-1");
  });

  it("is still the selected one after the reader withdraws its interest", () => {
    // This is the case Escape produces. Falling back to the main execution here
    // would make the next Stop act on an execution the reader stopped reading.
    const reader = new ReaderSelection();
    reader.observe("child-1");
    reader.withdraw();

    expect(reader.selected()).toBeUndefined();
    expect(controlledExecutionId(store().state(), reader)).toBe("child-1");
  });

  it("is the run's main execution when the reader never selected", () => {
    expect(controlledExecutionId(store().state(), new ReaderSelection())).toBe("main-1");
  });

  it("is nothing when the run has no main execution to fall back to", () => {
    const projection = new InMemoryProjectionStore();
    projection.apply({
      type: "snapshot", runId: "run-1", cursor: "c1",
      state: { executions: [{ id: "child-1", role: "child", generation: "1", state: "running", revision: 1 }], checkpoints: [] },
    });

    expect(controlledExecutionId(projection.state(), new ReaderSelection())).toBeUndefined();
  });

  it("falls back to the default execution after a reset forgets the selection", () => {
    // A reset replaces the dataset, so the held selection named an execution the
    // new dataset does not contain. Forgetting it is what stops a control from
    // being aimed at a stale identity.
    const reader = new ReaderSelection();
    reader.observe("child-1");
    reader.forget();

    expect(controlledExecutionId(store().state(), reader)).toBe("main-1");
  });
});
