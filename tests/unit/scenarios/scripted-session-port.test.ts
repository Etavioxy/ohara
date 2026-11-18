import { describe, expect, it } from "vitest";
import { Type } from "typebox";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionHost, type SessionLaunch } from "../../../src/pi/session-host.js";
import type { NormalizedSessionEvent } from "../../../src/pi/session-events.js";
import { ApplicationToolRegistry } from "../../../src/pi/application-tools.js";
import { ScenarioPlayer, type AgentScenario } from "../../../src/scenarios/scenario-controller.js";
import { ScriptedSessionPort } from "../../../src/scenarios/scripted-session-port.js";

const launch: SessionLaunch = {
  executionId: "root-execution", generation: "1", cwd: "/tmp/scenario-work",
  agentDir: "/tmp/scenario-agent", modelProfileRef: "fixture://scripted",
  scopeRef: "fixture://read-only", configurationRef: "fixture://configuration",
};
const scenario: AgentScenario = {
  id: "scripted-observation", seed: "fixed", epoch: "2026-01-02T09:00:00.000Z", timeZone: "UTC",
  actors: [{ key: "main", role: "main", scopeFixture: "read-only" }],
  initialDataRef: "fixture://empty", covers: [],
  steps: [{ kind: "say", actor: "main", text: "The investigation has started." }],
};

function setup(program = scenario, tools = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) })) {
  const port = new ScriptedSessionPort({
    program,
    actorOf: () => "main",
    tools,
    createSessionManager: () => SessionManager.inMemory("/tmp/scenario-work"),
  });
  return { port, host: new SessionHost(port), player: new ScenarioPlayer(program, { maxSteps: 100, effects: port }) };
}

describe("ScriptedSessionPort through SessionHost", () => {
  it("propagates generation replacement to the old tool cancellation signal", async () => {
    let finishTool!: () => void;
    let receivedSignal: AbortSignal | undefined;
    const heldTool = new Promise<void>((resolve) => { finishTool = resolve; });
    const tools = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    tools.register({
      name: "held", label: "Held", description: "A manually released fixture tool", parameters: Type.Object({}),
      async execute(context) { receivedSignal = context.signal; await heldTool; return { content: "old result" }; },
    });
    const { port, host } = setup(scenario, tools);
    await host.launch(launch);
    const oldCall = port.apply({ kind: "call", actor: "main", tool: "held", callKey: "old-1", parameters: {} }, {
      logicalTime: scenario.epoch, seed: scenario.seed,
    });
    await host.launch({ ...launch, generation: "2" });
    const wasCancelled = receivedSignal?.aborted;
    finishTool();
    await expect(oldCall).rejects.toThrow("scenario_call_cancelled");

    expect(wasCancelled).toBe(true);
    await host.shutdown();
  });

  it("does not publish a late tool success into a cancelled generation", async () => {
    let finishTool!: () => void;
    const heldTool = new Promise<void>((resolve) => { finishTool = resolve; });
    const tools = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    tools.register({
      name: "held", label: "Held", description: "A manually released fixture tool", parameters: Type.Object({}),
      async execute() { await heldTool; return { content: "late answer" }; },
    });
    const { port, host } = setup(scenario, tools);
    const session = await host.launch(launch);
    const pending = port.apply({ kind: "call", actor: "main", tool: "held", callKey: "held-1", parameters: {} }, {
      logicalTime: scenario.epoch, seed: scenario.seed,
    });
    await session.abort();
    finishTool();

    await expect(pending).rejects.toThrow("scenario_call_cancelled");
    expect(session.sessionManager.buildSessionContext().messages.some((message) => message.role === "toolResult")).toBe(false);
    await host.shutdown();
  });

  it("does not let two execution identities silently take over one fixture actor", async () => {
    const { host } = setup();
    const original = await host.launch(launch);
    await expect(host.launch({ ...launch, executionId: "different-execution" }))
      .rejects.toThrow("scenario_actor_identity_conflict");
    await original.prompt("The original session remains usable.");
    expect(original.sessionManager.buildSessionContext().messages).toContainEqual(expect.objectContaining({
      role: "user", content: "The original session remains usable.",
    }));
    await host.shutdown();
  });

  it.each([false, true])("records a retryable=%s failure without claiming success", async (retryable) => {
    const { port, host } = setup();
    const session = await host.launch(launch);
    const observed: NormalizedSessionEvent[] = [];
    session.subscribe((event) => observed.push(event));

    expect(await port.apply({ kind: "fail", actor: "main", code: "source_unavailable", retryable }, {
      logicalTime: scenario.epoch, seed: scenario.seed,
    })).toEqual({ status: "applied" });
    expect(observed).toContainEqual(expect.objectContaining({ kind: "agent_end", willRetry: retryable }));
    expect(observed.filter((event) => event.kind === "settled")).toEqual(retryable ? [] : [
      { kind: "settled", durable: false, executionId: "root-execution", generation: "1", aborted: true },
    ]);
    expect(session.sessionManager.buildSessionContext().messages).toContainEqual(expect.objectContaining({
      role: "assistant", stopReason: "error", errorMessage: "source_unavailable",
    }));
    await host.shutdown();
  });

  it("refuses later scripted speech after the host has cancelled that session", async () => {
    const { port, host } = setup();
    const session = await host.launch(launch);
    await session.abort();

    expect(await port.apply(scenario.steps[0]!, {
      logicalTime: scenario.epoch, seed: scenario.seed,
    })).toEqual({ status: "unsupported", code: "scenario_session_cancelled" });
    expect(session.sessionManager.buildSessionContext().messages).toEqual([]);
    await host.shutdown();
  });

  it.each(["completed", "limited", "cancelled"] as const)("keeps a scripted %s outcome distinct at settlement", async (outcome) => {
    const { port, host } = setup();
    const session = await host.launch(launch);
    const observed: NormalizedSessionEvent[] = [];
    session.subscribe((event) => observed.push(event));

    expect(await port.apply({ kind: "settle", actor: "main", outcome }, {
      logicalTime: scenario.epoch, seed: scenario.seed,
    })).toEqual({ status: "applied" });

    expect(observed).toContainEqual(expect.objectContaining({ kind: "settled", aborted: outcome !== "completed" }));
    expect(session.sessionManager.getLeafEntry()).toMatchObject({
      type: "custom", customType: "ohara.scenario.outcome", data: { outcome },
    });
    await session.waitForIdle();
    await host.shutdown();
  });

  it("runs a scripted tool through its real authority-bound registry and publishes the outcome", async () => {
    const tools = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    tools.register({
      name: "lookup", label: "Lookup", description: "Look up a fixture question",
      parameters: Type.Object({ question: Type.String() }),
      async execute(context, params) {
        if (params === null || typeof params !== "object" || !("question" in params)) throw new Error("missing question");
        return { content: `${context.scope.executionId}:${context.scope.generation}:${String(params.question)}` };
      },
    });
    const { port, host } = setup(scenario, tools);
    const session = await host.launch(launch);
    const observed: NormalizedSessionEvent[] = [];
    session.subscribe((event) => observed.push(event));

    const result = await port.apply({
      kind: "call", actor: "main", tool: "lookup", callKey: "call-1", parameters: { question: "transport" },
    }, { logicalTime: scenario.epoch, seed: scenario.seed });

    // The result also names the request the call went out under, which is the fact the
    // trace records; the status alone would leave that identity unseen.
    expect(result).toMatchObject({ status: "applied", requestId: "call-1" });
    expect(observed).toContainEqual(expect.objectContaining({
      kind: "tool_execution_end", executionId: "root-execution", toolCallId: "call-1", isError: false,
    }));
    expect(session.sessionManager.buildSessionContext().messages).toContainEqual(expect.objectContaining({
      role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "root-execution:1:transport" }],
    }));
    await host.shutdown();
  });

  it("publishes scripted speech through the existing normalized event seam and native manager", async () => {
    const { host, player } = setup();
    const session = await host.launch(launch);
    const observed: NormalizedSessionEvent[] = [];
    session.subscribe((event) => observed.push(event));
    await session.prompt("Please investigate.");
    await player.step();

    expect(observed).toContainEqual(expect.objectContaining({
      kind: "message_end", executionId: "root-execution", generation: "1", durable: false,
      message: expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "The investigation has started." }] }),
    }));
    expect(session.sessionManager.buildSessionContext().messages).toEqual([
      expect.objectContaining({ role: "user", content: "Please investigate." }),
      expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "The investigation has started." }] }),
    ]);
    await host.shutdown();
  });
});
