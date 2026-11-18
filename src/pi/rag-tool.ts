/**
 * The `rag` tool: retrieval, assessment and adoption over the host's own Probe
 * records.
 *
 * `docs/probe-retrieval.md` §Retrieval interface: "The `rag` tool exposes
 * `search`, `briefs`, `open`, `assess` and `adopt`. `search` returns a query ID,
 * candidate page, opaque cursor and explicit truncation flag. `briefs`/`open`
 * take exact Probe revision pairs. `assess` takes the query ID and the
 * structured assessment below; `adopt` binds that assessment to a produced
 * output." The caller's execution identity is the session the tool was
 * registered on, never a value the model supplied.
 */

import { Type } from "typebox";
import type { ApplicationTool, ApplicationToolContext, ApplicationToolResult } from "./application-tools.js";
import { toolFailure, undeclaredOperationMessage } from "./tool-result.js";
import type { RetrievalService } from "../probe/retrieval.js";
import type { ReuseHarness } from "../probe/reuse.js";

export interface RagToolOptions {
  retrievalOf(context: ApplicationToolContext): RetrievalService | undefined;
  /**
   * Records that this caller read one full record.
   *
   * `docs/probe-retrieval.md` §Adoption records: "A search appearance, a
   * full-record read and adoption are distinct events." The open operation is
   * the full-record read, so the event it produces is recorded here rather than
   * left to a caller that has no identity to record it under.
   */
  recordRead?(context: ApplicationToolContext, pair: { probeId: string; revision: string }): Promise<void>;
  reuseOf(context: ApplicationToolContext): ReuseHarness | undefined;
  /** The authenticated execution the tool call belongs to. */
  executionOf(context: ApplicationToolContext): string;
}

const DECLARED_OPERATIONS = ["search", "briefs", "open", "assess", "adopt"] as const;

export function ragTool(options: RagToolOptions): ApplicationTool {
  return {
    name: "rag",
    label: "Probe retrieval",
    description:
      "Search published Probe records, read exact revisions, assess reuse and bind the assessment to an output.",
    parameters: Type.Object({
      operation: Type.Union(
        DECLARED_OPERATIONS.map((operation) => Type.Literal(operation)),
        { description: "The operation the payload carries." },
      ),
      need: Type.Optional(Type.String({ description: "What the request needs, in the caller's words." })),
      queryTerms: Type.Optional(Type.Array(Type.String(), { description: "The terms the search matches." })),
      tagFilter: Type.Optional(
        Type.Object({
          tags: Type.Array(Type.String(), { description: "The stored tags the candidate set narrows by." }),
          mode: Type.Union([Type.Literal("all"), Type.Literal("any")]),
        }),
      ),
      matchPolicy: Type.Optional(
        Type.Object({
          tolerance: Type.Union([Type.Literal("strict"), Type.Literal("broad")]),
          desiredCandidates: Type.Integer(),
        }),
      ),
      temporalWeight: Type.Optional(
        Type.Object({
          basis: Type.Union([Type.Literal("recorded"), Type.Literal("applicability"), Type.Literal("verified")]),
          referenceTime: Type.String(),
          influence: Type.Union([Type.Literal("none"), Type.Literal("prefer_near")]),
        }),
      ),
      probeId: Type.Optional(Type.String({ description: "The Probe a briefs, open, assess or adopt names." })),
      revision: Type.Optional(Type.String({ description: "The exact revision the operation names." })),
      queryId: Type.Optional(Type.String({ description: "The query an assessment addresses." })),
      candidates: Type.Optional(
        Type.Array(
          Type.Object({ probeId: Type.String(), revision: Type.String() }),
          { description: "The candidate revisions the assessment judges." },
        ),
      ),
      outcome: Type.Optional(
        Type.Union([Type.Literal("reuse"), Type.Literal("supplement"), Type.Literal("investigate_new")]),
      ),
      reasons: Type.Optional(Type.String({ description: "Why the assessment concluded as it did." })),
      supportedFindings: Type.Optional(
        Type.Array(Type.String(), { description: "The findings the outcome adopts." }),
      ),
      unresolvedGaps: Type.Optional(
        Type.Array(Type.String(), { description: "The questions the outcome leaves unresolved." }),
      ),
      dimensions: Type.Optional(
        Type.Object({
          intent: Type.Optional(Type.String()),
          premises: Type.Optional(Type.String()),
          coverage: Type.Optional(Type.String()),
          sourceChanges: Type.Optional(Type.String()),
          evidence: Type.Optional(Type.String()),
          requiredAssurance: Type.Optional(Type.String()),
          access: Type.Optional(Type.String()),
        }),
      ),
      adoptionId: Type.Optional(Type.String({ description: "The identity of the adoption being recorded." })),
      decisionId: Type.Optional(Type.String({ description: "The assessment an adopt binds." })),
      findingRefs: Type.Optional(
        Type.Array(Type.String(), { description: "The finding references the adoption carries." }),
      ),
      outputRef: Type.Optional(Type.String({ description: "The output the adoption produced." })),
    }),
    async execute(context: ApplicationToolContext, params): Promise<ApplicationToolResult> {
      const request = params as Record<string, unknown>;
      const undeclared = undeclaredOperationMessage(request.operation, DECLARED_OPERATIONS, "rag");
      if (undeclared !== undefined) return toolFailure(undeclared);
      const operation = request.operation as (typeof DECLARED_OPERATIONS)[number];

      const retrieval = options.retrievalOf(context);
      const reuse = options.reuseOf(context);
      if (retrieval === undefined || reuse === undefined) {
        return toolFailure("this session has no probe retrieval service");
      }

      try {
        switch (operation) {
          case "search": {
            if (typeof request.need !== "string" || request.need.length === 0) {
              return toolFailure("rag search needs the need it resolves");
            }
            const page = retrieval.search({
              need: request.need,
              queryTerms: (request.queryTerms as string[] | undefined) ?? [],
              // `docs/probe-retrieval.md` §Retrieval Interface names `tagFilter`
              // as part of the request, so the tool that forwards a request
              // forwards this field too.
              ...(request.tagFilter === undefined
                ? {}
                : { tagFilter: request.tagFilter as { tags: string[]; mode: "all" | "any" } }),
              matchPolicy: (request.matchPolicy as { tolerance: "strict" | "broad"; desiredCandidates: number } | undefined) ?? {
                tolerance: "broad",
                desiredCandidates: 5,
              },
              temporalWeight: (request.temporalWeight as {
                basis: "recorded" | "applicability" | "verified";
                referenceTime: string;
                influence: "none" | "prefer_near";
              } | undefined) ?? { basis: "recorded", referenceTime: new Date().toISOString(), influence: "none" },
            });
            return { content: JSON.stringify(page), details: page };
          }
          case "briefs": {
            const pairs = (request.candidates as { probeId: string; revision: string }[] | undefined) ?? [];
            const briefs = retrieval.briefs(pairs);
            return { content: JSON.stringify(briefs), details: { briefs } };
          }
          case "open": {
            if (typeof request.probeId !== "string" || typeof request.revision !== "string") {
              return toolFailure("rag open needs the exact Probe revision pair");
            }
            const record = retrieval.open({ probeId: request.probeId, revision: request.revision });
            // Recorded after the authorized read succeeded, so a denied open is
            // not an event.
            await options.recordRead?.(context, { probeId: record.probeId, revision: record.revision });
            return { content: JSON.stringify(record), details: record };
          }
          case "assess": {
            const assessment = reuse.assess({
              queryId: String(request.queryId ?? ""),
              candidates: (request.candidates as { probeId: string; revision: string }[] | undefined) ?? [],
              outcome: request.outcome as "reuse" | "supplement" | "investigate_new",
              reasons: String(request.reasons ?? ""),
              supportedFindings: (request.supportedFindings as string[] | undefined) ?? [],
              unresolvedGaps: (request.unresolvedGaps as string[] | undefined) ?? [],
              ...(request.dimensions === undefined ? {} : { dimensions: request.dimensions as never }),
            });
            return { content: JSON.stringify(assessment), details: assessment };
          }
          case "adopt": {
            const adoption = reuse.adopt({
              adoptionId: String(request.adoptionId ?? ""),
              // The execution identity is the session's, never a value the model
              // supplied.
              executionId: options.executionOf(context),
              decisionId: String(request.decisionId ?? ""),
              probeId: String(request.probeId ?? ""),
              revision: String(request.revision ?? ""),
              findingRefs: (request.findingRefs as string[] | undefined) ?? [],
              outputRef: String(request.outputRef ?? ""),
            });
            return { content: JSON.stringify(adoption), details: adoption };
          }
        }
      } catch (error) {
        // A refusal names the rule, never the material it refused to read.
        return toolFailure(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
