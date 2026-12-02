# Run Workspace

> - **Document scope** — Defines the run/fork workspace: its session surface, main display, controls and usage; the trajectory opens from here as a modal and is owned by [execution-inspector](execution-inspector.md). Transport and application layout belong to their own documents.
> - **Workspace, not a transcript** — The view composes a session surface and a main display; it is not a scrolling log with controls attached.
> - **Trajectory is a modal** — Recursive structure is inspected on demand through the inspector, not rendered inline as the page body.
> - **Observer independence** — Losing a viewer changes connection state, not execution state.
> - **Observation contract** — Main, child and Fork executions share observation facts, with independently checked control access.

Terminology follows [concepts](../../concepts.md). Run Workspace is a Workspace View inside App Workspace. It attaches to one execution source supplied by Run Executable rather than owning a host or representing the entire application. Its view can present task-bearing progress or user-led Fork conversation without creating a Chat execution concept. Web and desktop use the same view logic.

## Composition

```text
Run or Fork tab
└─ Run Workspace
   ├─ Execution context
   ├─ Session surface
   ├─ Main display
   ├─ Controls
   └─ Usage Meter
```

The tab contains the whole Run Workspace. Its execution context shows the goal when present, execution state, the observed execution, and the navigation for child executions and checkpoints of this Run or Fork. Its session surface shows turns, input and queued follow-up; its main display shows progress or the current artifact. The surface and display are peers: a report does not replace the conversation that led to it. Usage Meter and Stop, Resume and Fork controls belong to this tab, not to a window-level footer.

Selecting a child in the execution context changes what this view observes; it does not open another tab or retarget another view. Child and checkpoint selections, reading position and draft references are per-view. Display selection and control authority are distinct as described in [View derivation and rendering](#view-derivation-and-rendering). With a Run and Memory side by side, only the Run tab offers Run controls.

The tab opens the [trajectory inspector](#trajectory-modal) as a modal on demand. It does not replace the session or main display and is not an inline region of the tab.

## Attachment and data link

Discovery, authentication, HTTP routes, `ClientFrame`, `ServerFrame` and connection states have one owner: [host-connection-protocol](../host-connection-protocol.md); what an attachment names, what its snapshot enumerates and what its cursor binds belong to [run-observation-attachment](../run-observation-attachment.md). The host serves built Web assets; desktop uses packaged assets. Neither needs SvelteKit, SSR or a production frontend daemon. shadcn-svelte interaction primitives remain upstream dependencies rather than hand-written replacements.

```text
ServerFrame → ObservationSocket → ProjectionStore → deriveViewModel → Component
```

The data link owns transport, projection and cursors. Rendering is a function of its derived view model. A renderer opening a socket, reading a host record or advancing a cursor crosses the interface. App composition keys data links by enrolled host and run; per-view selection is separate so two views of one run do not share mutable reading position.

```typescript
interface ExecutionRow {
  id: string;
  role: "main" | "child" | "fork";
  parentId?: string;
  generation: string;
  state: ExecutionState;
  revision: number;
  /** When the host accepted the execution; what an unnamed session is sorted and shown by. */
  startedAt?: string;
  /** The task the execution opened with, shown beside the start for an unnamed session. */
  firstTaskSummary?: string;
  /** Absent on rows recorded before Fork direction was recorded; reads as unknown. */
  direction?: "retain_task" | "release_task";
}
interface CheckpointRow {
  id: string;
  executionId: string;
  resumable: boolean;
  positionRef: string;
}
interface NativeEntryRow {
  entryRef: string;
  sessionId: string;
  parentEntryRef?: string;
  position: number;
  kind: "message" | "tool_call" | "tool_result" | "control";
}
interface ObservationSocket {
  connect(origin: string, token: string): void;
  attach(runId: string, cursor?: string): void;
  detach(runId: string): void;
  select(runId: string, executionId: string, presentationInterest: boolean): void;
  close(): void;
  frames(): AsyncIterable<ServerFrame>;
}
interface ProjectionState {
  connection: "connecting" | "live" | "reconnecting" | "offline";
  runId?: string;
  cursor?: string;
  executions: ReadonlyMap<string, ExecutionRow>;
  checkpoints: ReadonlyMap<string, CheckpointRow>;
  entries: ReadonlyMap<string, NativeEntryRow>;
  deltas: ReadonlyMap<string, string>;
  confirmedRevision: number;
}
type ProjectionOutcome =
  | { kind: "applied"; advanced: boolean }
  | { kind: "reset_required" }
  | { kind: "ignored"; reason: "stale_revision" | "unknown_run" };
interface ProjectionStore {
  apply(frame: ServerFrame): ProjectionOutcome;
  state(): ProjectionState;
  subscribe(listener: (state: ProjectionState) => void): () => void;
}
```

`apply` covers well-formed ServerFrame values without throwing; unapplied frames return a reason. The client transport's `connection` frame enters through this same interface, preserving the existing single-entry state model and replayability.

## View derivation and rendering

```typescript
interface SessionTurn {
  entryRef: string;
  role: "user" | "assistant" | "tool";
  label: string;
  body: string;
  streaming: boolean;
  reasoning?: { text: string; redacted: boolean; streaming: boolean };
}
interface MainDisplay {
  kind: "progress" | "report" | "document" | "result" | "empty";
  recordRef?: string;
  revision?: string;
  title?: string;
}
type NewRunReadiness =
  | { kind: "ready"; host: string; profile: ResolvedProfile;
      aboutMe: string; whither: string }
  | { kind: "no_selection"; next: string }
  | { kind: "broken_selection"; selectedId: string; next: string }
  | { kind: "unavailable"; reason: string; next: string };
interface ResolvedProfile { id: string; provider: string; model: string }
interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  unavailable?: { code: string; message: string };
  executions: { id: string; role: "main" | "child" | "fork"; state: ExecutionState;
    selected: boolean; stateToken: string; stateLabel: string; stateShape: string }[];
  session: SessionTurn[];
  mainDisplay: MainDisplay;
  trajectoryAvailable: boolean;
  trajectory: TrajectoryRow[];
  timeline?: TimelineWindow;
  checkpoints: { id: string; executionId: string; resumable: boolean }[];
  resumeChoices: { id: string; executionId: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean; wake: boolean };
  pending: { hostId: string; requestId: string; executionId: string; answer: string; answered: boolean }[];
  refusedRequest?: { requestId: string; code: string; message: string };
  layout: LayoutViewModel;
  commands: ShellCommand[];
  activeView?: ViewViewModel;
  sidebar: WorkspaceSidebarProps;
  input: { available: boolean; effect: "queue" | "activate"; reason?: string };
  newRun: NewRunReadiness;
  usage: {
    observed: Record<"inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens",
      { kind: "known"; value: number } | { kind: "unknown"; reason: string }>;
    estimated: { currency: string; amount: number; profileId: string }[];
    billed: { currency: string; amount: number }[];
    unavailableReason?: string;
  };
  simulated?: SimulatedSource;
}
interface ShellCommand {
  id: string;
  label: string;
  /** The chord that runs it, when one is declared; a palette-only entry has none. */
  shortcut?: string;
  enabled: boolean;
}
interface ViewInputs {
  bodies: ReadonlyMap<string, string>;
  unreadable: ReadonlySet<string>;
  selectedExecutionId: string | undefined;
  heldExecutionId: string | undefined;
  workspace: WorkspaceSnapshot | undefined;
  executions: readonly ListedExecution[] | undefined;
  sessionQueries: SessionQueryStates;
  sessionList: "default" | "archived";
  newRun: NewRunReadiness;
  hostId: string;
  simulated: SimulatedSource | undefined;
  pending: { hostId: string; requestId: string; executionId: string; answer: string; answered: boolean }[];
  overlay: "trajectory" | "palette" | undefined;
  usage: readonly UsageReading[];
}
function deriveViewModel(state: ProjectionState, inputs: ViewInputs): WorkspaceViewModel;
```

Every input is required. A caller that omitted one would get a view model that silently dropped it — a body that reads as unread, a pending action that reads as finished — and nothing would report the omission; requiring the field makes the omission a compile error at the one place that derives. A field whose value may legitimately be absent is typed `| undefined` and must still be passed, so "required" is about the caller naming the input, not about the value being present. `checkpoints` carries the owning execution so resume and fork can be gated on a checkpoint belonging to the held execution rather than on any resumable one.

`sidebar` and `executions` are not declared here. Both name the session list rather than anything this view derives: `sidebar` is [app-workspace §Workspace sidebar](../app-workspace.md#workspace-sidebar)'s `WorkspaceSidebarProps`, and `executions` is its `ListedExecution` list, so there is one row shape for ordering, grouping and display instead of a second, narrower one that would drop the fields those acts need.

`selectedExecutionId` and `heldExecutionId` are separate because the display and a control read different things. The display shows what the reader is observing, so a reader that stops observing shows the run's default execution again; a control acts on what the connection holds, which [run-observation-attachment](../run-observation-attachment.md#interest-and-detachment) keeps across that withdrawal. Deriving `controls` from the reading selection would offer a stop for one execution and submit it against another.

Each Run tab names its intended control target separately from its reading selection. Tabs observing the same Run share the connection's one held execution. To change the held execution, the reader explicitly chooses **Use Controls for This Execution**; the composition root sends `select` through that connection. This changes the held selection, not the operator's authority. Focusing a tab or browsing children, checkpoints or timeline marks changes neither the held execution nor any tab's control target.

A tab enables Stop, Resume or Fork only when its named target matches the held execution and the operator is authorized for that action. If the held selection changes or the host rejects it, disable affected controls rather than retargeting them. The action uses the target and revision shown by the originating tab; if either has changed before dispatch, require the reader to act again on the updated state.

`commands` is the one list of shortcuts [app-design-system](../app-design-system.md#keyboard) declares, derived rather than written into the shell: the shell dispatches through it and the command palette renders it, so a shortcut cannot be handled without being discoverable or listed without being handled. `enabled` reports whether the command can act on the current arrangement — the commands that act on the focused region need a view there, the region commands need two regions, and dismissing needs something to dismiss, which is an open overlay or a stated selection the reader can clear — so the palette never offers an action that would silently do nothing, and never withholds one the key would perform. The palette performs nothing of its own: selecting an entry runs the same command the key runs.

Derivation is pure and synchronous: equal state yields equal output, without I/O or reading a clock. Session turns order by recorded position and stable entry identity. Child executions do not appear as turns. The execution context and the trajectory modal read the same authorized child execution facts, not separate projections.

`reasoning` carries the model's own deliberation for a turn that has one. It is read from the same message content the body is read from — a reasoning block is a sibling of the text block inside one assistant message, not a separate entry — so it inherits that entry's authorization, position and retention: a reader who may not read the message does not receive its reasoning either. It is absent when the message carries none, which is not the same as a message whose reasoning is empty.

`redacted` says the provider withheld the text and left an opaque signature in its place. The view reports that reasoning occurred and was withheld; it never renders the signature as if it were the deliberation, because a string intended to be passed back to a provider is not a sentence for a reader.

Turn reasoning is shown collapsed and is expanded by the reader, so a long deliberation does not push the answer off the surface. `streaming` on the reasoning block is separate from the turn's: a turn can be settled while a reasoning block is still arriving only if the provider emitted the answer first, and reporting one flag for both would claim the wrong one is still moving.

`mainDisplay` names what the workspace is showing, not how it is rendered. A report is a `report` display with its record reference and revision; a run still working is a `progress` display. The view does not inline the trajectory as a fallback when the main display is empty — an empty display is `empty`, and structure stays in the modal.

`trajectoryAvailable` reports whether the inspector can be opened for the selected execution. It is false when the selected execution has no recorded structure yet, so the control is disabled rather than opening an empty modal.

`app/link/` owns network, projection and view derivation; `app/render/` owns styling and event forwarding and imports only the view-model interface/derivation from the data link. The link does not import rendering. App/local-layout reducers remain in `app/workspace/`; composition in `app/` translates intents. Shared mutable state or internal cross-imports are forbidden. A need for additional content changes the declared view model or query seam, not a component-side fetch.

Per-view editing state follows the same rule without joining the projection. A search session and a configuration session each publish their own cell beside the derived view model, addressed by view identity, because their values are not projection facts: a query's page cursor, a configuration draft and the revision a save expected all describe what one view is doing, and the projection holds what a run recorded. A component reads the cell and emits intents; the composition root owns the session, its transport and its drafts, and drops the session when its view closes so a closed tab cannot retain text nobody can see.

Projection has one entry point and one client implementation. ObservationSocket does not duplicate state queries already answered by ProjectionStore. History/record bodies use QueryCache keyed by `(hostId, recordRef, revision, authorizationRevision)` so equal references on different hosts or under revoked authority cannot collide. Superseding revisions invalidate their cache entries; authorization reset clears affected content. A dataset replacement is a third case: when a reset or load gives the run a new identity, the bodies read under the previous dataset are dropped before the client reattaches, because a reference from the replaced run does not name content in the new one. The cache stores requested bodies, not another execution projection. The host publishes facts rather than copying client projection logic.

## Trajectory modal

The modal hosts [execution-inspector](execution-inspector.md) unchanged: the inspector owns lanes, marks, geometry, virtualization, hit testing and selection, and the modal owns only its placement and dismissal.

Opening the modal does not change the selected execution, does not detach the data link and does not pause streaming in the session surface. Closing it returns focus to the control that opened it. A selection made inside the modal is retained when it is reopened for the same execution, because the selection belongs to the inspector's view state rather than to the modal's lifetime.

The modal is a reading surface. It offers no control action; stop, resume and fork remain in the workspace controls, so a user cannot stop an execution from inside an inspection overlay by mistake.

## Controls and view forms

The view shows execution state separately from connecting/live/reconnecting/offline. Offline views display last-confirmed position and disable mutations without claiming the execution stopped. A control is visibly pending until durable acceptance; after network loss it reconciles by the `(hostId, requestId)` pair, because an id alone names a request only within the host that issued it. `controls` only reports availability and never constructs action payloads.

Stop, resume and Fork use [run-lifecycle](../run-lifecycle.md) with the revision of the execution the control acts on — the held one, not the one the display happens to show. Resume requires checkpoint selection and an explanation of external-effect/current-Memory implications. Child views show messages, tool progress, usage and errors; control availability reflects caller-owned authority. Detach, close tab, move view and close application send no stop action.

A starting-point inquiry Fork opens as a `fork` page with conversational presentation. It keeps source provenance and normal tools/recursive observation, but does not display the source task as its active assignment. Subsequent user messages follow explicit input submission; automatic source-goal continuation is absent. A task-bearing Fork retains task presentation. Switching the reading form does not alter a running task; task release is part of the explicit fork action.

Input distinguishes queued follow-up from an immediately accepted turn. Scrolling upward preserves reading position during streaming; returning to live output is an explicit action. Draft input is local recoverable state, never a queued host message until submission. Report results open through the shared page intent; their rendering/controls follow [presentation-harness](../presentation-harness.md).

## Usage Meter

Every provider response is accounted by execution/session/attempt identity. Root totals include descendants without counting the same calls again as parent usage. Missing usage is unknown, not zero. Failed/cancelled attempts retain usage when reported. Estimated cost records its price configuration and groups by currency without implicit conversion. Provider cached-token semantics become disjoint cost categories before multiplication, retaining raw usage. Actual billing requires independent provider evidence; absent evidence means unavailable billing, not an estimate copied into that field.

## Other application views

These views are reachable from here but are not stored inside this execution projection.

| View | Owner |
| --- | --- |
| Configuration | [app-configuration](app-configuration.md) |
| CLI browsing | [toolset-browser](toolset-browser.md) |
| First-run and contextual guidance | [user-guide](../user-guide.md) |

Global tabs and tiling follow App Workspace rather than a mandatory fixed run layout.

## Observable behavior

Recorded frames reproduce the same view model, including client-originated connection frames. Browser and Electron checks cover independent duplicate views, separate connection/execution states, pending-control reconciliation and source-independent Forks; checkpoint warnings and close-without-stop are contract, and no check exercises either yet. Real SDK/extension construction follows [pi-integration](../pi-integration.md); model-response replacement does not replace real sessions, records or observation transport.
