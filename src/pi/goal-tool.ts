/**
 * The `goal` tool: the agent's own judgment of whether its task is done.
 *
 * `assess` stages that judgment for settlement at the end of the turn and
 * `transition` records a task label with the reason for the change. Neither
 * exposes checkpoint controls: a tool that could take a checkpoint would let the
 * model decide where its own history forks.
 *
 * The runtime validates the shape of an assessment, not the truth of its
 * analysis. A missing or malformed assessment never reads as fulfillment.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import type { GoalAssessment, GoalHarness } from "../rlm/goal-harness.js";

const DECLARED_OPERATIONS = ["assess", "transition"] as const;

export interface GoalToolOptions {
  /** The harness for the session the tool is registered on. */
  harnessOf(context: ApplicationToolContext): GoalHarness | undefined;
}

export function goalTool(options: GoalToolOptions): ApplicationTool {
  return {
    name: "goal",
    label: "Goal assessment",
    description:
      "Record whether your task is fulfilled, or which task you are now working on and why it changed.",
    parameters: Type.Object({
      operation: Type.Union(DECLARED_OPERATIONS.map((operation) => Type.Literal(operation))),
      outcome: Type.Optional(
        Type.Union([Type.Literal("fulfilled"), Type.Literal("unfulfilled")], {
          description: "What assess reports.",
        }),
      ),
      supportingRefs: Type.Optional(
        Type.Array(Type.String(), { description: "Result references that support a fulfilled outcome." }),
      ),
      unresolved: Type.Optional(Type.Array(Type.String(), { description: "Work an unfulfilled outcome leaves." })),
      nextDirection: Type.Optional(Type.String({ description: "The direction an unfulfilled goal proposes." })),
      label: Type.Optional(Type.String({ description: "The task the transition names." })),
      reason: Type.Optional(Type.String({ description: "Why the task changed." })),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as {
        operation?: string;
        outcome?: string;
        supportingRefs?: string[];
        unresolved?: string[];
        nextDirection?: string;
        label?: string;
        reason?: string;
      };
      const operation = request.operation ?? "";
      if (!(DECLARED_OPERATIONS as readonly string[]).includes(operation)) {
        return failure(`the goal tool does not declare the operation ${operation}`);
      }

      const harness = options.harnessOf(context);
      if (harness === undefined) {
        return failure("this session has no goal harness");
      }

      if (operation === "transition") {
        if (request.label === undefined || request.reason === undefined) {
          return failure("a transition needs a task label and the reason it changed");
        }
        const transition = harness.transition({ label: request.label, reason: request.reason });
        return { content: `working on ${transition.label}`, details: transition };
      }

      // A malformed assessment is refused here as well as by the harness, so the
      // model receives the reason rather than a stack trace.
      let assessment: GoalAssessment;
      if (request.outcome === "fulfilled") {
        assessment = { outcome: "fulfilled", supportingRefs: request.supportingRefs ?? [] };
      } else if (request.outcome === "unfulfilled") {
        assessment = {
          outcome: "unfulfilled",
          unresolved: request.unresolved ?? [],
          nextDirection: request.nextDirection ?? "",
        };
      } else {
        return failure(`the goal assessment outcome must be fulfilled or unfulfilled, not ${String(request.outcome)}`);
      }

      try {
        harness.assess(assessment);
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
      }
      return {
        content: `staged a ${assessment.outcome} assessment for settlement at the end of this turn`,
        details: { outcome: assessment.outcome },
      };
    },
  };
}

function failure(message: string): ApplicationToolResult {
  return { content: message, isError: true };
}
