/**
 * The presentation view's model.
 *
 * `docs/presentation-harness.md` §Capability declarations declares the registry — `report`,
 * `comparison`, `timeline`, `reuse_heatmap` — and the payload shapes each accepts. This
 * module reads a published payload into the shape a trusted renderer consumes, and it
 * rejects what the contract rejects: undecodable payloads, cells naming undeclared
 * columns, intervals ending before they start, and unknown capabilities.
 *
 * It does not evaluate anything. "Agents select trusted renderers and provide data, not
 * executable browser programs", so a payload that is not one of the declared shapes is a
 * presentation this client cannot show rather than a script it runs.
 */

export type PresentationEvidence = { ref: string; label: string };

/** One declared action, as the capability names it. */
export interface PresentationAction {
  id: string;
  label: string;
  effect: "inspect" | "prompt" | "control";
}

interface PresentationBase {
  capabilityId: string;
  revision: string;
  title: string;
  /** Whether the host has published a later revision of this report. */
  superseded: boolean;
  /** Whether the host withdrew the presentation, in which case its text is not shown. */
  withdrawn: boolean;
  actions: PresentationAction[];
}

export type PresentationViewModel =
  | (PresentationBase & { kind: "report"; markdown: string; evidence: PresentationEvidence[] })
  | (PresentationBase & {
      kind: "comparison";
      columns: { id: string; label: string }[];
      rows: { id: string; label: string; cells: Record<string, string> }[];
    })
  | (PresentationBase & {
      kind: "timeline";
      items: { id: string; label: string; start: string; end?: string; evidence: PresentationEvidence[] }[];
    });

/**
 * The actions the contract's built-in ids name.
 *
 * A capability enables only the actions it declares, so this is a lookup for the label and
 * effect of an id the payload named rather than a list of everything possible.
 */
const BUILT_IN_ACTIONS: Readonly<Record<string, { label: string; effect: PresentationAction["effect"] }>> = {
  open_source: { label: "Open source", effect: "inspect" },
  ask: { label: "Ask", effect: "prompt" },
  execution_control: { label: "Execution control", effect: "control" },
};

/**
 * Reads one published presentation payload.
 *
 * Returns `undefined` when the payload is not one of the declared shapes, so the caller can
 * report a presentation it cannot render instead of showing a partial guess. The rules are
 * the contract's: column ids unique, cells naming declared columns, intervals not ending
 * before they start, and raw HTML left as text by the renderer rather than interpreted here.
 */
export function readPresentation(input: {
  capabilityId: string;
  revision: string;
  payload: unknown;
  superseded?: boolean;
  withdrawn?: boolean;
  actionIds?: string[];
}): PresentationViewModel | undefined {
  const payload = input.payload;
  if (typeof payload !== "object" || payload === null) return undefined;
  const body = payload as Record<string, unknown>;
  const title = body["title"];
  if (typeof title !== "string") return undefined;

  const base: PresentationBase = {
    capabilityId: input.capabilityId,
    revision: input.revision,
    title,
    superseded: input.superseded === true,
    withdrawn: input.withdrawn === true,
    actions: (input.actionIds ?? []).flatMap((id) => {
      const action = BUILT_IN_ACTIONS[id];
      // An unknown action id is not offered: the capability asked for something the client
      // has no renderer for, and inventing a label would promise an effect it cannot run.
      return action === undefined ? [] : [{ id, label: action.label, effect: action.effect }];
    }),
  };

  switch (input.capabilityId) {
    case "report": {
      const markdown = body["markdown"];
      if (typeof markdown !== "string") return undefined;
      return {
        ...base, kind: "report", markdown,
        evidence: readEvidence(body["evidence"]),
      };
    }
    case "comparison": {
      const columns = readColumns(body["columns"]);
      if (columns === undefined) return undefined;
      const rows = readRows(body["rows"], columns);
      if (rows === undefined) return undefined;
      return { ...base, kind: "comparison", columns, rows };
    }
    case "timeline": {
      const items = readTimelineItems(body["items"]);
      if (items === undefined) return undefined;
      return { ...base, kind: "timeline", items };
    }
    default:
      // `reuse_heatmap` and anything else: this client has no trusted renderer for it, so
      // the presentation is unreadable rather than rendered as an approximation.
      return undefined;
  }
}

function readEvidence(value: unknown): PresentationEvidence[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const row = entry as Record<string, unknown>;
    return typeof row["ref"] === "string" && typeof row["label"] === "string"
      ? [{ ref: row["ref"], label: row["label"] }]
      : [];
  });
}

function readColumns(value: unknown): { id: string; label: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const columns: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as Record<string, unknown>;
    const id = row["id"];
    const label = row["label"];
    // Column ids must be unique: two columns with one id make a cell ambiguous, and the
    // renderer would have to pick one.
    if (typeof id !== "string" || typeof label !== "string" || seen.has(id)) return undefined;
    seen.add(id);
    columns.push({ id, label });
  }
  return columns;
}

function readRows(
  value: unknown,
  columns: { id: string; label: string }[],
): { id: string; label: string; cells: Record<string, string> }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const declared = new Set(columns.map((column) => column.id));
  const rows: { id: string; label: string; cells: Record<string, string> }[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as Record<string, unknown>;
    const id = row["id"];
    const label = row["label"];
    if (typeof id !== "string" || typeof label !== "string" || seen.has(id)) return undefined;
    seen.add(id);
    const raw = row["cells"];
    if (typeof raw !== "object" || raw === null) return undefined;
    const cells: Record<string, string> = {};
    for (const [key, cell] of Object.entries(raw as Record<string, unknown>)) {
      // A cell naming an undeclared column has nowhere to render, so the payload is
      // rejected rather than silently losing it.
      if (!declared.has(key)) return undefined;
      cells[key] = renderCell(cell);
    }
    rows.push({ id, label, cells });
  }
  return rows;
}

/** Renders one declared cell value: text, a finite number, a boolean or evidence. */
function renderCell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object" && value !== null) {
    const row = value as Record<string, unknown>;
    if (typeof row["label"] === "string") return row["label"];
  }
  return "";
}

function readTimelineItems(
  value: unknown,
): { id: string; label: string; start: string; end?: string; evidence: PresentationEvidence[] }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: { id: string; label: string; start: string; end?: string; evidence: PresentationEvidence[] }[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const row = entry as Record<string, unknown>;
    const id = row["id"];
    const label = row["label"];
    const start = row["start"];
    const end = row["end"];
    if (typeof id !== "string" || typeof label !== "string" || typeof start !== "string" || seen.has(id)) return undefined;
    if (end !== undefined && typeof end !== "string") return undefined;
    // An interval cannot end before it starts. A missing endpoint is open-ended and is
    // kept absent rather than invented.
    if (typeof end === "string" && Date.parse(end) < Date.parse(start)) return undefined;
    seen.add(id);
    items.push({ id, label, start, ...(typeof end === "string" ? { end } : {}), evidence: readEvidence(row["evidence"]) });
  }
  return items;
}
