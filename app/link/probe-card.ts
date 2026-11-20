/**
 * Probe cards.
 *
 * `docs/views/probe-workspace.md` §Probe list: each row is a Probe revision presented as a
 * card, the brief is the primary text and tags the primary filter affordance, and "a card
 * whose brief is missing or invalid is shown as unavailable rather than filled with an
 * excerpt, because a keyword hit is not a brief."
 *
 * That rule is the reason this module exists. A payload from a search hit or a partial
 * record carries text that is not a brief, and rendering it in the brief's place would
 * present a search excerpt as a summary the Probe published.
 */

import { matchesTagSelection, type TagSelection } from "./tag-selection.js";

/** One Probe revision, as the workspace presents it. */
export interface ProbeCard {
  probeId: string;
  revision: string;
  brief: string;
  tags: string[];
  producerExecutionId: string;
  recordedAt: string;
  lastAdoptedAt?: string;
  applicability: { premises: string[]; coverage: string[] };
}

/**
 * A card whose brief could not be read.
 *
 * Distinct from a card with an empty brief: one was never read, the other was read and the
 * Probe published no summary. The list shows them differently, and neither is filled with an
 * excerpt from elsewhere.
 */
export interface UnavailableProbeCard {
  probeId: string;
  revision: string;
  unavailable: "brief_missing" | "brief_invalid";
}

export type ProbeRow = { kind: "card"; card: ProbeCard } | { kind: "unavailable"; row: UnavailableProbeCard };

/**
 * Reads one published Probe record into a row.
 *
 * Returns an unavailable row rather than a card when the brief is absent or is not a
 * non-empty string. The payload's other fields are not substituted for it: a title, a tag or
 * an excerpt names the Probe, it does not summarise it.
 */
export function readProbeRow(payload: unknown): ProbeRow | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  const probeId = record["probeId"];
  const revision = record["revision"];
  if (typeof probeId !== "string" || typeof revision !== "string") return undefined;

  const brief = record["brief"];
  if (typeof brief !== "string") return { kind: "unavailable", row: { probeId, revision, unavailable: "brief_missing" } };
  if (brief.trim().length === 0) return { kind: "unavailable", row: { probeId, revision, unavailable: "brief_invalid" } };

  const tags = Array.isArray(record["tags"])
    ? record["tags"].filter((tag): tag is string => typeof tag === "string")
    : [];
  const producerExecutionId = record["producerExecutionId"];
  const recordedAt = record["recordedAt"];
  const applicability = record["applicability"];
  const premises = applicability !== null && typeof applicability === "object"
    && Array.isArray((applicability as Record<string, unknown>)["premises"])
    ? ((applicability as Record<string, unknown>)["premises"] as unknown[]).filter((item): item is string => typeof item === "string")
    : [];
  const coverage = applicability !== null && typeof applicability === "object"
    && Array.isArray((applicability as Record<string, unknown>)["coverage"])
    ? ((applicability as Record<string, unknown>)["coverage"] as unknown[]).filter((item): item is string => typeof item === "string")
    : [];
  const lastAdoptedAt = record["lastAdoptedAt"];

  return {
    kind: "card",
    card: {
      probeId,
      revision,
      brief,
      tags,
      // A producer the record does not name is reported as unknown rather than as an empty
      // id, which would look like an execution whose identity is the empty string.
      producerExecutionId: typeof producerExecutionId === "string" ? producerExecutionId : "unknown",
      recordedAt: typeof recordedAt === "string" ? recordedAt : "",
      ...(typeof lastAdoptedAt === "string" ? { lastAdoptedAt } : {}),
      applicability: { premises, coverage },
    },
  };
}

/**
 * The rows a tag selection leaves.
 *
 * Only cards carry tags; an unavailable row has nothing to match on and is dropped when a
 * selection is active, because a filter is a statement about what the reader wants to see and
 * a row with no tags cannot satisfy it. With no selection every row stays.
 */
export function filterProbeRows(rows: readonly ProbeRow[], selection: TagSelection): ProbeRow[] {
  if (selection.keys.length === 0) return [...rows];
  return rows.filter((row) => row.kind === "card" && matchesTagSelection(selection, row.card.tags));
}
