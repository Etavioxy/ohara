import { ScenarioError } from "./scenario-error.js";
import type { AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import { Check } from "typebox/value";
import type { ApplicationToolRegistry } from "../pi/application-tools.js";
import type { ControllableSession, SessionLaunch, SessionPort } from "../pi/session-host.js";
import type { AgentScenario, ScenarioEffects, ScenarioEffectResult, ScriptedStep } from "./scenario-controller.js";

type NativeMessage = Parameters<SessionManager["appendMessage"]>[0];

export interface ScriptedSessionPortOptions {
  program: AgentScenario;
  actorOf(launch: SessionLaunch): string | undefined;
  tools: ApplicationToolRegistry;
  createSessionManager(launch: SessionLaunch): SessionManager;
}

class ScriptedSession implements ControllableSession {
  readonly #listeners = new Set<(event: AgentSessionEvent) => void>();
  readonly #idleWaiters = new Set<() => void>();
  readonly #cancellation = new AbortController();
  readonly #tools: ApplicationToolRegistry;
  readonly #launch: SessionLaunch;
  #logicalTime: string;
  #disposed = false;
  #idle = false;
  readonly sessionManager: SessionManager;

  constructor(options: ScriptedSessionPortOptions, launch: SessionLaunch) {
    this.#tools = options.tools;
    this.#launch = { ...launch };
    this.#logicalTime = options.program.epoch;
    this.sessionManager = options.createSessionManager(launch);
  }

  get sessionId(): string { return this.sessionManager.getSessionId(); }

  /** Whether this session has been aborted. */
  isAborted(): boolean { return this.#cancellation.signal.aborted; }
  get sessionFile(): string | undefined { return this.sessionManager.getSessionFile(); }

  getAllTools(): { name: string }[] {
    return this.#tools.definitions(this.#launch).map((tool) => ({ name: tool.name }));
  }

  subscribe(listener: (event: AgentSessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  async prompt(text: string): Promise<void> {
    if (this.#disposed) throw new ScenarioError("scenario_session_disposed");
    this.publish({ role: "user", content: text, timestamp: Date.parse(this.#logicalTime) });
  }

  async steer(_text: string): Promise<void> { throw new ScenarioError("scenario_steering_not_supported"); }
  async followUp(_text: string): Promise<void> { throw new ScenarioError("scenario_follow_up_not_supported"); }

  async abort(): Promise<void> {
    if (this.#disposed || this.#idle) return;
    this.#cancellation.abort();
    this.emit({ type: "agent_settled", aborted: true });
    this.#finishIdle();
  }

  waitForIdle(): Promise<void> {
    if (this.#idle || this.#disposed) return Promise.resolve();
    return new Promise((resolve) => { this.#idleWaiters.add(resolve); });
  }

  dispose(): void {
    this.#cancellation.abort();
    this.#disposed = true;
    this.#listeners.clear();
    this.#finishIdle();
  }

  async apply(step: ScriptedStep, logicalTime: string): Promise<ScenarioEffectResult> {
    if (this.#disposed) return { status: "unsupported", code: "scenario_session_disposed" };
    if (this.#cancellation.signal.aborted) return { status: "unsupported", code: "scenario_session_cancelled" };
    this.#logicalTime = logicalTime;
    if (step.kind === "say") {
      this.publish(fauxAssistantMessage(step.text, { timestamp: Date.parse(logicalTime) }));
      return { status: "applied" };
    }
    if (step.kind === "call") {
      const tool = this.#tools.definitions(this.#launch).find((candidate) => candidate.name === step.tool);
      if (tool === undefined) return { status: "unsupported", code: "scenario_tool_unavailable" };
      if (step.parameters === null || typeof step.parameters !== "object" || Array.isArray(step.parameters) ||
          !Check(tool.parameters, step.parameters)) {
        return { status: "unsupported", code: "scenario_tool_parameters_invalid" };
      }
      this.publish(fauxAssistantMessage([
        fauxToolCall(step.tool, step.parameters as ToolCall["arguments"], { id: step.callKey }),
      ], { timestamp: Date.parse(logicalTime), stopReason: "toolUse" }));
      this.emit({ type: "tool_execution_start", toolCallId: step.callKey, toolName: step.tool, args: step.parameters });
      const result = await this.#tools.invoke(
        this.#launch, step.tool, step.callKey, step.parameters, this.#cancellation.signal,
      );
      if (this.#disposed || this.#cancellation.signal.aborted) throw new ScenarioError("scenario_call_cancelled");
      this.emit({ type: "tool_execution_end", toolCallId: step.callKey, toolName: step.tool, result, isError: result.isError === true });
      this.publish({
        role: "toolResult", toolCallId: step.callKey, toolName: step.tool,
        content: result.content, isError: result.isError === true, timestamp: Date.parse(logicalTime),
      });
      if (result.isError === true) throw new ScenarioError("scenario_tool_failed");
      // The request identity the tool call went out under, reported so the trace can
      // name it: `docs/testing/agent-scenario-generator.md` §Developer surface and
      // trace lists request IDs among the facts a run yields.
      return { status: "applied", requestId: step.callKey };
    }
    if (step.kind === "fail") {
      this.publish(fauxAssistantMessage([], {
        timestamp: Date.parse(logicalTime), stopReason: "error", errorMessage: step.code,
      }));
      this.emit({ type: "agent_end", messages: [], willRetry: step.retryable });
      if (!step.retryable) {
        this.#cancellation.abort();
        this.emit({ type: "agent_settled", aborted: true });
        this.#finishIdle();
      }
      return { status: "applied" };
    }
    if (step.kind === "settle") {
      const entryId = this.sessionManager.appendCustomEntry("ohara.scenario.outcome", { outcome: step.outcome });
      const entry = this.sessionManager.getEntry(entryId);
      if (entry === undefined) throw new ScenarioError("scenario_native_entry_missing");
      this.emit({ type: "entry_appended", entry });
      this.emit({ type: "agent_end", messages: [], willRetry: false });
      this.emit({ type: "agent_settled", aborted: step.outcome !== "completed" });
      this.#finishIdle();
      return { status: "applied" };
    }
    return { status: "unsupported", code: `scenario_step_not_supported:${step.kind}` };
  }

  publish(message: NativeMessage): void {
    const entryId = this.sessionManager.appendMessage(message);
    const entry = this.sessionManager.getEntry(entryId);
    if (entry === undefined) throw new ScenarioError("scenario_native_entry_missing");
    this.emit({ type: "entry_appended", entry });
    this.emit({ type: "message_end", message });
  }

  emit(event: AgentSessionEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  #finishIdle(): void {
    this.#idle = true;
    for (const resolve of this.#idleWaiters) resolve();
    this.#idleWaiters.clear();
  }
}

/** UI decision-source adapter. It is not evidence of native AgentSession execution. */
export class ScriptedSessionPort implements SessionPort, ScenarioEffects {
  readonly #options: ScriptedSessionPortOptions;
  readonly #sessions = new Map<string, ScriptedSession>();
  readonly #sessionWaiters = new Map<string, Promise<void>>();
  readonly #sessionSignals = new Map<string, { resolve: () => void; reject: (error: unknown) => void }>();
  readonly #bindings = new Map<string, { executionId: string; generation: string }>();

  constructor(options: ScriptedSessionPortOptions) {
    this.#options = options;
  }

  async open(launch: SessionLaunch): Promise<ControllableSession> {
    const actor = this.#options.actorOf(launch);
    if (actor === undefined || !this.#options.program.actors.some((candidate) => candidate.key === actor)) {
      throw new ScenarioError("scenario_unknown_actor");
    }
    const binding = this.#bindings.get(actor);
    if (binding !== undefined && (binding.executionId !== launch.executionId || binding.generation === launch.generation)) {
      throw new ScenarioError("scenario_actor_identity_conflict");
    }
    const session = new ScriptedSession(this.#options, launch);
    this.#bindings.set(actor, { executionId: launch.executionId, generation: launch.generation });
    this.#sessions.set(actor, session);
    this.#sessionSignals.get(actor)?.resolve();
    this.#sessionSignals.delete(actor);
    return session;
  }

  async apply(step: ScriptedStep, context: { logicalTime: string; seed: string }): Promise<ScenarioEffectResult> {
    if (!("actor" in step)) return { status: "unsupported", code: "scenario_step_has_no_actor" };
    const session = this.#sessions.get(step.actor);
    if (session === undefined) return { status: "unsupported", code: "scenario_actor_not_launched" };
    return session.apply(step, context.logicalTime);
  }

  /**
   * Resolves once the port has a session for an actor.
   *
   * The session is created while the driver starts, so a caller that needs it
   * waits on this signal rather than polling for the map to fill. A launch that
   * fails rejects the wait instead of leaving it pending.
   */
  whenSession(actor: string): Promise<void> {
    const existing = this.#sessionWaiters.get(actor);
    if (existing !== undefined) return existing;
    if (this.#sessions.has(actor)) return Promise.resolve();
    const pending = new Promise<void>((resolve, reject) => {
      this.#sessionSignals.set(actor, { resolve, reject });
    });
    this.#sessionWaiters.set(actor, pending);
    return pending;
  }

  /** Aborts the session an execution is running, if it has one. */
  async abortExecution(executionId: string): Promise<void> {
    for (const [actor, session] of this.#sessions) {
      if (this.#bindings.get(actor)?.executionId !== executionId) continue;
      await session.abort();
    }
  }

  /** Whether the session an execution was running has been aborted. */
  isAborted(executionId: string): boolean {
    for (const [actor, session] of this.#sessions) {
      if (this.#bindings.get(actor)?.executionId === executionId) return session.isAborted();
    }
    return false;
  }

  async reset(): Promise<void> {
    for (const session of this.#sessions.values()) {
      await session.abort();
      session.dispose();
    }
    this.#sessions.clear();
    this.#bindings.clear();
  }
}
