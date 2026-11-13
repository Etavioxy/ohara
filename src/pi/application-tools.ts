/**
 * Registers the application's own tools on a Pi session.
 *
 * Application tools (RLM, Memory, RAG, Goal Harness, messaging, Alias) call
 * their owning module directly from an asynchronous callback. The callback
 * carries the tool-call identity and the cancellation signal, and it re-checks
 * the caller's current authority before the module runs — a tool that was
 * permitted when the session started is not permitted forever.
 *
 * A missing host capability is reported as a tool failure. It never falls back
 * to a raw filesystem or shell path.
 */

import type { AgentToolResult, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";

/** What one tool call is allowed to do, resolved at call time. */
export interface ToolAuthority {
  permits(toolName: string): boolean;
}

export interface ApplicationToolContext {
  toolCallId: string;
  signal: AbortSignal | undefined;
  /**
   * The session the call belongs to.
   *
   * A tool that acts on the caller's behalf reads its identity here rather than
   * from its arguments: a model that could name its own caller could name
   * another execution's authority.
   */
  scope: ToolCallScope;
}

export interface ApplicationToolResult {
  content: string;
  details?: unknown;
  isError?: boolean;
}

export interface ApplicationTool<TParams extends TSchema = TSchema> {
  name: string;
  label: string;
  description: string;
  parameters: TParams;
  execute(context: ApplicationToolContext, params: Static<TParams>): Promise<ApplicationToolResult>;
}

/**
 * A host capability the tool needs is not available.
 *
 * Thrown by a tool callback; the registry turns it into a tool failure so the
 * model sees an explicit error instead of a silent fallback.
 */
export class MissingCapabilityError extends Error {
  readonly capability: string;

  constructor(capability: string) {
    super(`the host does not provide the ${capability} capability`);
    this.name = "MissingCapabilityError";
    this.capability = capability;
  }
}

/**
 * Identifies the session a tool call belongs to.
 *
 * One registry serves every session the host opens, so the authority question is
 * "may this session call this tool", not "may any session call it". Without the
 * identity a narrowed scope on one generation would answer for all of them.
 */
export interface ToolCallScope {
  executionId: string;
  generation: string;
}

export interface ApplicationToolRegistryOptions {
  /**
   * Resolves the authority for one session's call.
   *
   * Read per call, not once at registration: a scope can be narrowed while a
   * session is live, and a cached answer would keep the old permission.
   */
  authority(scope: ToolCallScope): ToolAuthority;
}

function failure(message: string): AgentToolResult<unknown> {
  return { content: [{ type: "text", text: message }], details: {}, isError: true };
}

export class ApplicationToolRegistry {
  readonly #options: ApplicationToolRegistryOptions;
  readonly #tools = new Map<string, ApplicationTool>();

  constructor(options: ApplicationToolRegistryOptions) {
    this.#options = options;
  }

  register(tool: ApplicationTool): void {
    if (this.#tools.has(tool.name)) {
      throw new Error(`a tool named ${tool.name} is already registered`);
    }
    this.#tools.set(tool.name, tool);
  }

  /**
   * The definitions `createAgentSession` receives as `customTools`.
   *
   * The scope is bound here, so every call the session makes is answered for that
   * session rather than for whichever session the registry was built for.
   */
  definitions(scope: ToolCallScope): ToolDefinition[] {
    return [...this.#tools.values()].map((tool) => this.#definitionOf(tool, scope));
  }

  /**
   * Runs one registered tool as the session would.
   *
   * This is the registry's own entry point: it takes the arguments a caller
   * controls and supplies the upstream context itself, so a test does not have
   * to fabricate an `ExtensionToolContext` to exercise the callback.
   */
  async invoke(
    scope: ToolCallScope,
    name: string,
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<unknown>> {
    const tool = this.#tools.get(name);
    if (tool === undefined) {
      return failure(`no tool named ${name} is registered`);
    }
    return this.#run(tool, scope, toolCallId, params, signal);
  }

  async #run(
    tool: ApplicationTool,
    scope: ToolCallScope,
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
  ): Promise<AgentToolResult<unknown>> {
    if (!this.#options.authority(scope).permits(tool.name)) {
      return failure(`the current scope does not permit the ${tool.name} tool`);
    }
    try {
      const result = await tool.execute({ toolCallId, signal, scope }, params as Static<TSchema>);
      return {
        content: [{ type: "text", text: result.content }],
        details: result.details ?? {},
        ...(result.isError === undefined ? {} : { isError: result.isError }),
      };
    } catch (error) {
      // A missing capability and any other callback failure both surface as a
      // tool failure: the model must not receive a raw filesystem or shell
      // fallback in place of the capability it asked for.
      return failure(error instanceof Error ? error.message : String(error));
    }
  }

  #definitionOf(tool: ApplicationTool, scope: ToolCallScope): ToolDefinition {
    return {
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      execute: async (toolCallId, params, signal) => this.#run(tool, scope, toolCallId, params, signal),
    };
  }
}
