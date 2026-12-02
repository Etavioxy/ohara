# RLM Runtime

> - **Document scope** — Defines context inspection, recursive calls, goal continuation and messaging; execution control belongs to [run-lifecycle](run-lifecycle.md).
> - **Context externality** — Retained material is addressed and inspected before selected portions enter a model prompt.
> - **Explicit return** — A recursive result is delivered to its recorded caller, not inferred from unrelated messages.

Terminology follows [concepts.md §RLM Runtime](../concepts.md). This runtime is application-owned; Pi supplies each Agent execution through [pi-integration](pi-integration.md). It does not require a separate RLM framework or a second model invocation stack.

## Programmatic context inspection

```text
Material references ──register──→ scoped context handles
                                       ⇅ inspect / compute
                                  calling Agent
                                       │ invoke(selected refs)
                                       ↓
                                child Pi execution
                                       │ result
                                       └────────→ caller
```

A context handle resolves an immutable material revision, format and size, with access rechecked on use. Inspection returns a selected range or a match set with source offsets; it does not implicitly inject the entire source. Computation can partition, filter and transform authorized material and return a bounded result plus provenance. Oversized output reports truncation and a continuation handle rather than silently dropping evidence.

The computation environment exposes context handles and an explicit recursive-call bridge, not host files, process credentials or unrestricted networking. Its execution enforcement follows [tool-execution](tool-execution.md). Computation state needed after a checkpoint is represented by persisted inputs, outputs and pending call IDs, not a live REPL stack.

The `context` tool has operations `open`, `inspect` and `compute`. `open` accepts only concrete content references of kind `material`, `probe`, `report`, `memory_revision` or `session_entry`, and returns a handle plus format/size metadata. `inspect` accepts a handle, either byte range or literal match terms, and a positive maximum result size. Byte ranges are UTF-8 aligned; match offsets refer to original bytes. `compute` accepts handles, a TypeScript program and a positive output-byte ceiling, returning an output reference with provenance.

Computation delegates to an execution capability satisfying [tool-execution](tool-execution.md), with immutable inputs and explicit `context.read(handle, range)` / `rlm.invoke(request)` callbacks. The computation capability is injected separately from AgentSession construction; an in-process SDK session is not a sandbox. Node's `vm` alone does not satisfy access enforcement. The executor must support cancellation and configured resource/output ceilings, or reject the computation when it cannot enforce the requested scope. Console output is captured separately from callback results.

The computation interface accepts context reads and recursive calls, not Memory mutation or general command execution. Child calls initiated by a program create the same invocation records as direct tool calls. After interruption, the program restarts from stored source and immutable inputs; child requests derive idempotency from computation ID and an explicit call key, so replay reuses recorded child results instead of launching duplicates.

## Invocation Interface

```typescript
interface InvocationRequest {
  requestId: string;
  callerExecutionId: string;
  task: string;
  modelProfileRef: string;
  selectedMaterialRefs: string[];
  requestedScopeRef: string;
  reuseAssessmentRef?: string;
}
interface InvocationResult {
  invocationId: string;
  outcome: "completed" | "limited" | "cancelled" | "failed";
  reportRef?: string;
  probeRecordRefs: string[];
  unresolved: string[];
  error?: { code: string; message: string };
}
```

Before expanding an unresolved inquiry, the calling Agent searches retained Probes and assesses reuse through [probe-retrieval](probe-retrieval.md). It passes the assessment reference and supported findings when supplementation or new investigation is required; a direct-reuse result needs no new child. Pure context transformation can run through `context.compute` without inventing an inquiry or Probe.

The host authenticates the caller, checks its generation is active, resolves Model Profile and reserves recursive budget before launch. Requested scope is intersected with caller authority and current resource policy. Missing required capabilities cause an explicit failure, not silent execution with unrelated tools. A rejected launch creates no child AgentSession.

One invocation owns one child session and its result slot. The RLM tool can wait while the host consumes child events; waiting must not block SDK event handling, other sessions or control requests. The host settles each result slot once and returns it as the parent Pi tool result. After host restart, the old tool callback no longer exists. Reconciliation follows [run-lifecycle §Checkpoints](run-lifecycle.md#checkpoints); it delivers a persisted result to the reconstructed caller as ordinary follow-up input, never as an unpaired native tool result.

A terminal result retains partial reports when available. A completed invocation is not proof that its caller's goal is complete. Cancellation propagates through owned descendants; a late result is retained but cannot settle a superseded caller generation. Independent Fork execution has no recursive result slot.

The `rlm` tool exposes `invoke`, `status`, `cancel` and `finish`. `status`/`cancel` address only invocations owned by the caller. A child calls `finish` with its report reference, Probe references, unresolved questions and terminal outcome; the host validates and stages that result, then settles it after the native turn ends. A `finish` that carries a report, sources, a brief and tags also publishes a Probe Record under [probe-retrieval §Probe publication](probe-retrieval.md#probe-publication); the host owns IDs, publication time, producer and effective policy. Tags are normalized and stored with the same revision as the report and brief, so a published tag set never refers to a different revision. If the turn ends without a valid result, it records `failed` with `missing_result`, preserving any partial output. Programmatic callers use the same `InvocationRequest`, plus an explicit stable call key for restart reconciliation.

## Model Input

Input assembly resolves the child's instructions, allowed tool declarations, task, selected Memory and Probe material, and necessary caller messages/tool outcomes. Every included resource is checked against the child's resolved scope. The initial input carries the selected material's content together with its source references — the selection is the caller's, which is what keeps it concise; it never carries all persistent content or a copy of the parent's transcript.

Resolved provider/model/settings and input references are recorded with the invocation. Configuration edits affect subsequent calls; a running model request does not silently change identity or authority. If a selected profile cannot satisfy required model capabilities, launch fails explicitly rather than substituting an arbitrary provider.

`modelProfileRef` is the invocation's own selection: a child uses the profile it names, and one that names none inherits the caller generation's, because a child that re-derived a model would answer "which model ran this" differently from its parent. An inherited reference that no longer resolves fails the launch instead of falling back to the document's current selection, so a running Run's children keep the identity their parent was launched with.

## Recursive limits

Limits apply to nesting depth, cumulative launched children and simultaneously runnable children. A child waiting for its own descendants is suspended and releases its runnable permit; it reacquires one before requesting another model turn. The host keeps the asynchronous tool callback pending until that permit is reacquired, so Pi cannot automatically advance past the wait. The waiting AgentSession remains observable. This avoids a parent holding the only permit while its queued child can never start. Values are supplied by Recursion Limit Config; the runtime introduces no fixed numeric defaults here. Descendants share ancestor accounting, so a child cannot reset the tree budget by creating another child. Launch reservations and runnable-permit releases are durable and serialized by the host. Cumulative launched count never decreases when a child finishes; only a reservation cancelled before launch is refunded. Depth is computed from the persisted parent chain, not accepted from the model.

At a depth or cumulative limit, the tool returns `limited` with unresolved work. At concurrency capacity, work waits in a cancellable queue and rechecks limits and scope before launch. A lowered limit prevents additional launches that exceed it; already launched work remains accounted for and is cancelled only through an explicit control action.

## Goal Harness

The `goal` tool exposes `assess` and `transition`. `transition` records a task label and the explicit reason for a task change; it does not expose checkpoint controls. The host uses that observable signal for Checkpoint Hook. `assess` stages the agent's goal judgment for settlement at the end of the turn. At a settled turn the agent supplies `fulfilled` with supporting result references, or `unfulfilled` with unresolved work and a proposed next direction. The runtime validates the assessment structure, not the truth of its analysis. Missing or malformed assessments do not imply fulfillment.

For an unfulfilled goal, automatic continuation consumes a persisted goal round before delivering the next prompt. A round is one Goal Harness continuation cycle, not a child call, tool call or provider retry. The ceiling is configured separately from recursive limits. Exhaustion leaves the goal unfulfilled and the execution waiting, with the stop reason visible. Time/hook/user inputs use the delivery mechanism in [run-lifecycle](run-lifecycle.md).

## Agent Messaging

A message contains `messageId`, sender, recipient, source-material references and content. The host authenticates both endpoints and verifies content provenance against recipient access; content derived from restricted material inherits its restriction. Unknown provenance is rejected rather than treated as public. Recipient authorization is checked again at delivery.

Accepted messages enter a durable recipient inbox and are delivered at a settled input boundary without interrupting a tool call. Delivery IDs prevent duplicate injection. Messages cannot resolve an invocation result slot or merge a Fork. Rejected delivery exposes no restricted source content in its error.

## Context lifecycle

Pi performs working-context compaction; application continuation state retains durable material and call references separately. Fork startup reconstructs concise context from readable Memory, recorded task/result summaries and selected source references instead of requiring full-history input. It uses an available provider-cached prefix as an optimization, but does not need to predict a cache hit before constructing input; an expired or missing cache therefore takes the same compact path. Cache availability is an optimization signal, not an authority or record-retention decision.

Main and child executions expose the same basic state/history/tool-progress observation through [run-workspace](views/run-workspace.md). Observability does not authorize steering a child independently of its caller.
