import { describe, expect, it } from "vitest";
import { ScenarioPlayer, type AgentScenario } from "../../../src/scenarios/scenario-controller.js";

const scenario: AgentScenario = {
  id: "first-inquiry",
  seed: "repeatable",
  epoch: "2026-01-02T09:00:00.000Z",
  timeZone: "UTC",
  actors: [{ key: "main", role: "main", scopeFixture: "read-only" }],
  initialDataRef: "fixture://empty",
  covers: [],
  steps: [
    { kind: "say", actor: "main", text: "Investigating the options." },
    { kind: "await_input", actor: "main", gate: "question" },
    { kind: "advance_time", to: "2026-01-02T10:00:00.000Z" },
    { kind: "say", actor: "main", text: "The selected option is ready." },
  ],
};

function playerFor(program = scenario): ScenarioPlayer {
  return new ScenarioPlayer(program, {
    maxSteps: 100,
    effects: { async apply() { return { status: "applied" }; }, async reset() {} },
  });
}

describe("ScenarioPlayer", () => {
  it("holds an input boundary until explicitly released without advancing logical time", async () => {
    const player = playerFor();

    expect(await player.runUntil("question")).toEqual({ position: 1, blockedOn: "question" });
    expect(player.inspect()).toMatchObject({
      scenarioId: "first-inquiry",
      seed: "repeatable",
      logicalTime: "2026-01-02T09:00:00.000Z",
      pendingCalls: [],
    });
    expect(await player.step()).toEqual({ position: 1, blockedOn: "question" });

    player.release("question");
    await player.step();
    await player.step();

    expect(player.inspect()).toMatchObject({ position: 3, logicalTime: "2026-01-02T10:00:00.000Z" });
    expect(player.trace()).toEqual([
      { position: 0, logicalTime: "2026-01-02T09:00:00.000Z", kind: "say", actor: "main", status: "applied" },
      { position: 1, logicalTime: "2026-01-02T09:00:00.000Z", kind: "await_input", actor: "main", status: "blocked" },
      { position: 1, logicalTime: "2026-01-02T09:00:00.000Z", kind: "await_input", actor: "main", status: "applied" },
      { position: 2, logicalTime: "2026-01-02T10:00:00.000Z", kind: "advance_time", status: "applied" },
    ]);
  });
});
