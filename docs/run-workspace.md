# Run Workspace

> - **Document scope** — Defines browser attachment, observation, controls, configuration and usage display; generated reports belong to [presentation-harness](presentation-harness.md).
> - **Observer independence** — Losing a viewer changes connection state, not execution state.
> - **Observation contract** — Main, child and Fork executions use the same observation contract, with independently checked control access.

Terminology follows [concepts.md §Run Workspace](../concepts.md). The host serves built assets, JSON HTTP control operations and WebSocket observation. It does not require SvelteKit, SSR or a separate frontend daemon. shadcn-svelte component source is application-owned; its interaction primitives remain upstream dependencies rather than hand-written replacements.

## Host endpoint and authentication

The host binds `127.0.0.1` starting at the configured port, default `4511`. On `EADDRINUSE` it tries the next integer port: `4511`, `4512`, `4513`, continuing until a bind succeeds or the valid TCP port range is exhausted. Other bind errors fail startup instead of being hidden by port switching. After binding, it prints the actual address and writes its PID, instance identity and actual origin to the private runtime directory in [storage](storage.md). Authentication and WebSocket URLs use that actual origin, not an assumed `4511`. CLI clients read that endpoint and authenticate with a host-only local credential. An unavailable endpoint triggers lock/liveness reconciliation before startup, not blind creation of another host.

Run Executable obtains a single-use pairing token from the host and supplies the workspace link `/#pair=token` at its actual origin. The browser removes the fragment immediately and exchanges it at `POST /auth/exchange` for a browser-session bearer token stored in origin-scoped `sessionStorage`. HTTP requests send it in Authorization; it is never an automatically attached loopback cookie, because cookies do not isolate different local ports. Tokens are not query parameters or access-log fields. The exchange consumes the pairing token atomically. Logout clears browser storage and revokes the session; host restart requires reauthentication. The local endpoint is not a remotely exposed HTTP deployment.

Mutating HTTP operations require matching Origin and a valid bearer token. WebSocket upgrades check Origin, then accept only an authentication frame until session validation succeeds; attach checks requested run access. Host validation rejects non-loopback hostnames to resist DNS rebinding. Agent tool/description payloads exclude pairing and session credentials; untrusted computation cannot read the host's credential resources.

## HTTP Interface

```text
POST   /api/requests                Durable control request
GET    /api/requests/:id            Request reconciliation
GET    /api/executions/:id/history  Native history page
GET    /api/configuration           Configuration revisions
GET    /api/toolset                 Authorized CLI catalog and bindings
PUT    /api/configuration           Revision-checked update
PUT    /api/policies/:id            Explicit resource grant update
GET    /api/records/:id             Authorized revision read
POST   /api/presentation-actions    Presentation interaction
POST   /api/orchestration           Schedule prompt delivery
DELETE /api/orchestration/:id       Cancel pending delivery
POST   /auth/logout                 Revoke browser session
```

JSON failures contain `code`, safe `message` and optional request ID. HTTP uses 400 for malformed input, 401 for missing authentication, 404 for unavailable or inaccessible resources, 409 for revision conflicts and 503 for an unavailable execution host. Accepted asynchronous controls return 202 with a request ID; final state is obtained by observation or request lookup.

History requests carry session identity, optional native entry cursor, and positive page size. Reads preserve tree relations and return an opaque continuation cursor. A page-size cap is deployment configuration, not permission to bypass source access. Record reads require a concrete revision and resolve the reference format in [storage](storage.md).

## WebSocket attachment

The browser connects to `/api/observe`. JSON frames follow this transport contract:

```typescript
interface WorkspaceSnapshot {
  executions: { id: string; role: "main" | "child" | "fork";
    parentId?: string; generation: string; state: ExecutionState;
    revision: number; stopReason?: string; activeEntryRefs: string[] }[];
  checkpoints: { id: string; executionId: string;
    resumable: boolean; positionRef: string }[];
  presentationRefs: string[];
}
interface WorkspaceEvent {
  kind: "execution" | "checkpoint" | "native_entry" | "invocation"
    | "presentation" | "usage";
  executionId: string;
  revision: number;
  recordRef: string;
}
type ClientFrame =
  | { type: "authenticate"; token: string }
  | { type: "attach"; requestId: string; runId: string; cursor?: string }
  | { type: "detach"; runId: string }
  | { type: "select"; runId: string; executionId: string;
      presentationInterest: boolean };
type ServerFrame =
  | { type: "authenticated"; principalId: string }
  | { type: "snapshot"; runId: string; cursor: string; state: WorkspaceSnapshot }
  | { type: "event"; runId: string; cursor: string; event: WorkspaceEvent }
  | { type: "delta"; executionId: string; streamId: string; text: string }
  | { type: "caught_up"; runId: string; cursor: string }
  | { type: "reset_required"; runId: string }
  | { type: "error"; requestId?: string; code: string; message: string };
```

A connection must authenticate within the configured heartbeat interval. Authentication failure closes the connection without accepting run IDs; session revocation closes associated connections. Token-bearing frames are excluded from logs. Every reconnect authenticates again before replay.

Snapshot state contains authorized execution rows, checkpoint summaries, active native entry references and presentation references. Events contain the same durable projection with changed identities and revisions. A child is identified by its execution ID and parent relation, not a second ad hoc child-output channel. Text deltas are transient and never advance the durable cursor.

Attach atomically captures a database high-water position and installs a live observation buffer. Without a cursor the host sends the authorized snapshot at that position. With a valid cursor it replays later authorized events through that position. It then drains buffered newer events in order and emits `caught_up`. No event can fall between snapshot/replay and subscription. Cursors follow [storage §Events and native history](storage.md#events-and-native-history).

Missing, expired or authorization-mismatched cursors yield `reset_required`; the browser discards its durable projection and reattaches without a cursor. Unfinished token streams are replaced from current native history/state after reconnect rather than concatenated with old deltas. An overflowing configured connection queue disconnects the viewer for durable catch-up; it does not pause the Agent. Heartbeat failure closes the link, with reconnect delay and heartbeat intervals taken from connection configuration.

## Client data link and rendering

The browser client separates a data link from a render layer. The data link owns transport, projection and cursor state; the render layer is a pure function of a derived view model. A component that opens a socket, fetches a record or advances a cursor is a defect, because the same projection must be reproducible from a recorded frame sequence.

```text
ServerFrame ──→ ObservationSocket ──→ ProjectionStore ──→ deriveViewModel ──→ Component
                      │                     │                    │
                   reconnect            cursor and gap      pure derivation
```

```typescript
interface ExecutionRow {
  id: string;
  role: "main" | "child" | "fork";
  parentId?: string;
  generation: string;
  state: ExecutionState;
  revision: number;
  stopReason?: string;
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

`apply` is total over `ServerFrame` and does not throw on a well-formed frame; a frame that cannot be applied returns `ignored` with a reason. `reset_required` clears the durable projection and reattaches without a cursor; it does not change the connection state to `offline`. A `delta` frame updates `deltas` without advancing `cursor` or `confirmedRevision`.

The view model is derived on read, never stored:

```typescript
interface TrajectoryRow {
  entryRef: string;
  kind: "message" | "tool_call" | "tool_result" | "control";
  depth: number;
  label: string;
  body: string;
  streaming: boolean;
}
interface WorkspaceViewModel {
  connection: { state: ProjectionState["connection"]; lastConfirmedRevision: number };
  executions: { id: string; role: "main" | "child" | "fork"; state: ExecutionState;
    selected: boolean; stopReason?: string }[];
  trajectory: TrajectoryRow[];
  checkpoints: { id: string; resumable: boolean }[];
  controls: { stop: boolean; resume: boolean; fork: boolean };
}
function deriveViewModel(state: ProjectionState): WorkspaceViewModel;
```

`deriveViewModel` is pure and synchronous: the same `ProjectionState` yields the same view model, with no I/O and no clock read. Rows are ordered by native entry position, then stable entry identity. A child execution's rows nest under its parent relation rather than forming a second list.

`controls` reports availability only. Submitting a control sends the action from [run-lifecycle](run-lifecycle.md) and reconciles by request ID; the render layer never constructs an action payload.

The render layer receives a `WorkspaceViewModel` and returns elements. It does not read the projection store, open a socket or call the HTTP interface. A component needing more data than the view model carries is a view-model change, not a component fetch.

The two layers are separate modules with a one-way dependency. `web/link/` owns transport, projection and derivation; `web/render/` owns layout, styling and event forwarding. `web/render/` may import only the view-model types and `deriveViewModel`; `web/link/` does not import `web/render/`. They share no mutable state and call no internal function of the other.

A render component is thin: it contains no projection, reconnection, cursor, ordering or derivation logic. A component file that applies frames, attaches a socket, advances a cursor or fetches a record has crossed the boundary.

The interface between the layers has no redundancy: one fact has one entry point. `ObservationSocket` does not re-expose state that `ProjectionStore` already answers; `QueryCache` does not duplicate entries the projection already holds; one record has one read path. A method added for render-layer convenience is a second path and is rejected. Projection is implemented once, on the client; the host observation endpoint emits frames and does not carry a second copy of the projection logic.

History pages and record bodies are read through a query cache keyed by `(recordRef, revision)`. An entry is discarded when an event supersedes its revision. The cache is not a second projection: it holds only what the view model requested.

## Workspace layout and controls

```text
┌───────────────────────────────────────────────┐
│ Run state · connection · observed usage        │
├────────────────┬──────────────────────────────┤
│ Main / children│ Selected execution trajectory│
│ Forks          │ Messages · tools · sources   │
│ Checkpoints    │ Active work and stop reason  │
├────────────────┴──────────────────────────────┤
│ Result / interactive report / evidence        │
├───────────────────────────────────────────────┤
│ Input · Stop · Resume · Fork · Configuration │
└───────────────────────────────────────────────┘
```

Connection states are `connecting`, `live`, `reconnecting` and `offline`, displayed separately from execution state. Offline projections show their last confirmed position and disable mutating controls; they never imply the execution stopped. Submitting a control displays pending acceptance and reconciles by request ID after network loss instead of creating another action.

Stop, resume and Fork send [run-lifecycle](run-lifecycle.md) actions with the selected execution revision. Resume requires checkpoint selection and displays its external-effect and current-Memory implications. Child observation includes messages, tool progress, usage and errors; control buttons appear only when the authenticated user has the corresponding authority. Detach or closing the tab sends no stop action.

## Toolset browser

The Toolset view shows the classification paths of managed CLIs alongside a selected-node detail panel. It reads `GET /api/toolset`, with catalog nodes, bindings and their configuration revision authorized by the host. [tool-execution §CLI descriptions](tool-execution.md#cli-descriptions) owns this data contract; the browser does not maintain another description copy.

Expanding and selecting a node are read operations. The detail panel presents the CLI's desc, effects, dependencies, availability and Alias prompt preview. Missing dependencies show an unavailable state; an empty authorized catalog shows an empty state, not a fabricated list of Bash commands. A changed revision refreshes the projection; a removed selection clears its details. Keyboard selection and search must reach the same detail state as a pointer click. Descriptions render as text, and browsing never executes commands or grants permissions.

## Configuration Panel

```typescript
interface ConfigurationPayload {
  profiles: { id: string; provider: string; model: string;
    settings: Record<string, unknown>; credentialRef: string }[];
  piSettings: Record<string, unknown>;
  server: { port: number };
  webSearch?: { upstreamConfigurationRef: string };
  toolset: { catalogRef: string; bindingsRef: string; promptTemplatesRef: string };
  prices: { profileId: string; currency: string; inputPerToken: number;
    outputPerToken: number; cacheReadPerToken: number;
    cacheWritePerToken: number }[];
  recursion: { maxDepth: number; maxInvocations: number; maxRunnableChildren: number };
  goal: { roundCeiling: number };
  execution: { cpuCount: number; memoryBytes: number; processCount: number;
    timeoutMs: number; scratchBytes: number; outputBytes: number };
  connection: { heartbeatMs: number; reconnectDelayMs: number;
    frameBytes: number; queuedBytes: number; pageSize: number };
}
```

Model settings and `piSettings` are checked against Pi/provider-supported schemas, not accepted as arbitrary extension code. Integer limits use safe positive integers; `cpuCount` may be a positive finite fraction. Prices are finite nonnegative amounts in the stated currency; an absent profile price leaves cost unknown rather than free. Unknown configuration keys are rejected. Profile IDs are unique and deletions cannot invalidate active calls' pinned revisions.

Configuration is immutable and revisioned. The panel edits Model Profiles, Pi-compatible settings, recursive limits, goal-round ceiling, tool execution/output limits, and connection/page limits. Credential fields store protected credential references, not provider secrets in ordinary configuration responses. Required limits must be positive; no unbounded sentinel is accepted. Initial setup requires the user to supply resource ceilings rather than silently inventing them.

Updates include the expected configuration revision; conflicts return 409. Calls record their resolved revision. Changes apply to subsequent calls and input boundaries; recursive-limit changes follow [rlm-runtime](rlm-runtime.md). Grant changes use the host-user-only policy route with `requestId`, expected policy revision, principal/action grants and inherited policy references from [storage](storage.md). They invalidate affected observations; Agent tools cannot call that route. Settings requiring session reconstruction wait for settled execution, not an unannounced live restart. A port change takes effect at host restart; the running host keeps its published origin. The configured port is an integer in the valid nonzero TCP range. Provider-specific Web Search configuration is edited under its upstream schema and stored as a protected referenced resource, not flattened into the application's model-profile credential fields.

## Browser verification

Playwright verifies detached/reconnected viewing, separate connection/execution states, revision-conflict feedback, pending-control reconciliation, configuration editing and Toolset selection without command execution. Endpoint checks occupy port `4511` and verify incremented startup plus actual-origin discovery. Vitest verifies projection ordering and schema/revision rules independently of the visual components. Real SDK/extension checks follow [pi-integration §Verification seam](pi-integration.md#verification-seam).

## Usage Meter

Each provider response is accounted by execution/session/attempt identity. The root total includes descendants without also adding those same calls again as parent usage. Missing usage is shown as unknown, not zero. Failed or cancelled attempts remain counted when usage was reported. Estimated cost records the price configuration used and groups totals by currency without implicit conversion. Provider-specific cached-token semantics are normalized into disjoint cost categories before multiplication, with the raw usage retained. Billed amounts require independent provider billing evidence; without it, billed cost is unavailable rather than copied from the estimate.

## User Guide

First-run guidance collects About Me and Whither as user-authored input files the agent reads but cannot modify, and explains execution versus viewing, independent Forks, checkpoint recovery and shared Memory. It links controls to these explanations rather than requiring users to understand Pi internals. An empty workspace offers setup/start; a failed execution shows its retained history and available recovery actions.
