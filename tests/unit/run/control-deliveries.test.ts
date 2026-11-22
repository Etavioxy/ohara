import { describe, expect, it } from "vitest";
import { ControlService } from "../../../src/run/control.js";
import { OrchestrationService } from "../../../src/run/orchestration.js";

function serviceWith(orchestration: OrchestrationService): ControlService {
  return new ControlService({
    readInput: () => "input body",
    invalidateDeliveries: (executionId, generation) => orchestration.invalidateGeneration(executionId, generation),
    // A resume builds a native branch before it moves the generation, so a service
    // that cannot build one refuses the resume. These checks are about which
    // deliveries a resume invalidates, so they supply the branch and nothing else.
    resumeCheckpoint: () => ({ branchSessionPath: "/tmp/branch.jsonl" }),
  });
}

describe("ControlService delivery invalidation", () => {
  it("invalidates the superseded generation's pending deliveries on stop", async () => {
    const orchestration = new OrchestrationService();
    const control = serviceWith(orchestration);
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    orchestration.schedule({
      executionId,
      generation: "1",
      promptRef: "prompt-1",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    await control.submit({ requestId: "r2", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    expect(orchestration.pendingFor(executionId)).toHaveLength(0);
    expect(orchestration.allFor(executionId)[0]?.state).toBe("invalidated");
  });

  it("invalidates the superseded generation's pending deliveries on resume", async () => {
    const orchestration = new OrchestrationService();
    const control = serviceWith(orchestration);
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    orchestration.schedule({
      executionId,
      generation: "1",
      promptRef: "prompt-1",
      condition: { kind: "initial" },
      expectedRevision: 1,
    });

    await control.submit({
      requestId: "r2",
      actor: { principalId: "user-1" },
      action: { kind: "resume", executionId, checkpointId: "checkpoint-1" },
    });

    expect(orchestration.allFor(executionId)[0]?.state).toBe("invalidated");
    expect(control.generationOf(executionId)).toBe("2");
  });

  it("invalidates the running generation's pending deliveries on stop", async () => {
    const orchestration = new OrchestrationService();
    const control = serviceWith(orchestration);
    const started = await control.submit({
      requestId: "r1",
      actor: { principalId: "user-1" },
      action: { kind: "start", aboutMeRef: "ohara://input/about-me", whitherRef: "ohara://input/whither" },
    });
    const executionId = started.executionId!;
    await control.submit({
      requestId: "r2",
      actor: { principalId: "user-1" },
      action: { kind: "resume", executionId, checkpointId: "checkpoint-1" },
    });
    orchestration.schedule({
      executionId,
      generation: "2",
      promptRef: "prompt-2",
      condition: { kind: "initial" },
      expectedRevision: 2,
    });

    await control.submit({ requestId: "r3", actor: { principalId: "user-1" }, action: { kind: "stop", executionId } });

    // Stop invalidates the generation that was running, which is generation 2.
    expect(orchestration.allFor(executionId).map((record) => record.state)).toEqual(["invalidated"]);
  });
});
