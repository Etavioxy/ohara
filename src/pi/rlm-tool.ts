/**
 * The `rlm` tool: a model-side entry to the recursive runtime.
 *
 * The tool is how a session asks for a child invocation. It carries the task and
 * the requested scope; the caller's identity comes from the session the tool was
 * registered on, never from the tool's arguments, so a model cannot name another
 * execution's authority.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext } from "./application-tools.js";
import type { RlmRuntime } from "../rlm/runtime.js";

export interface RlmToolOptions {
  runtime: RlmRuntime;
  /** The model profile a child runs under. */
  childProfileRef: string;
}

export function rlmTool(options: RlmToolOptions): ApplicationTool {
  return {
    name: "rlm",
    label: "Recursive invocation",
    description:
      "Ask a child agent to investigate one question and return its result. Use it when a question needs its own search rather than a longer turn.",
    parameters: Type.Object({
      task: Type.String({ description: "The question the child should answer." }),
      scopeRef: Type.String({ description: "The scope the child runs under; it may narrow, never widen." }),
    }),
    async execute(context: ApplicationToolContext, params) {
      const { task, scopeRef } = params as { task: string; scopeRef: string };
      const result = await options.runtime.invoke({
        requestId: `rlm-${context.toolCallId}`,
        // The caller is the session the tool was registered on, not a value the
        // model supplied.
        callerExecutionId: context.scope.executionId,
        task,
        modelProfileRef: options.childProfileRef,
        selectedMaterialRefs: [],
        requestedScopeRef: scopeRef,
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
    },
  };
}
