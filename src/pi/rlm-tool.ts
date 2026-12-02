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

/**
 * The publication a `finish` may carry.
 *
 * `docs/probe-retrieval.md` §Probe publication: "A `finish` that carries a
 * report, sources, a brief and tags also publishes a Probe Record"; the host
 * "owns IDs, publication time, producer and effective policy", which is why the
 * caller supplies only the content the record describes.
 */
export interface ProbeFinishPublication {
  invocationId: string;
  reportRef: string;
  sources: string[];
  brief: string;
  tags: string[];
}

export interface RlmToolOptions {
  runtime: RlmRuntime;
  /**
   * The model profile a child runs under.
   *
   * A function rather than a string because the answer is only needed when a child is launched:
   * `docs/views/app-configuration.md` §Configuration file makes a document that selects nothing legal,
   * so the host starts and serves without one, and the absent selection has to be reported at the
   * launch that needs it rather than at startup.
   */
  childProfileRef(): string;
  /**
   * Publishes a Probe from a `finish` that carries everything a publication
   * needs.
   *
   * `docs/rlm-runtime.md` §Invocation Interface: "A `finish` that carries a
   * report, sources, a brief and tags also publishes a Probe Record ... A
   * `finish` without those fields settles the invocation without publishing."
   * The runtime cannot decide that itself: it owns no report content and no
   * policy.
   */
  publishProbe?(publication: ProbeFinishPublication): Promise<{ probeId: string; revision: string }>;
}

/** The operations the tool declares. An undeclared one is refused, not passed through. */
const DECLARED_OPERATIONS = ["invoke", "status", "cancel", "finish"] as const;

interface RlmToolArguments {
  operation?: string;
  task?: string;
  scopeRef?: string;
  selectedMaterialRefs?: string[];
  invocationId?: string;
  outcome?: string;
  reportRef?: string;
  unresolved?: string[];
  /** The sources the report rests on, when the finish publishes a Probe. */
  sources?: string[];
  /** The one-sentence brief the publication carries. */
  brief?: string;
  /** The tags the publication carries; normalized by the Probe store. */
  tags?: string[];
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
      modelProfileRef: options.childProfileRef(),
      // The material the caller selected for the child. `docs/rlm-runtime.md`
      // §Model Input: "The initial input carries a concise Memory selection and
      // source references" — the selection travels with the request, and the
      // launch checks each reference against the child's scope before it
      // enters the child's input.
      selectedMaterialRefs: request.selectedMaterialRefs ?? [],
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
    // `docs/rlm-runtime.md` §Invocation Interface: a finish that carries a
    // report, sources, a brief and tags also publishes a Probe Record; one that
    // does not settles without publishing. The report reference is part of the
    // set, so a finish naming no report has nothing to publish.
    const publication =
      request.reportRef === undefined ||
      request.sources === undefined ||
      request.sources.length === 0 ||
      request.brief === undefined ||
      request.tags === undefined ||
      request.tags.length === 0
        ? undefined
        : {
            invocationId: request.invocationId,
            reportRef: request.reportRef,
            sources: request.sources,
            brief: request.brief,
            tags: request.tags,
          };
    const published = publication === undefined ? undefined : await options.publishProbe?.(publication);
    return describe(
      context,
      await options.runtime.settle(request.invocationId, context.scope.executionId, {
        outcome,
        // The reference the publication produced travels with the settled
        // result, so the record it names is reachable from the invocation.
        probeRecordRefs:
          published === undefined ? [] : [`ohara://probe/${published.probeId}?revision=${published.revision}`],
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
      selectedMaterialRefs: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "The recorded material the child should start from; each is checked against the child's scope before it enters the child's input.",
        }),
      ),
      invocationId: Type.Optional(Type.String({ description: "The invocation status, cancel or finish addresses." })),
      outcome: Type.Optional(Type.String({ description: "The terminal outcome a finish reports." })),
      reportRef: Type.Optional(Type.String({ description: "The report a finish records." })),
      sources: Type.Optional(
        Type.Array(Type.String(), { description: "The source references the report rests on." }),
      ),
      brief: Type.Optional(Type.String({ description: "The one-sentence brief a publication carries." })),
      tags: Type.Optional(Type.Array(Type.String(), { description: "The tags a publication carries." })),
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
