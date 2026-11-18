import { describe, expect, it } from "vitest";
import { OrchestrationService } from "../../../src/run/orchestration.js";

describe("OrchestrationService", () => {
  it("records a delivery with its identity, generation, condition and state", () => {
    const orchestration = new OrchestrationService();

    const delivery = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "ohara://material/prompt-1?revision=1",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    expect(delivery).toMatchObject({ executionId: "execution-1", generation: "1", state: "pending" });
    expect(delivery.deliveryId).toBeDefined();
  });

  it("accepts a time condition with an instant and a hook condition with an event reference", () => {
    const orchestration = new OrchestrationService();

    const timed = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "time", at: "2026-01-01T00:00:00Z" },
      expectedRevision: 1,
    });
    const hooked = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "hook", eventKind: "turn_settled" },
      expectedRevision: 1,
    });

    expect(timed.condition).toEqual({ kind: "time", at: "2026-01-01T00:00:00Z" });
    expect(hooked.condition).toEqual({ kind: "hook", eventKind: "turn_settled" });
  });

  it("schedules each delivery once", () => {
    const orchestration = new OrchestrationService();
    orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    expect(orchestration.pendingFor("execution-1")).toHaveLength(1);
    orchestration.markDelivered(orchestration.pendingFor("execution-1")[0]!.deliveryId);
    expect(orchestration.pendingFor("execution-1")).toHaveLength(0);
  });

  it("cancels only before submission and otherwise returns the recorded state", () => {
    const orchestration = new OrchestrationService();
    const delivery = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    expect(orchestration.cancel(delivery.deliveryId).state).toBe("cancelled");

    const submitted = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });
    orchestration.markDelivered(submitted.deliveryId);

    expect(orchestration.cancel(submitted.deliveryId).state).toBe("delivered");
  });

  it("invalidates pending deliveries from a superseded generation but keeps them inspectable", () => {
    const orchestration = new OrchestrationService();
    orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    orchestration.invalidateGeneration("execution-1", "1");

    const deliveries = orchestration.allFor("execution-1");
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.state).toBe("invalidated");
    expect(orchestration.pendingFor("execution-1")).toHaveLength(0);
  });

  it("does not evaluate model-generated predicate code", () => {
    const orchestration = new OrchestrationService();

    expect(() =>
      orchestration.schedule({
        executionId: "execution-1",
        generation: "1",
        promptRef: "p",
        condition: { kind: "hook", eventKind: "turn_settled" },
        expectedRevision: 1,
        predicate: "() => true",
      } as never),
    ).toThrow(/predicate/);
  });
});

/**
 * `docs/storage.md` §Schema names the `orchestration` table. A delivery that
 * lived only in the process would be lost by the restart that has to decide
 * whether it still fires.
 */
describe("persisted deliveries", () => {
  function recordingStore() {
    const rows = new Map<
      string,
      { id: string; executionId: string; generation: string; conditionJson: string; promptRef: string; state: string }
    >();
    return {
      rows,
      recordOrchestration: (row: {
        id: string;
        executionId: string;
        generation: string;
        conditionJson: string;
        promptRef: string;
        state: string;
      }) => {
        rows.set(row.id, {
          id: row.id,
          executionId: row.executionId,
          generation: row.generation,
          conditionJson: row.conditionJson,
          promptRef: row.promptRef,
          state: row.state,
        });
      },
      updateOrchestrationState: (id: string, state: string) => {
        const row = rows.get(id);
        if (row !== undefined) row.state = state;
      },
      readOrchestration: (id: string) => rows.get(id),
      readOrchestrationOf: (executionId: string) =>
        [...rows.values()].filter((row) => row.executionId === executionId),
    };
  }

  it("writes a delivery when it is scheduled", () => {
    const store = recordingStore();
    const orchestration = new OrchestrationService({ store });

    const delivery = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "ohara://material/prompt-1?revision=1",
      condition: { kind: "time", at: "2026-01-02T00:00:00.000Z" },
      expectedRevision: 1,
    });

    // Written when scheduled, not when it fires: a restart has to know a
    // delivery was pending in order to decide whether it still should be.
    expect(store.rows.get(delivery.deliveryId)).toMatchObject({ state: "pending" });
    expect(store.rows.get(delivery.deliveryId)?.conditionJson).toContain("2026-01-02");
  });

  it("writes the state a delivery reaches", () => {
    const store = recordingStore();
    const orchestration = new OrchestrationService({ store });
    const delivery = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    orchestration.markDelivered(delivery.deliveryId);

    expect(store.rows.get(delivery.deliveryId)?.state).toBe("delivered");
  });

  it("writes the invalidation a stop causes", () => {
    const store = recordingStore();
    const orchestration = new OrchestrationService({ store });
    const delivery = orchestration.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "hook", eventKind: "turn_settled" },
      expectedRevision: 1,
    });

    orchestration.invalidateAllFor("execution-1");

    // A delivery invalidated only in memory would fire after the restart.
    expect(store.rows.get(delivery.deliveryId)?.state).toBe("invalidated");
  });

  it("invalidates a delivery it did not schedule after a restart", () => {
    // A stop after a restart has to reach the deliveries the previous process
    // scheduled: an invalidation that only swept the in-memory map would leave
    // the persisted delivery pending, and it would still fire.
    const store = recordingStore();
    const before = new OrchestrationService({ store });
    const delivery = before.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "hook", eventKind: "turn_settled" },
      expectedRevision: 1,
    });

    const afterRestart = new OrchestrationService({ store });
    afterRestart.invalidateAllFor("execution-1");

    expect(store.rows.get(delivery.deliveryId)?.state).toBe("invalidated");
    expect(afterRestart.pendingFor("execution-1")).toHaveLength(0);
  });

  it("invalidates only the superseded generation after a restart", () => {
    const store = recordingStore();
    const before = new OrchestrationService({ store });
    const superseded = before.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "hook", eventKind: "turn_settled" },
      expectedRevision: 1,
    });
    const current = before.schedule({
      executionId: "execution-1",
      generation: "2",
      promptRef: "p",
      condition: { kind: "hook", eventKind: "turn_settled" },
      expectedRevision: 1,
    });

    const afterRestart = new OrchestrationService({ store });
    afterRestart.invalidateGeneration("execution-1", "1");

    expect(store.rows.get(superseded.deliveryId)?.state).toBe("invalidated");
    expect(store.rows.get(current.deliveryId)?.state).toBe("pending");
  });

  it("refuses a persisted row whose condition or state it does not define", () => {
    // `docs/run-lifecycle.md` §Orchestration defines the conditions and the
    // serialized delivery. A row written by an older build, or corrupted, names
    // no protocol position: adopting it as a pending delivery would fire a
    // delivery with a condition the host never wrote.
    const store = recordingStore();
    store.rows.set("delivery-1", {
      id: "delivery-1",
      executionId: "execution-1",
      generation: "1",
      conditionJson: JSON.stringify({ kind: "astrological" }),
      promptRef: "p",
      state: "pending",
    });

    const afterRestart = new OrchestrationService({ store });

    expect(() => afterRestart.pendingFor("execution-1")).toThrow(/condition/);
  });

  it("refuses a persisted row whose state it does not define", () => {
    const store = recordingStore();
    store.rows.set("delivery-1", {
      id: "delivery-1",
      executionId: "execution-1",
      generation: "1",
      conditionJson: JSON.stringify({ kind: "initial" }),
      promptRef: "p",
      state: "postponed",
    });

    const afterRestart = new OrchestrationService({ store });

    expect(() => afterRestart.pendingFor("execution-1")).toThrow(/state/);
  });

  it("reads a pending delivery back after a restart", () => {
    // `docs/run-lifecycle.md` §Orchestration: a restart has to know a delivery
    // was pending in order to decide whether it still should be. A service that
    // only held what this process scheduled would report no pending work.
    const store = recordingStore();
    const before = new OrchestrationService({ store });
    const delivery = before.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "ohara://material/prompt-1?revision=1",
      condition: { kind: "time", at: "2026-01-02T00:00:00.000Z" },
      expectedRevision: 1,
    });

    const afterRestart = new OrchestrationService({ store });

    expect(afterRestart.pendingFor("execution-1")).toEqual([
      {
        deliveryId: delivery.deliveryId,
        executionId: "execution-1",
        generation: "1",
        promptRef: "ohara://material/prompt-1?revision=1",
        condition: { kind: "time", at: "2026-01-02T00:00:00.000Z" },
        state: "pending",
      },
    ]);
  });

  it("updates the restored record rather than writing a second row", () => {
    const store = recordingStore();
    const before = new OrchestrationService({ store });
    const delivery = before.schedule({
      executionId: "execution-1",
      generation: "1",
      promptRef: "p",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    const afterRestart = new OrchestrationService({ store });
    afterRestart.markDelivered(delivery.deliveryId);

    expect(store.rows.size).toBe(1);
    expect(store.rows.get(delivery.deliveryId)?.state).toBe("delivered");
  });
});
