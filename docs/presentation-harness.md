# Presentation Harness

> - **Document scope** — Defines presentation declarations, validated payloads and interactions; heatmap views belong to [probe-workspace](views/probe-workspace.md), page hosting to [app-workspace](app-workspace.md).
> - **Trusted renderers** — Agents select trusted renderers and provide data, not executable browser programs.
> - **Recipient binding** — Interactive presentation is requested for an authorized observing recipient, not produced at every checkpoint.
> - **A recipient is a session** — The identity names one observing connection, so it expires with that connection and is rechecked at publication; it is never a durable principal identity.

Terminology follows [concepts.md §Presentation Harness and §Reuse Heatmap](../concepts.md). Payload/action validation and Agent-facing JSON Schema use the same declarations. Renderers use the workspace's component and styling system rather than a separate frontend runtime.

## Capability declarations

```typescript
interface PresentationCapability {
  id: string;
  description: string;
  payloadSchema: object;
  actions: { id: string; inputSchema: object;
    effect: "inspect" | "prompt" | "control" }[];
}
interface PresentationRequest {
  requestId: string;
  executionId: string;
  recipientId: string;
  capabilityId: string;
  payload: unknown;
  sourceRefs: string[];
}
```

The registry contains `report`, `comparison`, `timeline` and `reuse_heatmap`. Adding a capability requires trusted renderer code and a declaration; it is not runtime execution of Agent-generated JavaScript. Discovery exposes IDs, descriptions, required data and supported action declarations without loading all presentation descriptions into every prompt.

The `present` tool exposes `describe` and `publish`; describe returns authorized capabilities and host-issued observing recipient IDs. Publication takes `PresentationRequest`. Payload schemas are:

```typescript
type Evidence = { ref: string; label: string };
type ReportPayload = { title: string; markdown: string; evidence: Evidence[] };
type ComparisonPayload = { title: string;
  columns: { id: string; label: string }[];
  rows: { id: string; label: string;
    cells: Record<string, string | number | boolean | Evidence> }[] };
type TimelinePayload = { title: string;
  items: { id: string; label: string; start: string; end?: string;
    evidence: Evidence[] }[] };
```

Column/item IDs must be unique, cells must name declared columns, and intervals cannot end before they start. Built-in action IDs are `open_source` (`inspect`), `ask` (`prompt`) and `execution_control` (`control`); their inputs respectively carry a record reference, user text or an ExecutionAction from [run-lifecycle](run-lifecycle.md). Each published capability enables only the actions declared for it.

`report` accepts a title, Markdown body and evidence references. `comparison` accepts column declarations and rows keyed by stable item IDs; cell values are text, finite numbers, booleans or evidence references. `timeline` accepts labeled UTC instants or intervals and associated evidence references, sorted by start instant and stable item ID. A missing interval endpoint is rendered open-ended, not invented. `reuse_heatmap` uses the data contract below.

Markdown is rendered as validated structured content by trusted Svelte components, with raw HTML disabled. Links permit HTTP/HTTPS and validated application record references; executable URL schemes and embedded scripts are rejected. Text is rendered as text, not through `{@html}`. Source metadata does not bypass these rules. The renderer consumes a Markdown syntax tree; unsupported node types remain plain text rather than executable markup.

## Recipient and publication lifecycle

```text
Authorized recipient → Agent presentation request
                                 ↓ validate
                         Persist payload revision
                                 ↓ publish
                   Recipient renders trusted capability
                                 ↓ interact
                       Validate and authorize action
```

A presentation targets a recipient that is currently observing the execution. The host issues the recipient identity; a model cannot invent it. Main-agent presentation is enabled by default. Fork presentation requires an explicit grant; child execution inherits only a delegated grant for the relevant recipient.

The recipient identity names one observing connection, not one principal. Observation is session state: it belongs to the connection that carries it and ends when that connection does, so two readers of the same principal are two recipients observing independently, and closing one of them leaves the other untouched. `presentationRecipientIds` and `messageRecipientIds` are therefore separate lists over different subjects — the first names observing connections, the second names principals — and neither may be substituted for the other or compared with it.

That lifetime is why availability is asked twice. Before generation, the host checks recipient availability and capability access; when no recipient is available, the call returns `recipient_unavailable` and no generation starts. At publication it rechecks recipient and source access, because the connection that carried the identity may have ended while generation ran. A completed validated payload for a recipient that disappeared can be retained as an unpublished draft, but no replacement generation is scheduled; a later explicit request can publish that draft after revalidation. The recheck is not defensive redundancy: an identity the host issued is a statement about a session, and a session is exactly what may not survive the work it requested.

A presentation has a stable ID, monotonically increasing revision, execution identity, source revisions and status `draft`, `published`, `superseded` or `withdrawn`. The current revision is published atomically. Invalid payloads return field-level validation errors and leave the previous published revision intact. Source revocation withdraws affected projections; cached client content is cleared on authorization reset.

Published presentations normally open as independent `presentation` pages through [app-workspace](app-workspace.md). Moving, restoring or opening such a page never regenerates its payload or repeats an action. The same report identity reuses a matching view by default; explicit duplicate view permits side-by-side revisions. Inspectable previews support Open in Tab using the same content module.

## Interaction Interface

```typescript
interface PresentationAction {
  requestId: string;
  presentationId: string;
  expectedRevision: number;
  actionId: string;
  input: unknown;
}
```

The server authenticates the recipient, resolves the registered action, checks current presentation revision and validates input. Duplicate request IDs return the recorded outcome. A stale revision fails with conflict; client-supplied effect labels or executable function names are ignored.

`inspect` resolves authorized source material without mutating execution. `prompt` submits explicit user input to the selected execution through [run-lifecycle](run-lifecycle.md). `control` invokes that document's revision-checked control action after displaying its implications and receiving user confirmation. Neither renderer nor action carries credentials or grants new execution scope. A Fork report cannot implicitly target its source run.

Before dispatching a `prompt` or `control` action, the workspace records the host/request reference and its originating report revision and action. The originating control remains pending and cannot send that action again while the request is unresolved. A lost response is reconciled by the workspace's existing request lookup, not by replaying the action; show the outcome at the originating control if still present, or in workspace recovery without redirecting it to a newer revision. A refusal ends pending and displays the reason. `inspect` does not enter this mutation lifecycle.

Client-only sorting, filtering and selection operate on already authorized payload data and do not count as Agent actions. Invalid selections are cleared when their item IDs disappear in a new revision. Empty data renders an empty state; partial data carries visible missing-source annotations instead of fabricated values.

## Reuse Heatmap

The `reuse_heatmap` capability reuses the calendar/list/matrix module and serialized view-state selection defined by [probe-workspace](views/probe-workspace.md), including its metric, timezone and tag filters. It does not declare another heatmap data model or accept agent-authored counts. The host validates the selection, resolves authorized source activity and records the query snapshot and concrete source revisions with the presentation. [probe-retrieval](probe-retrieval.md) remains the owner of adoption evidence.

Rendering a published report uses its recorded source snapshot after current-access checks. An unavailable snapshot is explicitly unavailable, not silently replaced by live totals. Calendar selection, relation inspection, distinct-Probe versus adoption-event counts and zero/unknown/omitted states follow the shared module. Opening report evidence emits the normal App Workspace page intent and preserves report provenance.

## Failures and refresh

Unsupported capabilities and invalid schemas fail before publication. Renderer failure is contained by a Svelte component error boundary and leaves execution running; the recipient can inspect the source report or request another presentation. Refresh uses source revision changes and explicit user/Agent requests, not unconditional checkpoint events. Old published payloads retain their provenance but are not presented as current when superseded.
