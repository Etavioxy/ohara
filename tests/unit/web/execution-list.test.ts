import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

function seeded(): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "root",
    cursor: "cursor-1",
    state: {
      executions: [
        { id: "root", role: "main", generation: "1", state: "waiting", revision: 3 },
        { id: "child-a", role: "child", parentId: "root", generation: "1", state: "running", revision: 1 },
        { id: "child-b", role: "child", parentId: "root", generation: "1", state: "waiting", revision: 1 },
        { id: "grandchild", role: "child", parentId: "child-a", generation: "1", state: "running", revision: 1 },
      ],
      checkpoints: [],
      activeEntryRefs: [],
    },
  } satisfies ServerFrame);
  return store;
}

describe("execution list identity", () => {
  it("gives every execution a distinct label", () => {
    // Three rows all reading "child" cannot be told apart, so a reader cannot
    // say which one is waiting or which one a selection would open.
    const view = deriveViewModel(seeded().state(), viewInputs());

    const labels = view.executions.map((execution) => execution.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("nests a child under its recorded parent rather than listing it flat", () => {
    const view = deriveViewModel(seeded().state(), viewInputs());

    const byId = new Map(view.executions.map((execution) => [execution.id, execution]));
    expect(byId.get("root")?.depth).toBe(0);
    expect(byId.get("child-a")?.depth).toBe(1);
    expect(byId.get("grandchild")?.depth).toBe(2);
  });

  it("orders a parent before its children so the nesting reads top to bottom", () => {
    const view = deriveViewModel(seeded().state(), viewInputs());

    const order = view.executions.map((execution) => execution.id);
    expect(order.indexOf("root")).toBeLessThan(order.indexOf("child-a"));
    expect(order.indexOf("child-a")).toBeLessThan(order.indexOf("grandchild"));
  });

  it("keeps the main execution labelled as the run rather than as a role word", () => {
    const view = deriveViewModel(seeded().state(), viewInputs());

    expect(view.executions.find((execution) => execution.id === "root")?.label).toBe("main");
  });

  it("does not invent a parent for an execution whose parent is absent", () => {
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot",
      runId: "orphan",
      cursor: "c",
      state: {
        executions: [{ id: "orphan", role: "child", parentId: "gone", generation: "1", state: "running", revision: 1 }],
        checkpoints: [],
        activeEntryRefs: [],
      },
    } satisfies ServerFrame);

    const [row] = deriveViewModel(store.state(), viewInputs()).executions;

    expect(row?.depth).toBe(0);
    expect(row?.label).toBe("child 1");
  });
});

describe("execution labels across the whole tree", () => {
  it("does not let a grandchild's label collide with its parent's", () => {
    // Sibling numbering alone is not enough: two children of `child-a` both
    // read "child 1", which is also what `child-a` itself reads. A reader
    // cannot then say which row a label names.
    const store = new InMemoryProjectionStore();
    store.apply({
      type: "snapshot",
      runId: "root",
      cursor: "c",
      state: {
        executions: [
          { id: "root", role: "main", generation: "1", state: "running", revision: 1 },
          { id: "child-a", role: "child", parentId: "root", generation: "1", state: "running", revision: 1 },
          { id: "child-b", role: "child", parentId: "root", generation: "1", state: "running", revision: 1 },
          { id: "grandchild-1", role: "child", parentId: "child-a", generation: "1", state: "running", revision: 1 },
          { id: "grandchild-2", role: "child", parentId: "child-a", generation: "1", state: "running", revision: 1 },
        ],
        checkpoints: [],
        activeEntryRefs: [],
      },
    } satisfies ServerFrame);

    const labels = deriveViewModel(store.state(), viewInputs()).executions.map((execution) => execution.label);

    expect(new Set(labels).size).toBe(labels.length);
  });
});
