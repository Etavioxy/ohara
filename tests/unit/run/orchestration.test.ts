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
