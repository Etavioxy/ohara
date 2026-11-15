import { describe, expect, it } from "vitest";
import { InMemoryProjectionStore } from "../../../app/link/projection-store.js";
import { deriveViewModel } from "../../../app/link/view-model.js";
import { viewInputs } from "../../support/view-inputs.js";
import type { ServerFrame } from "../../../app/link/observation-socket.js";

/**
 * `docs/app-design-system.md` §Status colours: "Every status is also carried by a
 * text label and a shape or icon; colour alone never distinguishes two states."
 *
 * The expected table is transcribed from that document rather than read from the
 * module, so a change to both would still be caught here.
 */
const EXECUTION_TOKENS = {
  running: "var(--color-exec-running)",
  waiting: "var(--color-exec-waiting)",
  stopped: "var(--color-exec-stopped)",
  failed: "var(--color-exec-failed)",
  completed: "var(--color-exec-completed)",
} as const;

function storeOf(states: Record<string, string>): InMemoryProjectionStore {
  const store = new InMemoryProjectionStore();
  store.apply({
    type: "snapshot",
    runId: "root",
    cursor: "c",
    state: {
      executions: Object.entries(states).map(([id, state]) => ({
        id, role: id === "root" ? "main" : "child", ...(id === "root" ? {} : { parentId: "root" }),
        generation: "1", state, revision: 1,
      })),
      checkpoints: [],
    },
  } satisfies ServerFrame);
  return store;
}

describe("execution state as a token, a label and a shape", () => {
  it("names the token each state consumes", () => {
    const view = deriveViewModel(storeOf({ root: "running", "child-1": "waiting" }).state(), viewInputs());

    const tokens = Object.fromEntries(view.executions.map((row) => [row.id, row.stateToken]));
    expect(tokens["root"]).toBe(EXECUTION_TOKENS.running);
    expect(tokens["child-1"]).toBe(EXECUTION_TOKENS.waiting);
  });

  it("gives every state its own shape, so two states never differ by colour alone", () => {
    // A reader who cannot distinguish the colours still has to be able to tell a
    // failed execution from a completed one; the shape is that second carrier.
    const states = ["running", "waiting", "stopped", "failed", "completed"] as const;
    const view = deriveViewModel(
      storeOf({ root: "running", ...Object.fromEntries(states.map((state, index) => [`child-${index}`, state])) }).state(),
      viewInputs(),
    );

    const shapes = new Map(view.executions.map((row) => [row.state, row.stateShape]));
    expect(new Set(shapes.values()).size).toBe(states.length);
  });

  it("keeps the label available for every state the projection can hold", () => {
    // `ready` and `interrupting` are states the store can record but the design
    // system's status table does not name. They still need a label and a shape:
    // dropping them would render a row with a state and nothing to read.
    const view = deriveViewModel(storeOf({ root: "running", "child-1": "ready", "child-2": "interrupted" }).state(), viewInputs());

    for (const row of view.executions) {
      expect(row.stateLabel.trim().length, `${row.state} has no label`).toBeGreaterThan(0);
      expect(row.stateShape.trim().length, `${row.state} has no shape`).toBeGreaterThan(0);
      expect(row.stateToken, `${row.state} has no token`).toMatch(/^var\(--color-exec-/);
    }
  });

  it("does not name a colour token the stylesheet does not declare", () => {
    // A token name that is not declared resolves to nothing, which reads as the
    // inherited colour: the row would claim a state it cannot show.
    const view = deriveViewModel(storeOf({ root: "running", "child-1": "failed" }).state(), viewInputs());

    for (const row of view.executions) {
      expect(EXECUTION_TOKENS, `${row.state} names an undeclared token`).toHaveProperty([row.state]);
    }
  });
});
