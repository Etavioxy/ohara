import { describe, expect, it } from "vitest";
import { ScenarioPlayer, type AgentScenario, type ScenarioEffectResult } from "../../../src/scenarios/scenario-controller.js";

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
  it("does not reset an effect while another control owns the scenario", async () => {
    let finishEffect!: () => void;
    const effectGate = new Promise<void>((resolve) => { finishEffect = resolve; });
    const player = new ScenarioPlayer(scenario, {
      maxSteps: 100,
      effects: { async apply() { await effectGate; return { status: "applied" }; }, async reset() {} },
    });
    const first = player.step();
    const reset = player.reset();
    finishEffect();

    await expect(reset).rejects.toThrow("scenario_control_busy");
    expect(await first).toEqual({ position: 1 });
  });

  it("rejects misspelled gates without consuming the scenario", async () => {
    const player = playerFor();
    await expect(player.runUntil("qusetion")).rejects.toThrow("scenario_unknown_gate");
    expect(() => player.release("qusetion")).toThrow("scenario_unknown_gate");
    expect(player.inspect().position).toBe(0);
    expect(player.trace()).toEqual([]);
  });

  it.each([
    ["scenario_duplicate_actor", { ...scenario, actors: [scenario.actors[0]!, scenario.actors[0]!] }],
    ["scenario_unknown_source", { ...scenario, actors: [
      { key: "child", role: "child", sourceKey: "absent", scopeFixture: "read-only" },
    ] }],
    ["scenario_unknown_actor", { ...scenario, steps: [{ kind: "say", actor: "absent", text: "invalid" }] }],
    ["scenario_duplicate_call", { ...scenario, steps: [
      { kind: "call", actor: "main", tool: "lookup", callKey: "same", parameters: {} },
      { kind: "call", actor: "main", tool: "lookup", callKey: "same", parameters: {} },
    ] }],
    ["scenario_unowned_call", { ...scenario, steps: [{ kind: "await_result", actor: "main", callKey: "absent" }] }],
  ] satisfies [string, AgentScenario][]) ("rejects invalid actor or call identity: %s", (code, program) => {
    expect(() => playerFor(program)).toThrow(code);
  });

  it("records an effect failure safely and never replays it implicitly", async () => {
    const player = new ScenarioPlayer(scenario, {
      maxSteps: 100,
      effects: { async apply() { throw new Error("private adapter details"); }, async reset() {} },
    });

    expect(await player.step()).toEqual({ position: 0, blockedOn: "failed:scenario_effect_failed" });
    await player.step();
    // The entry names the facts the generator's contract requires, and the ones this
    // case turns on: the failed step keeps its position, kind, actor and status.
    expect(player.trace()).toHaveLength(1);
    expect(player.trace()[0]).toMatchObject({
      position: 0, logicalTime: "2026-01-02T09:00:00.000Z", kind: "say", actor: "main",
      status: "failed", code: "scenario_effect_failed",
    });
  });

  it("keeps an awaited result at its position until the tool actually returns", async () => {
    let finishTool!: (result: ScenarioEffectResult) => void;
    const toolResult = new Promise<ScenarioEffectResult>((resolve) => { finishTool = resolve; });
    const player = new ScenarioPlayer({ ...scenario, steps: [
      { kind: "call", actor: "main", tool: "lookup", callKey: "lookup-1", parameters: {} },
      { kind: "await_result", actor: "main", callKey: "lookup-1" },
    ] }, {
      maxSteps: 100,
      effects: { apply(step) { return step.kind === "call" ? toolResult : Promise.resolve({ status: "applied" }); }, async reset() {} },
    });
    await player.step();
    const waiting = await player.step();
    finishTool({ status: "applied" });
    await toolResult;

    expect(waiting).toEqual({ position: 1, blockedOn: "result:lookup-1" });
    expect(await player.step()).toEqual({ position: 2 });
    expect(player.inspect().pendingCalls).toEqual([]);
  });

  it("starts a tool result slot without blocking another actor's scripted progress", async () => {
    let finishTool!: () => void;
    const toolGate = new Promise<void>((resolve) => { finishTool = resolve; });
    const program: AgentScenario = {
      ...scenario,
      actors: [...scenario.actors, { key: "child", role: "child", sourceKey: "main", scopeFixture: "read-only" }],
      steps: [
        { kind: "call", actor: "main", tool: "lookup", callKey: "lookup-1", parameters: {} },
        { kind: "say", actor: "child", text: "I can continue independently." },
        { kind: "await_result", actor: "main", callKey: "lookup-1" },
      ],
    };
    const player = new ScenarioPlayer(program, {
      maxSteps: 100,
      effects: { async apply(step) { if (step.kind === "call") await toolGate; return { status: "applied" }; }, async reset() {} },
    });
    const started = player.step();
    const whileToolIsHeld = player.inspect();
    finishTool();
    await started;
    await player.step();

    expect(whileToolIsHeld).toMatchObject({ position: 1, pendingCalls: ["lookup-1"] });
    expect(player.trace()[1]).toMatchObject({ actor: "child", kind: "say", status: "applied" });
  });

  it("retains an unsupported feature as a visible halt instead of replaying or skipping it", async () => {
    const player = new ScenarioPlayer(scenario, {
      maxSteps: 100,
      effects: { async apply() { return { status: "unsupported", code: "memory_not_persistent" }; }, async reset() {} },
    });

    expect(await player.step()).toEqual({ position: 0, blockedOn: "unsupported:memory_not_persistent" });
    expect(await player.step()).toEqual({ position: 0, blockedOn: "unsupported:memory_not_persistent" });
    expect(player.trace()).toHaveLength(1);
    expect(player.trace()[0]).toMatchObject({
      position: 0, logicalTime: "2026-01-02T09:00:00.000Z", kind: "say", actor: "main",
      status: "unsupported", code: "memory_not_persistent",
      // The expectation the step could not establish is named as such, not left to
      // the status alone.
      failedExpectation: "memory_not_persistent",
    });
  });

  it.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN, 0.5])("rejects an unbounded or invalid step ceiling %s", (maxSteps) => {
    expect(() => new ScenarioPlayer(scenario, {
      maxSteps,
      effects: { async apply() { return { status: "applied" }; }, async reset() {} },
    })).toThrow("scenario_invalid_step_limit");
  });

  it("rejects a program that moves time backwards before any actor can start", () => {
    expect(() => playerFor({ ...scenario, steps: [
      { kind: "advance_time", to: "2026-01-02T08:59:59.000Z" },
    ] })).toThrow("scenario_time_reversal");
  });

  it("rejects concurrent controls rather than executing the same position twice", async () => {
    let finishEffect!: () => void;
    const heldEffect = new Promise<void>((resolve) => { finishEffect = resolve; });
    const player = new ScenarioPlayer(scenario, {
      maxSteps: 100,
      effects: { async apply() { await heldEffect; return { status: "applied" }; }, async reset() {} },
    });
    const first = player.step();

    const competing = player.step();
    finishEffect();
    await expect(competing).rejects.toThrow("scenario_control_busy");
    expect(await first).toEqual({ position: 1 });
    expect(player.trace()).toHaveLength(1);
  });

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
    // Four positions, each carrying the source action it ran: the trace names what the
    // program asked, and the logical time shows the boundary held until it was released.
    const trace = player.trace();
    expect(trace.map((entry) => ({
      position: entry.position, logicalTime: entry.logicalTime, kind: entry.kind,
      actor: entry.actor, status: entry.status,
    }))).toEqual([
      { position: 0, logicalTime: "2026-01-02T09:00:00.000Z", kind: "say", actor: "main", status: "applied" },
      { position: 1, logicalTime: "2026-01-02T09:00:00.000Z", kind: "await_input", actor: "main", status: "blocked" },
      { position: 1, logicalTime: "2026-01-02T09:00:00.000Z", kind: "await_input", actor: "main", status: "applied" },
      { position: 2, logicalTime: "2026-01-02T10:00:00.000Z", kind: "advance_time", status: "applied" },
    ]);
    // Every entry also carries the step itself, so a replay compares the source action
    // rather than only its kind.
    expect(trace.every((entry) => entry.sourceAction?.kind === entry.kind)).toBe(true);
  });
});
