# Execution Inspector

> - **Document scope** — Defines how a reader inspects execution structure and progress over time; view identity, tab placement and restoration belong to [app-workspace](../app-workspace.md), and state transitions belong to [run-lifecycle](../run-lifecycle.md).
> - **Structure comes from records** — Lanes and marks are derived from recorded execution relations and native entries; the inspector never draws a call that was not recorded.
> - **One deep module** — A small interface accepts a data source, a viewport and a selection; layout, virtualization and hit testing stay inside.
> - **Absence is not zero** — A missing instant or an unrecorded boundary renders as unknown, never as an instant at the window edge.

Terminology follows [concepts.md §Trajectory, §Trajectory Timeline, §RLM Invocation and §Checkpoint](../../concepts.md). The inspector renders **Trajectory Timeline** inside a Run Workspace page; the concept is owned by [concepts](../../concepts.md), and this document owns only its rendering contract — geometry, virtualization, hit testing and selection. It is a reading surface over records owned by [storage](../storage.md) and [rlm-runtime](../rlm-runtime.md); it does not own execution state, and it does not start, stop or steer anything.

## Page contract

The inspector is the `run` and `fork` view kind. The interface below is the `viewState` payload of [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface ExecutionInspectorViewState {
  zoom: { unit: "day" | "hour" | "minute" };
  scroll: { leftMs: number; topPx: number };
  selectedMarkId?: string;
  expandedExecutionIds: string[];
  laneOrder: "start" | "depth";
  filters: { kinds: TimelineMarkKind[]; onlyUnsettled: boolean };
  textFallback: boolean;
}
```

`scroll.leftMs` records the viewport's left edge for restoration; it is not the zoom focus. Restoring a page restores this state and re-reads records; it never replays a control action.

## Timeline model

A lane is one execution; a mark is one recorded event on that lane. Child and fork lanes nest under their recorded parent relation rather than forming a second list.

```typescript
type TimelineMarkKind = "message" | "tool_call" | "tool_result"
  | "probe_published" | "checkpoint" | "invocation_start"
  | "invocation_end" | "control";

type TimelineMarkState = "pending" | "running" | "waiting" | "limited"
  | "settled" | "failed" | "cancelled";

interface TimelineMark {
  markId: string;
  executionId: string;
  kind: TimelineMarkKind;
  at?: string;
  interval?: { start?: string; end?: string };
  state: TimelineMarkState;
  label: string;
  recordRef?: string;
}

interface TimelineLane {
  executionId: string;
  role: "main" | "child" | "fork";
  parentExecutionId?: string;
  depth: number;
  state: TimelineMarkState;
  startAt?: string;
  endAt?: string;
  marks: TimelineMark[];
}
```

`markId` is stable across reads: it is derived from the record identity that produced the mark, so a re-read of the same window yields the same identifiers and a selection survives refresh. `at` is absent when the record carries no instant; the mark is then placed in an explicit unknown-time gutter rather than at the window start. An interval with one missing endpoint renders open-ended in that direction.

`waiting` and `limited` are readable states, not decoration. A waiting lane shows why it waits and for how long; a limited lane shows the unresolved work that the limit left behind. Neither is rendered as success, and neither is hidden while the rest of the timeline advances.

## Visual form

The timeline presents recursive structure and temporal order on one surface. They are not two switchable modes, and not a tree beside a separate transcript.

```text
time ──────────────────────────────────────────▶
main      ●──────●──────────●────────────●
child-a            ●────●
child-b            ●──────────────●
child-a/grandchild        ●──●
unknown-time gutter  ○  ○
```

The horizontal axis is time and the vertical axis is execution lanes. One lane is one execution; child and fork lanes nest under their recorded parent relation rather than forming a second list. Reading down one lane yields that execution's records in time order; reading across lanes yields the recursive structure. Nesting expresses recursion and mark order expresses time; neither substitutes for the other and neither may be dropped.

A band represents an execution interval and a point represents one recorded event: a message, a tool call or result, a checkpoint, a Probe publication, an invocation start or end, a control action. Parallel executions appear side by side over the same time span. Waiting appears as a gap inside the band annotated with its reason and elapsed duration. Failure and cancellation end the band in a terminated form and are never drawn as a normal completion.

Zoom moves from "what happened today" down to a single invocation. Zooming keeps the instant the reader is attending to fixed rather than anchoring on the window edge. Selecting a mark opens its detail; body text is not packed into the graphic.

A mark with no recorded instant is placed in a separate unknown-time gutter, not at the window start.

The linear text pass is not a second view but another presentation of the same layout result: it lists marks in time order with lane label, state and kind, and exposes the same selection and activation behaviour. Both presentations must agree on order and identity, so they read one layout result rather than deriving it twice.

## Module depth

The timeline is implemented in this project; it does not wrap a tree or chart library, and it does not expose drawing detail to callers.

The public surface carries four things: execution data, a viewport, a selection and an operation intent. A caller supplies a data source and a viewport, reads the current frame, asks what a coordinate hit, subscribes to frame changes, and forwards selection and activation intents. The interface has no layout options, no lane geometry, no render callback and no zoom-policy parameter.

Layout, incremental update, virtualization, zoom conversion, hit testing, keyboard navigation and text fallback stay inside. Depth comes from a small interface carrying rich behaviour, not from complicated code: a caller gets correct results without knowing how lanes are arranged, how the visible region is clipped or how marks are merged.

Layout is a pure function: given a window, a viewport and a lane order it returns the same result, reading no clock and performing no I/O. Virtualization is an internal implementation detail; only lanes and marks intersecting the viewport are materialized, while the total extent is reported so the scrollbar stays stable as content pages in.

The data source is a seam: one read is bounded, and reaching the bound reports truncation and a continuation position, so the interface shows truncation instead of presenting a partial window as complete. Authorization completes before the data source returns; the module never receives a mark it must first hide.

A failed read does not clear the previous frame, truncation is not presented as complete, and unknown time does not land at the window start. These three are the module's own responsibility, not something a caller repairs.

## Cross-location

The timeline, the linear text pass and a Probe's source all point at the same records, and a selection in any one locates the other two.

A mark opens its corresponding text position and the source that produced it; a text position returns to its place on the timeline; a Probe returns to the execution that published it and the position of that invocation.

Locating is navigation, not re-execution: jumping to a position does not replay the action at that position and does not change execution state.

## Data source

The module reads through one seam. Everything else is internal.

```typescript
interface TimelineWindowQuery {
  rootRunId: string;
  from: string;
  to: string;
  kinds: TimelineMarkKind[];
  maxMarks: number;
}

interface TimelineWindow {
  lanes: TimelineLane[];
  truncated: boolean;
  continuation?: string;
}

interface TimelineSource {
  readWindow(query: TimelineWindowQuery): Promise<TimelineWindow>;
}
```

`maxMarks` bounds one read. When the bound is reached the window reports `truncated` and a `continuation`; the inspector shows the truncation instead of silently presenting a partial window as complete. Authorization is applied by the source before marks are returned, so the inspector never receives a mark it must hide.

## Module interface

```typescript
interface ExecutionTimeline {
  setSource(source: TimelineSource): void;
  setViewport(viewport: TimelineViewport): void;
  setSelection(selection: TimelineSelection | null): void;
  frame(): TimelineFrame;
  hitTest(point: TimelinePoint): TimelineHit | null;
  subscribe(listener: (frame: TimelineFrame) => void): () => void;
}
```

The interface carries no layout options, no lane geometry and no rendering callbacks. `frame()` returns the materialized rows for the current viewport; `hitTest` maps a point to a mark, lane or empty region. Layout is a pure function of window, viewport and lane order:

```typescript
function layoutTimeline(input: TimelineLayoutInput): TimelineLayoutResult;
```

`layoutTimeline` reads no clock, performs no I/O and returns equal results for equal input. Virtualization is internal: only lanes and marks intersecting the viewport are materialized, and the result reports the total extent so scrollbars remain stable while content is paged in.

## Interaction

Zoom changes `unit` and updates `leftMs` to keep the focus instant at the same horizontal position. Pointer zoom uses the instant under the pointer on the time axis; otherwise use the selected visible mark's recorded instant, or the viewport center when no such instant exists. Scroll changes reading position without changing selection.

Selection is a single mark or lane. Keyboard navigation moves between marks in time order within a lane, moves between lanes with the vertical keys, opens the selected record with the activation key and clears selection with the cancel key. Pointer and keyboard produce the same selection. A filter, collapsed lane or incomplete window can hide the selection without invalidating it; indicate that it is outside the visible set and retain its identity. If the record is confirmed absent, clear the selection. If access is revoked, clear the selection and its detail and discard any frame that still exposes it.

Continuing a truncated window adds authorized records to that window without jumping the viewport or changing selection. A lookup from text or Probe evidence loads the target window and reveals the stable mark, explaining if a filter must be cleared. An unavailable target reports its state rather than jumping to a nearby event.

Opening a mark's record is an intent forwarded to the page layer, not a navigation the inspector performs itself. The inspector does not open sockets, fetch records or advance any cursor.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| No executions in the window | Empty state naming the window range, with a control to widen it |
| Executions present, no marks in range | Lanes drawn with an explicit "no recorded activity in this range" band |
| Read failed | Error state retaining the previous frame, with a retry that re-reads the same window |
| Read truncated | Visible truncation notice and a control to continue from `continuation` |
| Mark without an instant | Placed in the unknown-time gutter, labelled as unrecorded time |
| Execution waiting | Lane shows the wait reason and elapsed duration |
| Execution limited | Lane shows unresolved work and the limit that stopped it |

A failed read retains the last good frame only while that frame remains authorized. A truncated window is not presented as the whole range.

## Text fallback

The inspector renders a linear text representation when `textFallback` is set or when graphical rendering is unavailable. It lists marks in time order with lane label, state, kind and label, and it exposes the same selection and activation behaviour. The fallback is a rendering of the same layout result, not a second derivation, so both presentations agree on order and identity.

## Debug boundary

The inspector keeps the recorded positions that observable execution facts and breakpoint semantics require: every mark carries a stable `markId`, an execution identity and, when recorded, an instant and an interval. A position addressed by these is durable, so a later debugging surface can refer to it without redefining the record model.

```typescript
interface DebugPosition {
  markId: string;
  executionId: string;
  at?: string;
  recordRef?: string;
}
```

The boundary does not include interactive stepping, variable inspection or call-stack browsing. Those are absent rather than stubbed: the interface offers no entry for them and no placeholder implies they are coming. Keeping the position model is not availability of a debugger.

## Verification

Verification uses recorded windows rather than live execution. A recorded window replayed through `layoutTimeline` twice yields equal results; the same window with a different viewport yields the same mark identities. A window containing a mark without an instant places it in the gutter and never at the range start. A truncated window reports truncation and a continuation. Keyboard and pointer selection produce the same `TimelineSelection`. The text fallback and the graphical frame list the same marks in the same order. No verification step requires a running Agent.
