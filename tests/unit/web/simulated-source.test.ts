import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

function seeded(): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "execution-1",
    cursor: "cursor-1",
    state: {
      executions: [{ id: "execution-1", role: "main", generation: "1", state: "running", revision: 1 }],
      checkpoints: [],
      activeEntryRefs: [],
    },
  } satisfies ServerFrame);
  return store;
}

describe("simulated source in the view model", () => {
  it("reports no simulated source for an ordinary host", () => {
    const view = deriveViewModel(seeded().state(), viewInputs());

    // A production host has no development surface, so the workspace must not
    // claim its data is simulated.
    expect(view.simulated).toBeUndefined();
  });

  it("carries the scenario identity a reader needs to judge the data", () => {
    const view = deriveViewModel(seeded().state(), viewInputs({
      simulated: {
        scenarioId: "recursive-work",
        seed: "fixed",
        position: 5,
        gates: ["inspect-waiting"],
        unsupported: [],
        verdicts: [],
        packs: [{ id: "recursive-work", title: "Investigate", description: "Parallel questions." }],
      },
    }));

    expect(view.simulated).toEqual({
      scenarioId: "recursive-work",
      seed: "fixed",
      position: 5,
      gates: ["inspect-waiting"],
      unsupported: [],
      verdicts: [],
      packs: [{ id: "recursive-work", title: "Investigate", description: "Parallel questions." }],
    });
  });

  it("keeps the simulated source out of the execution facts", () => {
    // The indicator describes where the data came from; it must not become a
    // second execution state that could disagree with the recorded one.
    const view = deriveViewModel(seeded().state(), viewInputs({
      simulated: { scenarioId: "s", seed: "x", position: 0, gates: [], unsupported: [], verdicts: [], packs: [] },
    }));

    expect(view.executions).toEqual([
      {
        id: "execution-1", role: "main", state: "running", selected: true, label: "main", depth: 0,
        stateToken: "var(--color-exec-running)", stateLabel: "running", stateShape: "▶",
      },
    ]);
  });
});
