/**
 * The `rlm` tool: a model-side entry to the recursive runtime.
 *
 * The tool is how a session asks for a child invocation, and how a child settles
 * its own result slot. It carries the task and the requested scope; the caller's
 * identity comes from the session the tool was registered on, never from the
 * tool's arguments, so a model cannot name another execution's authority.
 *
 * `status` and `cancel` address only invocations owned by the caller, so they
 * take the caller from the session for the same reason.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import { toolFailure, undeclaredOperationMessage } from "./tool-result.js";
import type { InvocationRecord, RlmRuntime } from "../rlm/runtime.js";

export interface RlmToolOptions {
  runtime: RlmRuntime;
  /** The model profile a child runs under. */
  childProfileRef: string;
}

/** The operations the tool declares. An undeclared one is refused, not passed through. */
const DECLARED_OPERATIONS = ["invoke", "status", "cancel", "finish"] as const;

interface RlmToolArguments {
  operation?: string;
  task?: string;
  scopeRef?: string;
  invocationId?: string;
  outcome?: string;
  reportRef?: string;
  unresolved?: string[];
}

export function rlmTool(options: RlmToolOptions): ApplicationTool {
  /**
   * Invokes a child with this session as its caller.
   *
   * The caller is the session the tool was registered on, not a value the model
   * supplied: a model that could name its own caller could name another
   * execution's authority.
   */
  async function invokeChild(
    context: ApplicationToolContext,
    request: RlmToolArguments,
  ): Promise<ApplicationToolResult> {
    const result = await options.runtime.invoke({
      requestId: `rlm-${context.toolCallId}`,
      callerExecutionId: context.scope.executionId,
      task: request.task ?? "",
      modelProfileRef: options.childProfileRef,
      selectedMaterialRefs: [],
      requestedScopeRef: request.scopeRef ?? "",
      // The native tool call this invocation answers. A restart pairs the
      // persisted result with this call rather than inventing a second one.
      parentToolCallId: context.toolCallId,
    });

    if (result.outcome === "limited") {
      // A limited launch is not a completed one: the child did not run, and the
      // unresolved work is what the caller has to decide about.
      return {
        content: `the invocation was limited; unresolved: ${result.unresolved.join(", ")}`,
        details: { outcome: result.outcome, unresolved: result.unresolved },
        isError: true,
      };
    }
    if (result.outcome === "failed") {
      return {
        content: `the invocation failed: ${result.error?.message ?? "no reason recorded"}`,
        details: { outcome: result.outcome },
        isError: true,
      };
    }
    if (result.outcome === "reconciliation_pending") {
      // `docs/rlm-runtime.md` §Invocation Interface: reconciliation "delivers a
      // persisted result to the reconstructed caller as ordinary follow-up
      // input, never as an unpaired native tool result." Reporting this as a
      // completed call would hand the caller a result it never received, and
      // reporting it as failed would say work still in flight did not happen.
      return {
        content:
          "the invocation was started by a previous host and awaits reconciliation; its result will arrive as follow-up input",
        details: { outcome: result.outcome, invocationId: result.invocationId },
        isError: true,
      };
    }
    return {
      content: result.reportRef === undefined ? "the invocation completed without a report" : result.reportRef,
      details: {
        outcome: result.outcome,
        invocationId: result.invocationId,
        ...(result.reportRef === undefined ? {} : { reportRef: result.reportRef }),
        unresolved: result.unresolved,
      },
    };
  }

  function reportOwnedInvocation(
    context: ApplicationToolContext,
    invocationId: string | undefined,
  ): ApplicationToolResult {
    if (invocationId === undefined) return toolFailure("status needs the invocationId it addresses");
    return describe(context, options.runtime.status(invocationId, context.scope.executionId));
  }

  async function cancelOwnedInvocation(
    context: ApplicationToolContext,
    invocationId: string | undefined,
  ): Promise<ApplicationToolResult> {
    if (invocationId === undefined) return toolFailure("cancel needs the invocationId it addresses");
    return describe(context, await options.runtime.cancel(invocationId, context.scope.executionId));
  }

  /**
   * Settles the caller's own invocation.
   *
   * The runtime stages the result and settles it after the native turn ends; a
   * turn that ends without a valid result is recorded as failed rather than as
   * completed.
   */
  async function settleOwnInvocation(
    context: ApplicationToolContext,
    request: RlmToolArguments,
  ): Promise<ApplicationToolResult> {
    if (request.invocationId === undefined) return toolFailure("finish needs the invocationId it settles");
    const outcome = (request.outcome ?? "completed") as "completed" | "limited" | "cancelled" | "failed";
    return describe(
      context,
      await options.runtime.settle(request.invocationId, context.scope.executionId, {
        outcome,
        probeRecordRefs: [],
        unresolved: request.unresolved ?? [],
        ...(request.reportRef === undefined ? {} : { reportRef: request.reportRef }),
      }),
    );
  }

  return {
    name: "rlm",
    label: "Recursive invocation",
    description:
      "Ask a child agent to investigate one question and return its result, address an invocation you own, or finish your own invocation with its result.",
    parameters: Type.Object({
      operation: Type.Optional(
        Type.Union(
          DECLARED_OPERATIONS.map((operation) => Type.Literal(operation)),
          { description: "Defaults to invoke." },
        ),
      ),
      task: Type.Optional(Type.String({ description: "The question the child should answer." })),
      scopeRef: Type.Optional(Type.String({ description: "The scope the child runs under; it may narrow, never widen." })),
      invocationId: Type.Optional(Type.String({ description: "The invocation status, cancel or finish addresses." })),
      outcome: Type.Optional(Type.String({ description: "The terminal outcome a finish reports." })),
      reportRef: Type.Optional(Type.String({ description: "The report a finish records." })),
      unresolved: Type.Optional(Type.Array(Type.String(), { description: "Work the finish leaves unresolved." })),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as RlmToolArguments;
      const undeclared = undeclaredOperationMessage(request.operation ?? "invoke", DECLARED_OPERATIONS, "rlm");
      if (undeclared !== undefined) return toolFailure(undeclared);
      const operation = (request.operation ?? "invoke") as (typeof DECLARED_OPERATIONS)[number];
      switch (operation) {
        case "status":
          return reportOwnedInvocation(context, request.invocationId);
        case "cancel":
          return cancelOwnedInvocation(context, request.invocationId);
        case "finish":
          return settleOwnInvocation(context, request);
        default:
          return invokeChild(context, request);
      }
    },
  };
}

function describe(context: ApplicationToolContext, record: InvocationRecord): ApplicationToolResult {
  return {
    content: JSON.stringify({
      invocationId: record.invocationId,
      state: record.state,
      ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
      ...(record.result === undefined ? {} : { result: record.result }),
    }),
    details: {
      invocationId: record.invocationId,
      state: record.state,
      callerExecutionId: context.scope.executionId,
    },
  };
}
