import { ScenarioError } from "./scenario-error.js";
import {
  createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall,
  type AssistantMessage, type AssistantMessageEventStream, type Model, type ToolCall,
  type SimpleStreamOptions, type StreamFunction,
} from "@earendil-works/pi-ai";
import type { AgentScenario, ScenarioEffects, ScenarioEffectResult, ScriptedStep } from "./scenario-controller.js";
import type { NormalizedSessionEvent, SessionIdentity } from "../pi/session-events.js";

type ResponseStep = Extract<ScriptedStep, { kind: "say" | "call" | "settle" }>;
interface PendingCall {
  actor: string;
  identity: SessionIdentity;
  tool: string;
  resolve(result: ScenarioEffectResult): void;
  reject(error: Error): void;
}
interface QueuedStep { step: ResponseStep; logicalTime: string }
interface ActiveResponse {
  stream: AssistantMessageEventStream;
  message: AssistantMessage;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}
interface ActorChannel { queue: QueuedStep[]; active?: ActiveResponse }

/** A decision source below real Pi; it never appends history or invokes a tool. */
export class ScriptedModelSource implements ScenarioEffects {
  readonly #channels = new Map<string, ActorChannel>();
  readonly #epoch: string;
  readonly #maxQueuedSteps: number;
  readonly #pendingCalls = new Map<string, PendingCall>();
  readonly #identityOf: (actor: string) => SessionIdentity | undefined;
  #queuedSteps = 0;

  constructor(program: AgentScenario, options: { maxQueuedSteps: number; identityOf(actor: string): SessionIdentity | undefined }) {
    if (!Number.isSafeInteger(options.maxQueuedSteps) || options.maxQueuedSteps <= 0) {
      throw new ScenarioError("scenario_invalid_queue_limit");
    }
    this.#identityOf = options.identityOf;
    this.#epoch = program.epoch;
    this.#maxQueuedSteps = options.maxQueuedSteps;
    for (const actor of program.actors) this.#channels.set(actor.key, { queue: [] });
  }

  streamFor(actor: string): StreamFunction<string, SimpleStreamOptions> {
    const channel = this.#channels.get(actor);
    if (channel === undefined) throw new ScenarioError("scenario_unknown_actor");
    return (model, _context, options) => this.#open(channel, model, options?.signal);
  }

  apply(step: ScriptedStep, context: { logicalTime: string; seed: string }): Promise<ScenarioEffectResult> {
    const unsupported = (code: string): Promise<ScenarioEffectResult> => Promise.resolve({ status: "unsupported", code });
    if (!("actor" in step)) return unsupported("scenario_step_has_no_actor");
    const channel = this.#channels.get(step.actor);
    if (channel === undefined) return unsupported("scenario_unknown_actor");
    if (step.kind !== "say" && step.kind !== "call" && step.kind !== "settle") {
      return unsupported(`scenario_model_step_not_supported:${step.kind}`);
    }
    if (step.kind === "settle" && step.outcome !== "completed") {
      return unsupported("scenario_model_outcome_requires_host_control");
    }
    if (this.#queuedSteps >= this.#maxQueuedSteps) return unsupported("scenario_model_queue_limit");
    let completion: Promise<ScenarioEffectResult> | undefined;
    if (step.kind === "call") {
      const identity = this.#identityOf(step.actor);
      if (identity === undefined) return unsupported("scenario_actor_not_bound");
      if (this.#pendingCalls.has(step.callKey)) return unsupported("scenario_duplicate_call");
      if (step.parameters === null || typeof step.parameters !== "object" || Array.isArray(step.parameters)) {
        return unsupported("scenario_tool_parameters_invalid");
      }
      completion = new Promise((resolve, reject) => {
        this.#pendingCalls.set(step.callKey, { actor: step.actor, tool: step.tool, identity: { ...identity }, resolve, reject });
      });
    }
    channel.queue.push({ step: structuredClone(step), logicalTime: context.logicalTime });
    this.#queuedSteps += 1;
    this.#drain(channel);
    return completion ?? Promise.resolve({ status: "applied" });
  }

  observe(actor: string, event: NormalizedSessionEvent): void {
    if (event.kind !== "tool_execution_end") return;
    const pending = this.#pendingCalls.get(event.toolCallId);
    if (pending === undefined || pending.actor !== actor || pending.tool !== event.toolName ||
        pending.identity.executionId !== event.executionId || pending.identity.generation !== event.generation) return;
    this.#pendingCalls.delete(event.toolCallId);
    if (event.isError) pending.reject(new Error("scenario_native_tool_failed"));
    else pending.resolve({ status: "applied" });
  }

  async reset(): Promise<void> {
    for (const pending of this.#pendingCalls.values()) pending.reject(new Error("scenario_reset"));
    this.#pendingCalls.clear();
    for (const channel of this.#channels.values()) {
      if (channel.active !== undefined) this.#finish(channel, "aborted");
      channel.queue = [];
    }
    this.#queuedSteps = 0;
  }

  #open(channel: ActorChannel, model: Model<string>, signal: AbortSignal | undefined): AssistantMessageEventStream {
    if (channel.active !== undefined) throw new ScenarioError("scenario_model_response_in_progress");
    const stream = createAssistantMessageEventStream();
    const message = fauxAssistantMessage([], { timestamp: Date.parse(this.#epoch) });
    message.api = model.api;
    message.provider = model.provider;
    message.model = model.id;
    const onAbort = () => { this.#finish(channel, "aborted"); };
    channel.active = { stream, message, signal, onAbort };
    stream.push({ type: "start", partial: message });
    if (signal?.aborted === true) {
      this.#finish(channel, "aborted");
    } else {
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#drain(channel);
    }
    return stream;
  }

  #drain(channel: ActorChannel): void {
    while (channel.active !== undefined && channel.queue.length > 0) {
      const queued = channel.queue.shift()!;
      this.#queuedSteps -= 1;
      const { stream, message } = channel.active;
      message.timestamp = Date.parse(queued.logicalTime);
      if (queued.step.kind === "say") {
        const contentIndex = message.content.length;
        const block = { type: "text" as const, text: "" };
        message.content.push(block);
        stream.push({ type: "text_start", contentIndex, partial: message });
        block.text = queued.step.text;
        stream.push({ type: "text_delta", contentIndex, delta: queued.step.text, partial: message });
        stream.push({ type: "text_end", contentIndex, content: block.text, partial: message });
      } else if (queued.step.kind === "call") {
        const contentIndex = message.content.length;
        const toolCall = fauxToolCall(queued.step.tool, queued.step.parameters as ToolCall["arguments"], { id: queued.step.callKey });
        message.content.push(toolCall);
        stream.push({ type: "toolcall_start", contentIndex, partial: message });
        stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
        this.#finish(channel, "toolUse");
      } else {
        this.#finish(channel, "stop");
      }
    }
  }

  #finish(channel: ActorChannel, reason: "stop" | "toolUse" | "aborted"): void {
    const active = channel.active;
    if (active === undefined) return;
    active.signal?.removeEventListener("abort", active.onAbort);
    active.message.stopReason = reason;
    if (reason !== "aborted") active.stream.push({ type: "done", reason, message: active.message });
    else active.stream.push({ type: "error", reason, error: active.message });
    channel.active = undefined;
  }
}
