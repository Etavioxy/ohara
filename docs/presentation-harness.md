# Presentation Harness

> - **Document scope** — Defines presentation declarations, validated payloads, interactions and Reuse Heatmap; workspace attachment belongs to [run-workspace](run-workspace.md).
> - **Data over generated code** — Agents select trusted renderers and provide data, not executable browser programs.
> - **Recipient-bound work** — Interactive presentation is requested for an authorized observing recipient, not produced at every checkpoint.

Terminology follows [concepts.md §Presentation Harness and §Reuse Heatmap](../concepts.md). The implementation is a registry of trusted Svelte renderers. Payload/action validation and Agent-facing JSON Schema use the same declarations. Renderers use the workspace's component and styling system rather than a separate frontend runtime.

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

The initial registry contains `report`, `comparison`, `timeline` and `reuse_heatmap`. Adding a capability requires trusted renderer code and a declaration; it is not runtime execution of Agent-generated JavaScript. Discovery exposes IDs, descriptions, required data and supported action declarations without loading all presentation descriptions into every prompt.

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

Before generation, the host checks recipient availability and capability access. When no recipient is available, the call returns `recipient_unavailable` and no generation starts. At publication it rechecks recipient and source access. If the recipient disappeared while generation was in flight, a completed validated payload can be retained as an unpublished draft, but no replacement generation is scheduled. A later explicit request can publish that draft after revalidation.

A presentation has a stable ID, monotonically increasing revision, execution identity, source revisions and status `draft`, `published`, `superseded` or `withdrawn`. The current revision is published atomically. Invalid payloads return field-level validation errors and leave the previous published revision intact. Source revocation withdraws affected projections; cached client content is cleared on authorization reset.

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

Client-only sorting, filtering and selection operate on already authorized payload data and do not count as Agent actions. Invalid selections are cleared when their item IDs disappear in a new revision. Empty data renders an empty state; partial data carries visible missing-source annotations instead of fabricated values.

## Reuse Heatmap

The heatmap groups authorized adoption records by consuming execution and source Probe revision. Each cell counts distinct adoption IDs and carries references to their decisions and resulting outputs. Its payload is:

```typescript
interface ReuseHeatmapPayload {
  executions: { id: string; label: string }[];
  probes: { id: string; revision: string; brief: string }[];
  cells: { executionId: string; probeId: string; revision: string;
    adoptionIds: string[]; decisionRefs: string[]; outputRefs: string[] }[];
}
```

A CSS grid/table encodes count with a legend derived from the displayed count range; no threshold implies evidence quality. A zero count is distinct from an omitted unauthorized cell. Search appearances and record reads are not included. [probe-retrieval §Adoption records](probe-retrieval.md#adoption-records) owns the adoption event contract.

Selecting a cell shows its adoption reasons, adopted findings and concrete Probe Record revision, then permits opening the report and its sources. Aggregation checks access before constructing rows, columns, counts and labels. A restricted Probe is omitted rather than represented by a placeholder that reveals its existence.

## Failures and refresh

Unsupported capabilities and invalid schemas fail before publication. Renderer failure is contained by a Svelte component error boundary and leaves execution running; the recipient can inspect the source report or request another presentation. Refresh uses source revision changes and explicit user/Agent requests, not unconditional checkpoint events. Old published payloads retain their provenance but are not presented as current when superseded.
