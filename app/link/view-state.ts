/**
 * Per-kind view state.
 *
 * `docs/app-workspace.md` §View identity and navigation: "A domain view declares its own
 * serializable `viewState` and supported intents." Each of the six view documents declares the
 * payload it owns — `ProbeWorkspaceViewState`, `MemoryWorkspaceViewState`,
 * `ToolsetBrowserViewState`, `StorageManagementViewState`, `EditorViewState`,
 * `ExecutionInspectorViewState` — and this module is where those declarations become a check.
 *
 * It reads a payload from a snapshot, which is untrusted: a snapshot can come from an older build,
 * a hand-edited IndexedDB row, or a concurrent window with a different schema version. The rule is
 * the restore rule — a shape that does not validate is rejected rather than carried forward,
 * because a view that restores with a half-understood state shows something nobody chose.
 */

/** The kinds whose `viewState` a document declares. */
export const STATEFUL_VIEW_KINDS = [
  "probe", "memory", "toolset", "storage", "editor", "execution",
] as const;

export type StatefulViewKind = (typeof STATEFUL_VIEW_KINDS)[number];

/** `docs/views/execution-inspector.md` §Page contract. */
export interface ExecutionInspectorViewState {
  zoom: { unit: "day" | "hour" | "minute"; anchor: string };
  scroll: { leftMs: number; topPx: number };
  selectedMarkId?: string;
  expandedExecutionIds: string[];
  laneOrder: "start" | "depth";
  filters: { kinds: string[]; onlyUnsettled: boolean };
  textFallback: boolean;
}

/** `docs/views/probe-workspace.md` §Page contract. */
export interface ProbeWorkspaceViewState {
  calendar: { month: string; timeZone: string; metric: "published" | "read" | "adopted" };
  filters: { tags: string[]; tagMode: "all" | "any"; producerExecutionId?: string };
  selectedProbe?: { probeId: string; revision: string };
  listScrollPx: number;
  matrix: { axis: "execution" | "probe"; collapsed: boolean };
}

/** `docs/views/memory-workspace.md` §Page contract. */
export interface MemoryWorkspaceViewState {
  documentId?: string;
  revision?: string;
  mode: "read" | "diff" | "links";
  diffBase?: string;
  linkDirection: "outgoing" | "incoming";
  searchTerms: string[];
  outlineCollapsed: boolean;
  scrollAnchor?: string;
}

/** `docs/views/toolset-browser.md` §Page contract. */
export interface ToolsetBrowserViewState {
  selectedNodeId?: string;
  expandedNodeIds: string[];
  searchTerms: string[];
  detailTab: "description" | "traits" | "binding";
  treeScrollPx: number;
  detailScrollPx: number;
}

/** `docs/views/storage-management.md` §Page contract. */
export interface StorageManagementViewState {
  section: "usage" | "archive" | "backup" | "restore" | "index";
  selectedArchiveId?: string;
  selectedBackupId?: string;
  pendingAction?: { kind: "archive" | "restore_archive" | "backup" | "restore_backup" | "rebuild_index"; requestId: string };
  scrollPx: number;
}

/** `docs/views/workspace-editor.md` §Page contract. */
export interface EditorViewState {
  target: { kind: "about_me" } | { kind: "whither" }
    | { kind: "memory"; documentId: string; revision?: string }
    | { kind: "probe"; probeId: string; revision: string }
    | { kind: "file"; hostId: string; path: string };
  mode: "edit" | "preview" | "diff";
  diffBase?: string;
  cursor?: { line: number; column: number };
  selection?: { from: number; to: number };
  scrollTopPx: number;
  draftRef?: string;
}

/** The state one kind declares, by the kind that declares it. */
export interface DeclaredViewState {
  probe: ProbeWorkspaceViewState;
  memory: MemoryWorkspaceViewState;
  toolset: ToolsetBrowserViewState;
  storage: StorageManagementViewState;
  editor: EditorViewState;
  execution: ExecutionInspectorViewState;
}

export type ViewStateResult<K extends StatefulViewKind> =
  | { kind: "valid"; state: DeclaredViewState[K] }
  /**
   * The payload did not validate.
   *
   * Carries the fields that failed rather than a single boolean: a restored view that says only
   * "invalid" gives a reader nothing to act on, and the snapshot's row is what has to change.
   */
  | { kind: "invalid"; fields: string[] };

/* Helpers. A validator that throws is one that cannot be reused on a snapshot, so each of these
   reports rather than throws, and the caller collects the field names. */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

/**
 * Validates one kind's payload.
 *
 * Missing optional fields are not failures; a missing required field is. That is the difference
 * between a state the document says may be absent and one the document says a reader always has —
 * and only the second makes a restored view unreadable as it was left.
 *
 * The return narrows `value` by assertion at each arm. Every field has been checked immediately
 * above it, and the alternative — building a fresh object field by field — would silently drop a
 * field this module does not yet know about, which is the failure mode a restore has to avoid.
 */
export function readViewState<K extends StatefulViewKind>(
  kind: K,
  value: unknown,
): ViewStateResult<K> {
  const invalid = (...fields: string[]): ViewStateResult<K> => ({ kind: "invalid", fields });
  if (!isRecord(value)) return invalid("viewState");

  switch (kind) {
    case "probe": {
      const calendar = value["calendar"];
      const filters = value["filters"];
      const matrix = value["matrix"];
      const selected = value["selectedProbe"];
      const fields: string[] = [];
      if (!isRecord(calendar)) fields.push("calendar");
      else {
        if (typeof calendar["month"] !== "string") fields.push("calendar.month");
        if (typeof calendar["timeZone"] !== "string") fields.push("calendar.timeZone");
        if (!oneOf(calendar["metric"], ["published", "read", "adopted"] as const)) fields.push("calendar.metric");
      }
      if (!isRecord(filters)) fields.push("filters");
      else {
        if (!strings(filters["tags"])) fields.push("filters.tags");
        if (!oneOf(filters["tagMode"], ["all", "any"] as const)) fields.push("filters.tagMode");
      }
      if (!finiteNumber(value["listScrollPx"])) fields.push("listScrollPx");
      if (!isRecord(matrix)) fields.push("matrix");
      else {
        if (!oneOf(matrix["axis"], ["execution", "probe"] as const)) fields.push("matrix.axis");
        if (typeof matrix["collapsed"] !== "boolean") fields.push("matrix.collapsed");
      }
      // `selectedProbe` is optional, but present and malformed is still a failure: a selection
      // that cannot be read would restore the view looking at nothing.
      if (selected !== undefined && !(isRecord(selected) && typeof selected["probeId"] === "string"
        && typeof selected["revision"] === "string")) fields.push("selectedProbe");
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    case "memory": {
      const fields: string[] = [];
      if (!oneOf(value["mode"], ["read", "diff", "links"] as const)) fields.push("mode");
      if (!oneOf(value["linkDirection"], ["outgoing", "incoming"] as const)) fields.push("linkDirection");
      if (!strings(value["searchTerms"])) fields.push("searchTerms");
      if (typeof value["outlineCollapsed"] !== "boolean") fields.push("outlineCollapsed");
      for (const optional of ["documentId", "revision", "diffBase", "scrollAnchor"]) {
        if (value[optional] !== undefined && typeof value[optional] !== "string") fields.push(optional);
      }
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    case "toolset": {
      const fields: string[] = [];
      if (!strings(value["expandedNodeIds"])) fields.push("expandedNodeIds");
      if (!strings(value["searchTerms"])) fields.push("searchTerms");
      if (!oneOf(value["detailTab"], ["description", "traits", "binding"] as const)) fields.push("detailTab");
      if (!finiteNumber(value["treeScrollPx"])) fields.push("treeScrollPx");
      if (!finiteNumber(value["detailScrollPx"])) fields.push("detailScrollPx");
      if (value["selectedNodeId"] !== undefined && typeof value["selectedNodeId"] !== "string") fields.push("selectedNodeId");
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    case "storage": {
      const fields: string[] = [];
      if (!oneOf(value["section"], ["usage", "archive", "backup", "restore", "index"] as const)) fields.push("section");
      if (!finiteNumber(value["scrollPx"])) fields.push("scrollPx");
      for (const optional of ["selectedArchiveId", "selectedBackupId"]) {
        if (value[optional] !== undefined && typeof value[optional] !== "string") fields.push(optional);
      }
      const pending = value["pendingAction"];
      if (pending !== undefined) {
        // A pending action carries the identity it is reconciled by, so half of it is unusable:
        // the restore rule is to refuse it rather than show an action with no way to settle.
        if (!isRecord(pending)
          || !oneOf(pending["kind"], ["archive", "restore_archive", "backup", "restore_backup", "rebuild_index"] as const)
          || typeof pending["requestId"] !== "string") fields.push("pendingAction");
      }
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    case "editor": {
      const fields: string[] = [];
      const target = value["target"];
      if (!isRecord(target)) fields.push("target");
      else {
        // Each arm names the identity it needs; a target that validates as a shape but cannot
        // address an object would restore an editor with nothing to edit.
        switch (target["kind"]) {
          case "about_me": case "whither": break;
          case "memory":
            if (typeof target["documentId"] !== "string") fields.push("target.documentId");
            break;
          case "probe":
            if (typeof target["probeId"] !== "string" || typeof target["revision"] !== "string") fields.push("target.probeId");
            break;
          case "file":
            if (typeof target["hostId"] !== "string" || typeof target["path"] !== "string") fields.push("target.path");
            break;
          default: fields.push("target.kind");
        }
      }
      if (!oneOf(value["mode"], ["edit", "preview", "diff"] as const)) fields.push("mode");
      if (!finiteNumber(value["scrollTopPx"])) fields.push("scrollTopPx");
      const cursor = value["cursor"];
      if (cursor !== undefined && !(isRecord(cursor) && finiteNumber(cursor["line"]) && finiteNumber(cursor["column"]))) fields.push("cursor");
      const selection = value["selection"];
      if (selection !== undefined && !(isRecord(selection) && finiteNumber(selection["from"]) && finiteNumber(selection["to"]))) fields.push("selection");
      for (const optional of ["diffBase", "draftRef"]) {
        if (value[optional] !== undefined && typeof value[optional] !== "string") fields.push(optional);
      }
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    case "execution": {
      const fields: string[] = [];
      const zoom = value["zoom"];
      if (!isRecord(zoom)) fields.push("zoom");
      else {
        if (!oneOf(zoom["unit"], ["day", "hour", "minute"] as const)) fields.push("zoom.unit");
        if (typeof zoom["anchor"] !== "string") fields.push("zoom.anchor");
      }
      const scroll = value["scroll"];
      if (!isRecord(scroll) || !finiteNumber(scroll["leftMs"]) || !finiteNumber(scroll["topPx"])) fields.push("scroll");
      if (!strings(value["expandedExecutionIds"])) fields.push("expandedExecutionIds");
      if (!oneOf(value["laneOrder"], ["start", "depth"] as const)) fields.push("laneOrder");
      const filters = value["filters"];
      if (!isRecord(filters) || !strings(filters["kinds"]) || typeof filters["onlyUnsettled"] !== "boolean") fields.push("filters");
      if (typeof value["textFallback"] !== "boolean") fields.push("textFallback");
      if (value["selectedMarkId"] !== undefined && typeof value["selectedMarkId"] !== "string") fields.push("selectedMarkId");
      return fields.length === 0
        ? { kind: "valid", state: value as unknown as DeclaredViewState[K] }
        : invalid(...fields);
    }
    default:
      return invalid("viewState");
  }
}

/**
 * Whether a view kind declares a state at all.
 *
 * The remaining kinds — `home`, `run`, `fork`, `search`, `configuration`, `presentation` — either
 * carry no reading state of their own (`search` is a session, `configuration` a document, both
 * published beside the projection) or keep theirs in the projection rather than the snapshot.
 * `execution` is not a `ViewKind`: the inspector is a surface over one, and its state belongs to
 * the run view that hosts it, which is why the caller passes it explicitly.
 */
export function declaresViewState(kind: string): kind is StatefulViewKind {
  return (STATEFUL_VIEW_KINDS as readonly string[]).includes(kind);
}
