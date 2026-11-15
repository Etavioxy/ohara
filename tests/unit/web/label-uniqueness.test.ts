import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

function tree(executions: { id: string; parentId?: string }[]): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "root",
    cursor: "c",
    state: {
      executions: [
        { id: "root", role: "main", generation: "1", state: "running", revision: 1 },
        ...executions.map((execution) => ({
          id: execution.id,
          role: "child" as const,
          ...(execution.parentId === undefined ? {} : { parentId: execution.parentId }),
          generation: "1",
          state: "running" as const,
          revision: 1,
        })),
      ],
      checkpoints: [],
      activeEntryRefs: [],
    },
  } satisfies ServerFrame);
  return store;
}

describe("execution labels are unique across every tree shape", () => {
  it("distinguishes two single-child parents at the same depth", () => {
    // Numbering siblings alone is not enough: two parents that each have one
    // child produce the same label for both children.
    const store = tree([
      { id: "a", parentId: "root" },
      { id: "b", parentId: "root" },
      { id: "a1", parentId: "a" },
      { id: "b1", parentId: "b" },
    ]);

    const labels = deriveViewModel(store.state(), viewInputs()).executions.map((execution) => execution.label);

    expect(new Set(labels).size).toBe(labels.length);
  });

  it("distinguishes a deep chain of single children", () => {
    const store = tree([
      { id: "a", parentId: "root" },
      { id: "a1", parentId: "a" },
      { id: "a2", parentId: "a1" },
    ]);

    const labels = deriveViewModel(store.state(), viewInputs()).executions.map((execution) => execution.label);

    expect(new Set(labels).size).toBe(labels.length);
  });

  it("stays stable across reads", () => {
    const store = tree([{ id: "a", parentId: "root" }, { id: "a1", parentId: "a" }]);

    const first = deriveViewModel(store.state(), viewInputs()).executions.map((execution) => execution.label);
    const second = deriveViewModel(store.state(), viewInputs()).executions.map((execution) => execution.label);

    expect(second).toEqual(first);
  });
});
